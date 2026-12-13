/**
 * CARREGA AS NOTAS DO LEAD a partir de uma conversa (fork, decisão de 12/12).
 *
 * ═══ Isolamento: o cliente é SEMPRE o do usuário ═══
 * Nunca o admin. Toda consulta passa pela RLS de sempre:
 *  - `conversations` e `conversation_notes`: `fn_can_view_conversation` (a
 *    conversa de outro setor, e a nota dela, simplesmente não voltam);
 *  - `crm_leads`: `fn_can_view_lead`; as atividades só são lidas para os
 *    negócios que voltaram dessa consulta.
 * E toda consulta filtra `organization_id` da org ativa, além da RLS. Quem
 * confere: `lib/conversas/carregar-notas-do-lead.test.ts` (o filtro em toda
 * consulta, nenhum admin) e `tests/invariants/notas-do-lead-seguem-a-visibilidade.test.ts`
 * (a RLS no banco: setor, outra org, own_and_unassigned, contato pessoal, grupo).
 *
 * ═══ Tetos cortam o MAIS ANTIGO ═══
 * Notas e atividades vêm da mais nova para a mais antiga com o limite: num lead
 * grande, o que fica de fora é o histórico velho, nunca a nota de ontem (e a
 * deduplicação do 3C continua vendo as recentes dos dois lados). A mescla
 * reordena por tempo.
 *
 * ═══ A família da conversa ═══
 * contato da conversa → negócios dele (próprios e "related" por
 * `crm_lead_links`) → contatos desses negócios (principal e "related") → todas
 * as conversas (não grupo) desses contatos → as notas delas. Mais as atividades
 * `type = 'note'` dos negócios (3C, integrações). Tudo com teto.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { rotuloDoCanalDaConversa } from "@/lib/channels/estado";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { idDaNotaDaLigacao } from "@/lib/webhooks/tres-c-nota-da-ligacao";
import {
  mesclarNotasDoLead,
  type AtividadeDeNota,
  type ConversaDoLead,
  type NegocioDoLead,
  type NotaDeConversaLida,
  type NotaDoLead,
} from "@/lib/conversas/notas-do-lead";

/** Os mesmos valores de `contatos-relacionados/route.ts` (importar a rota puxaria o handler inteiro). */
const ALVO_CONTATO = "contact";
const VINCULO_RELACIONADO = "related";

export const TETO_DE_NEGOCIOS = 20;
export const TETO_DE_CONTATOS = 20;
export const TETO_DE_CONVERSAS = 50;
export const TETO_DE_NOTAS = 500;
export const TETO_DE_ATIVIDADES = 200;

const COLUNAS_DA_NOTA =
  "id, conversation_id, body, created_by_user_id, created_by_name, created_at, media_storage_path, media_mime, media_size_bytes, media_expired_at, media_retention_days";

export type ResultadoDasNotasDoLead =
  | { ok: true; notas: NotaDoLead[] }
  | { ok: false; motivo: "conversa_nao_encontrada" | "erro_de_leitura" };

interface LinhaDaConversa {
  id: string;
  contact_id: string;
  channel: string | null;
  channel_sessions?: { display_name: string | null; phone_number: string | null } | null;
}

function rotuloDaConversa(c: LinhaDaConversa): string | null {
  // O mesmo texto do badge do canal no Inbox (apelido, senão número).
  const sessao = rotuloDoCanalDaConversa(c.channel_sessions);
  const canal = c.channel?.trim() || null;
  if (canal && sessao) return `${canal} · ${sessao}`;
  return sessao ?? canal;
}

function unicos(ids: Array<string | null | undefined>, teto: number): string[] {
  return [...new Set(ids.filter((v): v is string => typeof v === "string" && v.length > 0))].slice(0, teto);
}

export async function carregarNotasDoLead(
  supabase: SupabaseClient,
  organizationId: string,
  conversationId: string,
): Promise<ResultadoDasNotasDoLead> {
  const { data: conversa, error: errConversa } = await supabase
    .from("conversations")
    .select("id, contact_id, channel, is_group, channel_sessions:channel_session_id(display_name, phone_number)")
    .eq("organization_id", organizationId)
    .eq("id", conversationId)
    .maybeSingle();
  if (errConversa) return { ok: false, motivo: "erro_de_leitura" };
  if (!conversa) return { ok: false, motivo: "conversa_nao_encontrada" };
  const atual = conversa as unknown as LinhaDaConversa & { is_group: boolean };
  const contatoAtual = atual.contact_id;

  // Grupo não tem "lead" por trás: fica só com as notas dele mesmo.
  let negocios: NegocioDoLead[] = [];
  let contatos: string[] = [contatoAtual];
  if (!atual.is_group) {
    const [proprios, relacionados] = await Promise.all([
      supabase
        .from("crm_leads")
        .select("id")
        .eq("organization_id", organizationId)
        .eq("contact_id", contatoAtual)
        .limit(TETO_DE_NEGOCIOS),
      supabase
        .from("crm_lead_links")
        .select("lead_id")
        .eq("organization_id", organizationId)
        .eq("target_kind", ALVO_CONTATO)
        .eq("link_kind", VINCULO_RELACIONADO)
        .eq("target_id", contatoAtual)
        .limit(TETO_DE_NEGOCIOS),
    ]);
    if (proprios.error || relacionados.error) return { ok: false, motivo: "erro_de_leitura" };
    const idsDeNegocio = unicos(
      [
        ...((proprios.data ?? []) as Array<{ id: string }>).map((l) => l.id),
        ...((relacionados.data ?? []) as Array<{ lead_id: string }>).map((l) => l.lead_id),
      ],
      TETO_DE_NEGOCIOS,
    );

    if (idsDeNegocio.length > 0) {
      // A RLS de `crm_leads` decide quais desses negócios a pessoa enxerga.
      const { data: visiveis, error: errNegocios } = await supabase
        .from("crm_leads")
        .select("id, title, contact_id")
        .eq("organization_id", organizationId)
        .in("id", idsDeNegocio);
      if (errNegocios) return { ok: false, motivo: "erro_de_leitura" };
      const linhas = (visiveis ?? []) as Array<{ id: string; title: string | null; contact_id: string | null }>;
      negocios = linhas.map((l) => ({ id: l.id, title: l.title }));

      if (negocios.length > 0) {
        const { data: outrosContatos, error: errLinks } = await supabase
          .from("crm_lead_links")
          .select("target_id")
          .eq("organization_id", organizationId)
          .eq("target_kind", ALVO_CONTATO)
          .eq("link_kind", VINCULO_RELACIONADO)
          .in(
            "lead_id",
            negocios.map((n) => n.id),
          )
          .limit(TETO_DE_CONTATOS);
        if (errLinks) return { ok: false, motivo: "erro_de_leitura" };
        contatos = unicos(
          [
            contatoAtual,
            ...linhas.map((l) => l.contact_id),
            ...((outrosContatos ?? []) as Array<{ target_id: string }>).map((l) => l.target_id),
          ],
          TETO_DE_CONTATOS,
        );
      }
    }
  }

  const { data: irmas, error: errIrmas } = await supabase
    .from("conversations")
    .select("id, contact_id, channel, channel_sessions:channel_session_id(display_name, phone_number)")
    .eq("organization_id", organizationId)
    .in("contact_id", contatos)
    .eq("is_group", false)
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(TETO_DE_CONVERSAS);
  if (errIrmas) return { ok: false, motivo: "erro_de_leitura" };
  const linhasDeConversa = [atual, ...((irmas ?? []) as unknown as LinhaDaConversa[]).filter((c) => c.id !== atual.id)];

  // O nome dos contatos "related" (cônjuge, sócio…): o rótulo da nota deles.
  const idsRelacionados = unicos(
    linhasDeConversa.map((c) => (c.contact_id !== contatoAtual ? c.contact_id : null)),
    TETO_DE_CONTATOS,
  );
  const nomeDoRelacionado = new Map<string, string>();
  if (idsRelacionados.length > 0) {
    const { data: outros, error: errContatos } = await supabase
      .from("contacts")
      .select("id, name, display_name, phone_number")
      .eq("organization_id", organizationId)
      .in("id", idsRelacionados);
    if (errContatos) return { ok: false, motivo: "erro_de_leitura" };
    for (const c of (outros ?? []) as Array<{ id: string; name: string | null; display_name: string | null; phone_number: string | null }>) {
      nomeDoRelacionado.set(c.id, rotuloDoContato(c));
    }
  }
  const conversas: ConversaDoLead[] = linhasDeConversa.map((c) => ({
    id: c.id,
    rotulo: rotuloDaConversa(c),
    contatoRelacionado: c.contact_id !== contatoAtual ? (nomeDoRelacionado.get(c.contact_id) ?? rotuloDoContato(null)) : null,
  }));

  const [notas, atividades] = await Promise.all([
    supabase
      .from("conversation_notes")
      .select(COLUNAS_DA_NOTA)
      .eq("organization_id", organizationId)
      .in(
        "conversation_id",
        conversas.map((c) => c.id),
      )
      .order("created_at", { ascending: false })
      .limit(TETO_DE_NOTAS),
    negocios.length > 0
      ? supabase
          .from("crm_lead_activities")
          .select("id, lead_id, source_module, type, reason, payload, performed_at, performed_by_user_id")
          .eq("organization_id", organizationId)
          .eq("type", "note")
          .in(
            "lead_id",
            negocios.map((n) => n.id),
          )
          .order("performed_at", { ascending: false })
          .limit(TETO_DE_ATIVIDADES)
      : Promise.resolve({ data: [] as AtividadeDeNota[], error: null }),
  ]);
  if (notas.error || atividades.error) return { ok: false, motivo: "erro_de_leitura" };

  return {
    ok: true,
    notas: mesclarNotasDoLead({
      conversaAtualId: atual.id,
      conversas,
      notas: (notas.data ?? []) as unknown as NotaDeConversaLida[],
      negocios,
      atividades: (atividades.data ?? []) as unknown as AtividadeDeNota[],
      idDaNotaDaChamada: (chamada) => idDaNotaDaLigacao(organizationId, chamada),
    }),
  };
}
