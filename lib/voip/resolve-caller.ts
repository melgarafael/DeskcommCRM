/**
 * Identificador de ligações — quem está do outro lado de uma chamada, pelo
 * número. Reaproveita `encontrarContatoPorTelefone` (a mesma busca
 * anti-duplicação do WhatsApp: variantes com/sem nono dígito, contato
 * fundido nunca é alvo) em vez de reimplementar o lookup.
 *
 * Contato NOVO nasce com `source: "voip"` — nunca via `fn_upsert_wa_contact`,
 * que grava `source: "whatsapp"` e exige identidade de canal (wa_identity)
 * que uma chamada não tem.
 *
 * Devolve `{ id, is_blocked, is_personal }`: o bloqueio e o pessoal viajam
 * juntos porque a recusa da ligação decide pelos dois positivos. O nome pra exibir é
 * decisão de tela (`rotuloDoContato`, lido direto de `contacts` via join em
 * `GET /api/v1/calls`), não deste resolvedor.
 *
 * O caller ID chega como o tronco mandou, muitas vezes sem DDI. A leitura é de
 * `numero-de-quem-liga.ts`; aqui mora o que fazer quando ela é uma presunção:
 * tentar as duas leituras antes de criar ficha.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { encontrarContatoPorTelefoneComBloqueio } from "@/lib/channels/contato-por-telefone";
import { perfilDaOrganizacao } from "@/lib/legal/perfil-do-pais";
import {
  lerNumeroDeQuemLiga,
  linhaEhBrasileira,
  type NumeroDeQuemLiga,
} from "@/lib/voip/numero-de-quem-liga";

/** Quem ligou, com o bloqueio E o pessoal lidos na mesma consulta que resolveu o contato. */
export interface ContatoDaChamada {
  id: string;
  /** Só `true` positivo recusa (fail-open: `false`/`null` segue como hoje). */
  is_blocked: boolean;
  /** Spec 21, etapa 14: pessoal na ligação é recusado como bloqueado. */
  is_personal: boolean;
  /**
   * O número em E.164, na leitura que valeu — é o que vai em
   * `voice_calls.peer_phone`, para a tela e o retorno da ligação.
   */
  telefone: string;
}

/**
 * A ligação chegou por linha brasileira? O número da linha responde; cadastrado
 * sem DDI, responde o país da organização (Brasil quando não declarado).
 */
async function chegouPorLinhaBrasileira(
  admin: SupabaseClient,
  orgId: string,
  linha: string | null,
): Promise<boolean> {
  return linhaEhBrasileira(linha) ?? (await perfilDaOrganizacao(admin, orgId)).codigo === "BR";
}

/**
 * A ficha de quem liga, pelas leituras possíveis do número.
 *
 * Com a `alternativa`, as DUAS são consultadas. A principal ganha; a literal
 * acha o estrangeiro já cadastrado e a ficha antiga, gravada sem o 55 ou com o
 * `00`. Quando as duas existem, o bloqueio de QUALQUER uma vale: quem bloqueou a
 * ficha antiga bloqueou esta pessoa, e passar a achar a outra não pode
 * desbloqueá-la. A grafia literal só vira o número da ligação quando o 55 foi
 * presumido: com o `00`, o DDI veio escrito e a leitura principal é o E.164.
 */
async function acharFicha(
  admin: SupabaseClient,
  orgId: string,
  { telefone, alternativa, ddiPresumido }: NumeroDeQuemLiga,
): Promise<ContatoDaChamada | null> {
  const principal = await encontrarContatoPorTelefoneComBloqueio(admin, orgId, telefone);
  const outra = alternativa
    ? await encontrarContatoPorTelefoneComBloqueio(admin, orgId, alternativa)
    : null;
  const ficha = principal ?? outra;
  if (!ficha) return null;
  return {
    id: ficha.id,
    is_blocked: principal?.is_blocked === true || outra?.is_blocked === true,
    is_personal: principal?.is_personal === true || outra?.is_personal === true,
    telefone: principal || !ddiPresumido || !alternativa ? telefone : alternativa,
  };
}

/**
 * Acha o contato pelo número, ou cria um novo se não existir nenhum.
 *
 * `admin` é o client de service-role (RLS não filtra aqui — o worker de voz
 * não tem sessão de usuário) — quem chama já resolveu qual organização.
 *
 * `linha` é o número que RECEBEU a ligação (`phone_numbers.number`): é ele que
 * diz se um caller ID sem DDI pode ser lido como brasileiro.
 *
 * Devolve `{ id, is_blocked, is_personal, telefone }`: `is_blocked` e `is_personal` vêm
 * NA MESMA consulta do lookup (sem consulta extra); contato criado na hora
 * nasce com os dois falsos (default das colunas). `null` em falha ou número
 * inválido — o caminho `null` (contato desconhecido) nunca recusa.
 */
export async function resolveOrCreateCallerContact(
  admin: SupabaseClient,
  orgId: string,
  rawPhone: string,
  linha: string | null = null,
): Promise<ContatoDaChamada | null> {
  // Com `+` o DDI está escrito, e o país da linha não entra na conta.
  const brasileira =
    !rawPhone.trim().startsWith("+") &&
    /\d/.test(rawPhone) &&
    (await chegouPorLinhaBrasileira(admin, orgId, linha));
  const lido = lerNumeroDeQuemLiga(rawPhone, brasileira);
  if (!lido) return null;
  const { telefone } = lido;

  const existente = await acharFicha(admin, orgId, lido);
  if (existente) return existente;

  const { data, error } = await admin
    .from("contacts")
    .insert({
      organization_id: orgId,
      phone_number: telefone,
      source: "voip",
      // A marca deixa a presunção conferível: é o que separa "o tronco informou
      // +55" de "nós lemos como +55".
      source_metadata: {
        origem: "chamada_recebida",
        ...(lido.ddiPresumido ? { ddi_presumido: "55" } : {}),
      },
    })
    .select("id")
    .single();

  if (!error && data) return { id: data.id as string, is_blocked: false, is_personal: false, telefone };

  // Corrida: outra chamada (ou mensagem WhatsApp do mesmo número) criou o
  // contato entre o lookup e este insert — uniq_contacts_org_phone reprova
  // com 23505, e o lookup de novo acha quem venceu a corrida.
  if (error?.code === "23505") return acharFicha(admin, orgId, lido);
  return null;
}
