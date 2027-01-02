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
 * Quantos mencionados de UMA mensagem são procurados no grupo, uma leitura por
 * pessoa.
 *
 * ponytail: teto fixo de 10 por mensagem — além do 10º (o "@todos" do envio põe
 * o grupo inteiro na lista), quem sobra fica com a palavra do dicionário. Para
 * centenas de pessoas de uma vez (o menu de quem mencionar, #7250), o caminho é
 * uma função no banco com DISTINCT ON por LID, não mais leituras daqui.
 */
const TETO_DE_PROCURADOS = 10;

/**
 * Até quando para trás se procura o nome visto no grupo.
 *
 * ponytail: janela fixa, sem knob. Ela existe para a leitura caber no índice
 * `(conversation_id, sent_at DESC)` sem varrer o histórico inteiro do grupo
 * para quem nunca escreveu; quem não escreve há mais de 90 dias fica com a
 * palavra do dicionário.
 */
const JANELA_DO_NOME_VISTO_MS = 90 * 24 * 60 * 60 * 1000;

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
 * ─── Uma leitura POR mencionado ──────────────────────────────────────────────
 *
 * Um `limit` único para todos os LIDs devolvia N linhas SOMANDO os mencionados:
 * quem escreve muito ocupava a cota inteira, e o outro marcado na mesma
 * mensagem continuava sem nome. Cada LID tem a sua leitura, de uma linha.
 *
 * ─── O contato do CRM continua acima disto ───────────────────────────────────
 *
 * Só recebe nome aqui quem saiu sem nome de `rotularParticipantes`. E quando o
 * WhatsApp informa o telefone de quem escreveu, esse telefone procura de novo
 * nos contatos: um contato salvo só com o telefone (sem `wa_lid`) vence o nome
 * de perfil. O telefone serve só para PROCURAR — não guardamos o telefone na
 * menção. Leitura que falha não lança, pelo mesmo motivo de lá.
 *
 * Quem usa: a menção recebida (`lib/grupos/ingest.ts`) e a enviada
 * (`app/api/v1/messages/_handler.ts`), para as duas bolhas mostrarem o mesmo
 * nome. O menu de quem mencionar usa `completarMembrosPeloQueOGrupoJaViu` (#7250).
 */
export async function completarPeloQueOGrupoJaViu(
  db: SupabaseClient,
  org: string,
  conversationId: string,
  participantes: readonly RemetenteDeGrupo[],
): Promise<RemetenteDeGrupo[]> {
  const lids = [
    ...new Set(participantes.filter((m) => m.name === null && m.lid !== null).map((m) => m.lid as string)),
  ].slice(0, TETO_DE_PROCURADOS);
  if (lids.length === 0) return [...participantes];

  const desde = new Date(Date.now() - JANELA_DO_NOME_VISTO_MS).toISOString();
  // `name` é o nome de perfil LEGÍVEL ou null: um perfil "." ainda traz o
  // telefone, e é por ele que o contato do CRM é procurado.
  const vistoPorLid = new Map<string, { name: string | null; phone: string | null }>();
  try {
    const leituras = await Promise.all(
      lids.map((lid) =>
        db
          .from("messages")
          .select("group_sender:metadata->group_sender")
          .eq("organization_id", org)
          .eq("conversation_id", conversationId)
          .eq("direction", "inbound")
          .eq("metadata->group_sender->>lid", lid)
          .gte("sent_at", desde)
          .order("sent_at", { ascending: false })
          .limit(1),
      ),
    );
    leituras.forEach(({ data, error }, i) => {
      if (error) {
        logger.warn("[grupos] nome visto no grupo não lido", {
          organization_id: org,
          conversation_id: conversationId,
          causa: error.message,
        });
        return;
      }
      const linha = (data ?? [])[0] as { group_sender: unknown } | undefined;
      const r = remetenteDeGrupoSchema.safeParse(linha?.group_sender);
      if (!r.success) return;
      const nome = r.data.name?.trim() ?? "";
      const legivel = NOME_LEGIVEL.test(nome) ? nome : null;
      if (legivel !== null || r.data.phone !== null) vistoPorLid.set(lids[i]!, { name: legivel, phone: r.data.phone });
    });
  } catch (err) {
    logger.warn("[grupos] nome visto no grupo não lido", {
      organization_id: org,
      conversation_id: conversationId,
      causa: err instanceof Error ? err.message : "unknown",
    });
    return [...participantes];
  }

  // O telefone de quem escreveu volta aos contatos: o nome do CRM vence o de perfil.
  const vistos = [...vistoPorLid];
  const pelosTelefones = await rotularParticipantes(
    db,
    org,
    vistos.map(([, v]) => ({ lid: null, phone: v.phone, name: null })),
  );
  const nomePorLid = new Map(vistos.map(([lid, v], i) => [lid, pelosTelefones[i]?.name ?? v.name]));

  return participantes.map((m) => {
    if (m.name !== null || m.lid === null) return m;
    const nome = nomePorLid.get(m.lid);
    return nome ? { ...m, name: nome } : m;
  });
}

/**
 * Versão em lote de `completarPeloQueOGrupoJaViu` para o menu de quem mencionar
 * (#7250). Um grupo pode ter até 1024 participantes, então a busca usa a RPC
 * `fn_grupo_remetentes_vistos` (`DISTINCT ON` por LID ordenado por `sent_at desc`),
 * evitando tanto o teto de 10 pessoas quanto centenas de consultas individuais.
 *
 * A precedência é idêntica à das bolhas: contato do CRM primeiro (incluindo
 * quando só o telefone visto no `group_sender` casa com um contato), nome de
 * perfil legível visto no grupo nos últimos 90 dias depois, `null` por último.
 * Falha de leitura não lança: o menu continua funcionando com o que já tem.
 */
export async function completarMembrosPeloQueOGrupoJaViu(
  db: SupabaseClient,
  org: string,
  conversationId: string,
  participantes: readonly RemetenteDeGrupo[],
): Promise<RemetenteDeGrupo[]> {
  const lidsPendentes = new Set(
    participantes.filter((m) => m.name === null && m.lid !== null).map((m) => m.lid as string),
  );
  if (lidsPendentes.size === 0) return [...participantes];

  const desde = new Date(Date.now() - JANELA_DO_NOME_VISTO_MS).toISOString();
  const vistoPorLid = new Map<string, { name: string | null; phone: string | null }>();
  try {
    const { data, error } = await db.rpc("fn_grupo_remetentes_vistos", {
      p_organization_id: org,
      p_conversation_id: conversationId,
      p_desde: desde,
    });
    if (error) {
      logger.warn("[grupos] nomes vistos no grupo não lidos", {
        organization_id: org,
        conversation_id: conversationId,
        causa: error.message,
      });
      return [...participantes];
    }
    for (const linha of (data ?? []) as Array<{ lid: string | null; group_sender: unknown }>) {
      if (!linha.lid || !lidsPendentes.has(linha.lid)) continue;
      const r = remetenteDeGrupoSchema.safeParse(linha.group_sender);
      if (!r.success) continue;
      const nome = r.data.name?.trim() ?? "";
      const legivel = NOME_LEGIVEL.test(nome) ? nome : null;
      if (legivel !== null || r.data.phone !== null) {
        vistoPorLid.set(linha.lid, { name: legivel, phone: r.data.phone });
      }
    }
  } catch (err) {
    logger.warn("[grupos] nomes vistos no grupo não lidos", {
      organization_id: org,
      conversation_id: conversationId,
      causa: err instanceof Error ? err.message : "unknown",
    });
    return [...participantes];
  }

  if (vistoPorLid.size === 0) return [...participantes];

  // O telefone de quem escreveu volta aos contatos: o nome do CRM vence o de perfil.
  const vistos = [...vistoPorLid];
  const pelosTelefones = await rotularParticipantes(
    db,
    org,
    vistos.map(([, v]) => ({ lid: null, phone: v.phone, name: null })),
  );
  const nomePorLid = new Map(vistos.map(([lid, v], i) => [lid, pelosTelefones[i]?.name ?? v.name]));

  return participantes.map((m) => {
    if (m.name !== null || m.lid === null) return m;
    const nome = nomePorLid.get(m.lid);
    return nome ? { ...m, name: nome } : m;
  });
}
