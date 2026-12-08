/**
 * O NOME de cada participante de grupo, lido dos contatos do CRM.
 *
 * Nasceu dentro da ingestão de grupo (#3566), para rotular a menção que chega.
 * Saiu de lá quando o envio de menção (#5879) passou a precisar da MESMA
 * resposta em dois lugares novos — a lista de quem mencionar e a linha da
 * mensagem enviada. Três cópias da régua divergiriam na primeira mudança
 * (contato fundido, variação do nono dígito), e a bolha mostraria um nome na
 * recebida e outro na enviada para a mesma pessoa.
 *
 * O nome é o do contato no CRM (`nomeDoContato`), procurado pelo LID e pelo
 * telefone. Quem não é contato fica com `name: null`, e a exibição usa a
 * palavra do dicionário — o identificador cru nunca vai à tela.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { canonicalPhoneBR, phoneLookupVariants } from "@/lib/channels/phone-variants";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { logger } from "@/lib/logger";
import type { RemetenteDeGrupo } from "@/lib/messaging/remetente-de-grupo";

/**
 * Quantos valores vão num `in (...)`. Um grupo chega a 1024 participantes, e a
 * lista inteira numa URL do PostgREST passaria do limite de tamanho do pedido.
 */
const LOTE = 200;

function emLotes<T>(lista: readonly T[]): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < lista.length; i += LOTE) lotes.push(lista.slice(i, i + LOTE));
  return lotes;
}

/**
 * Devolve a MESMA lista, na mesma ordem, com `name` preenchido onde o CRM
 * conhece a pessoa. Um nome que já veio preenchido é mantido.
 *
 * Leitura que falha NÃO lança: o participante segue sem nome e fica o rastro
 * no log. Quem chama é uma mensagem chegando ou saindo, e nenhuma das duas
 * pode cair por causa de um rótulo.
 */
export async function rotularParticipantes(
  db: SupabaseClient,
  org: string,
  participantes: readonly RemetenteDeGrupo[],
): Promise<RemetenteDeGrupo[]> {
  const lids = [...new Set(participantes.map((m) => m.lid).filter((l): l is string => l !== null))];
  const telefones = [...new Set(participantes.flatMap((m) => (m.phone ? phoneLookupVariants(m.phone) : [])))];
  if (lids.length === 0 && telefones.length === 0) return [...participantes];

  const nomePorLid = new Map<string, string>();
  const nomePorTelefone = new Map<string, string>();
  const lerContatos = async (coluna: "wa_lid" | "phone_number", valores: string[]) => {
    for (const lote of emLotes(valores)) {
      const { data, error } = await db
        .from("contacts")
        .select("name, display_name, phone_number, wa_lid")
        .eq("organization_id", org)
        .in(coluna, lote)
        // Contato fundido em outro não é a ficha que a tela mostra: o rótulo
        // tem de ser o do sobrevivente, como no `CONTATO_DO_PEER`.
        .is("is_merged_into", null)
        .limit(LOTE * 2);
      if (error) {
        logger.warn("[grupos] rótulo de participante não lido", {
          organization_id: org,
          coluna,
          causa: error.message,
        });
        return;
      }
      for (const linha of (data ?? []) as Array<{
        name: string | null;
        display_name: string | null;
        phone_number: string | null;
        wa_lid: string | null;
      }>) {
        const nome = nomeDoContato(linha);
        if (!nome) continue;
        if (linha.wa_lid) nomePorLid.set(linha.wa_lid, nome);
        if (linha.phone_number) {
          for (const variante of phoneLookupVariants(linha.phone_number)) nomePorTelefone.set(variante, nome);
        }
      }
    }
  };
  // Duas leituras, uma por chave indexada (`uniq_contacts_org_wa_lid` e o
  // índice de `phone_number`) — e não um `.or()` com valor de fora montado
  // em string, que é o tipo de SQL colado que esta base evita.
  try {
    await lerContatos("wa_lid", lids);
    await lerContatos("phone_number", telefones);
  } catch (err) {
    // Exceção (e não `error` do PostgREST) também não derruba quem chamou: o
    // rótulo é enfeite, e a mensagem chegando ou saindo vale mais que ele.
    logger.warn("[grupos] rótulo de participante não lido", {
      organization_id: org,
      causa: err instanceof Error ? err.message : "unknown",
    });
  }

  return participantes.map((m) => {
    const porLid = m.lid !== null ? nomePorLid.get(m.lid) : undefined;
    const porTelefone = m.phone !== null ? nomePorTelefone.get(canonicalPhoneBR(m.phone)) : undefined;
    return { ...m, name: m.name ?? porLid ?? porTelefone ?? null };
  });
}
