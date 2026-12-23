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
import { remetenteDeGrupoSchema, type RemetenteDeGrupo } from "@/lib/messaging/remetente-de-grupo";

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

/**
 * Tem letra ou dígito? O WhatsApp aceita nome de perfil só com pontuação
 * ("."), e um rótulo assim na menção ("@.") é pior que a palavra do dicionário.
 */
const NOME_LEGIVEL = /[\p{L}\p{N}]/u;

/**
 * O NOME QUE O GRUPO JÁ VIU (#6944): quem não é contato do CRM, mas já ESCREVEU
 * no mesmo grupo, tem o nome de perfil gravado em `metadata.group_sender` das
 * mensagens dele. Uma menção a essa pessoa saía "@Participante" com o nome dela
 * a poucas linhas de distância, na mesma conversa.
 *
 * ─── Por que só a MESMA conversa, e só o remetente ───────────────────────────
 *
 * O `group_sender` é quem escreveu aquela mensagem: o `lid` dele é o mesmo
 * identificador que a menção traz, então a correlação é exata, sem inferência
 * por nome. A leitura fica na conversa do grupo (índice da conversa) porque um
 * grupo é onde menção e mensagem convivem; varrer a organização inteira por um
 * caminho de `jsonb` não teria índice. A mensagem mais recente vence: o nome de
 * perfil pode mudar, e a menção deve mostrar o atual.
 *
 * O contato do CRM continua acima disto: só recebe nome aqui quem saiu sem nome
 * de `rotularParticipantes`. Leitura que falha não lança, pelo mesmo motivo de lá.
 */
export async function completarPeloQueOGrupoJaViu(
  db: SupabaseClient,
  org: string,
  conversationId: string,
  participantes: readonly RemetenteDeGrupo[],
): Promise<RemetenteDeGrupo[]> {
  const lids = [
    ...new Set(participantes.filter((m) => m.name === null && m.lid !== null).map((m) => m.lid as string)),
  ];
  if (lids.length === 0) return [...participantes];

  const vistoPorLid = new Map<string, { name: string; phone: string | null }>();
  try {
    const { data, error } = await db
      .from("messages")
      .select("group_sender:metadata->group_sender")
      .eq("organization_id", org)
      .eq("conversation_id", conversationId)
      .eq("direction", "inbound")
      .in("metadata->group_sender->>lid", lids.slice(0, LOTE))
      .order("created_at", { ascending: false })
      .limit(LOTE);
    if (error) {
      logger.warn("[grupos] nome visto no grupo não lido", {
        organization_id: org,
        conversation_id: conversationId,
        causa: error.message,
      });
      return [...participantes];
    }
    for (const linha of (data ?? []) as Array<{ group_sender: unknown }>) {
      const r = remetenteDeGrupoSchema.safeParse(linha.group_sender);
      if (!r.success || r.data.lid === null || r.data.name === null) continue;
      const nome = r.data.name.trim();
      if (!NOME_LEGIVEL.test(nome) || vistoPorLid.has(r.data.lid)) continue;
      vistoPorLid.set(r.data.lid, { name: nome, phone: r.data.phone });
    }
  } catch (err) {
    logger.warn("[grupos] nome visto no grupo não lido", {
      organization_id: org,
      conversation_id: conversationId,
      causa: err instanceof Error ? err.message : "unknown",
    });
    return [...participantes];
  }

  return participantes.map((m) => {
    if (m.name !== null || m.lid === null) return m;
    const visto = vistoPorLid.get(m.lid);
    return visto ? { ...m, name: visto.name, phone: m.phone ?? visto.phone } : m;
  });
}
