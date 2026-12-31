/**
 * ENCONTRAR OU CRIAR O CONTATO de quem chega por uma integração — a régua
 * compartilhada da captação por formulário (`lib/leads/lead-ads/entrada.ts`) e
 * da hotelaria (reserva vinda de um PMS).
 *
 * ─── Telefone primeiro, e-mail depois ──────────────────────────────────────
 *
 * Duas buscas e não uma porque são dois índices únicos diferentes
 * (`uniq_contacts_org_phone` e `uniq_contacts_org_email`), e uma entrada pode
 * colidir no segundo mesmo com telefone inédito. `encontrarContatoPorTelefoneComNome`
 * é a busca da casa: cobre as duas grafias do nono dígito e os números extras
 * de `contact_phones`, e devolve sempre a MESMA ficha — uma segunda régua de
 * telefone aqui divergiria da ingestão de canal na primeira correção.
 *
 * ─── Sem canal, sem contato (a menos que o chamador peça) ───────────────────
 *
 * Um contato só com nome não é alcançável por ninguém, e uma integração que
 * reenvia a mesma pessoa criaria um cadastro novo a cada entrega (não há
 * telefone nem e-mail para reencontrá-la). Por isso, sem os dois, o padrão é NÃO
 * criar. A captação da Meta já criava só com nome (o card sem contato é pior
 * para ela, e o `leadgen_id` já a protege de duplicar) e mantém esse
 * comportamento passando `criarSemCanal: true`.
 *
 * ─── O que este helper NÃO faz (declarado) ─────────────────────────────────
 *
 * Não completa a ficha do contato reaproveitado com o telefone/e-mail que
 * faltava: completar ficha é escrita em cadastro alheio ao evento. E não lança:
 * falha de cadastro devolve `{ id: null }`, e quem chama decide o que fazer com
 * uma entrada sem contato (o log com o identificador da entrega é dele).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { encontrarContatoPorTelefoneComNome } from "@/lib/channels/contato-por-telefone";
import { canonicalPhoneBR } from "@/lib/channels/phone-variants";
import { logger } from "@/lib/logger";

export interface PessoaDoContato {
  nome: string | null;
  telefone: string | null;
  email: string | null;
  /** `contacts.source` do contato que nascer aqui (ex.: `meta_ads`, `hotelaria`). */
  source: string;
  sourceMetadata?: Record<string, unknown>;
  /** Criar mesmo sem telefone e sem e-mail. Padrão `false` — ver o cabeçalho. */
  criarSemCanal?: boolean;
  /**
   * Com isto, o contato só NASCE se ninguém com este telefone ou e-mail foi
   * apagado a pedido depois de `referencia` (nula = em qualquer data). A
   * conferência e o insert rodam numa transação só, no banco
   * (`fn_lgpd_criar_contato_fora_da_marca`), sob a trava que a anonimização
   * também toma. A busca do contato que já existe não muda.
   */
  supressao?: { referencia: string | null };
}

export interface ContatoResolvido {
  id: string | null;
  criado: boolean;
  /** O contato não nasceu porque a marca de apagamento casou. */
  suprimido?: boolean;
}

async function porEmail(admin: SupabaseClient, organizationId: string, email: string): Promise<string | null> {
  const { data } = await admin
    .from("contacts")
    .select("id")
    .eq("organization_id", organizationId)
    // `email_normalized` é coluna GERADA (`lower(trim(email))`) — comparar pelo
    // `email` cru erraria por caixa/espaço.
    .eq("email_normalized", email.trim().toLowerCase())
    .is("is_merged_into", null)
    .maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

async function procurar(
  admin: SupabaseClient,
  organizationId: string,
  pessoa: PessoaDoContato,
): Promise<string | null> {
  if (pessoa.telefone) {
    const achado = await encontrarContatoPorTelefoneComNome(admin, organizationId, pessoa.telefone);
    if (achado) return achado.id;
  }
  if (pessoa.email) return porEmail(admin, organizationId, pessoa.email);
  return null;
}

export async function encontrarOuCriarContato(
  admin: SupabaseClient,
  organizationId: string,
  pessoa: PessoaDoContato,
): Promise<ContatoResolvido> {
  const existente = await procurar(admin, organizationId, pessoa);
  if (existente) return { id: existente, criado: false };

  if (!pessoa.telefone && !pessoa.email && pessoa.criarSemCanal !== true) {
    return { id: null, criado: false };
  }

  // O tenant é o que o CHAMADOR resolveu de fonte confiável (path token,
  // bearer, sessão) — nunca o corpo da entrega.
  const nome = pessoa.nome ?? pessoa.telefone ?? pessoa.email;
  // A forma canônica, e não o texto recebido: `contacts_phone_e164_format`
  // recusa qualquer coisa fora de `+\d{8,15}`.
  const telefone = pessoa.telefone ? canonicalPhoneBR(pessoa.telefone) : null;

  let error: { code?: string; message: string } | null;
  if (pessoa.supressao) {
    const { data: id, error: erroRpc } = await admin.rpc("fn_lgpd_criar_contato_fora_da_marca", {
      p_org: organizationId,
      p_referencia: pessoa.supressao.referencia,
      p_nome: nome,
      p_telefone: telefone,
      p_email: pessoa.email,
      p_source: pessoa.source,
      p_source_metadata: pessoa.sourceMetadata ?? {},
    });
    if (!erroRpc) {
      return typeof id === "string" ? { id, criado: true } : { id: null, criado: false, suprimido: true };
    }
    error = erroRpc;
  } else {
    const { data: criado, error: erroInsert } = await admin
      .from("contacts")
      .insert({
        organization_id: organizationId,
        name: nome,
        phone_number: telefone,
        email: pessoa.email,
        source: pessoa.source,
        source_metadata: pessoa.sourceMetadata ?? {},
      })
      .select("id")
      .maybeSingle();
    if (!erroInsert && criado) return { id: (criado as { id: string }).id, criado: true };
    error = erroInsert;
  }

  if (error && error.code === "23505") {
    // Corrida (duas entregas da mesma pessoa na mesma janela) ou o e-mail já
    // era de outro contato ativo. O vencedor é relido — quem já existe não é
    // sobrescrito.
    const vencedor = await procurar(admin, organizationId, pessoa);
    if (vencedor) return { id: vencedor, criado: false };
  }

  logger.error("[contatos] contato da entrada não pôde ser criado", {
    organization_id: organizationId,
    source: pessoa.source,
    error_code: error?.code ?? null,
    error_message: error?.message ?? "insert sem linha devolvida",
  });
  return { id: null, criado: false };
}
