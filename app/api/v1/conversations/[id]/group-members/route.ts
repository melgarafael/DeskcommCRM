/**
 * GET /api/v1/conversations/{id}/group-members — quem a equipe pode MENCIONAR
 * neste grupo (#5879).
 *
 * A lista vem do transporte, ao vivo, e não de uma tabela nossa: quem entrou ou
 * saiu do grupo pelo celular aparece (ou some) na próxima abertura do menu, sem
 * sincronização a manter. O nome segue a mesma ordem das bolhas de menção:
 * contato do CRM primeiro (`rotularParticipantes`), nome de perfil visto no
 * grupo nos últimos 90 dias depois (`completarMembrosPeloQueOGrupoJaViu`, #7250),
 * e telefone por último (`name: null`).
 *
 * O próprio número da conexão fica de fora: mencionar a si mesmo não notifica
 * ninguém, e o item só confundiria a lista.
 *
 * Quem pode ler: quem vê a conversa. A leitura é pelo cliente de SESSÃO, então
 * a régua é a RLS de `conversations` — a mesma da tela que abre o menu. O papel
 * mínimo é `agent`, o de quem pode responder: a lista só serve a quem escreve.
 *
 * Nunca 5xx por causa do canal fora do ar: o compositor trata `canal_indisponivel`
 * como "sem lista" e a mensagem continua saindo como texto.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { CHANNEL_SESSION_REF_COLUMNS, getAdapter, resolveSessionRef, type ChannelSessionRef } from "@/lib/channels";
import { canalMencionaEmGrupo } from "@/lib/channels/mencao-em-grupo";
import type { ChannelProvider } from "@/lib/channels/types";
import {
  completarMembrosPeloQueOGrupoJaViu,
  rotularParticipantes,
} from "@/lib/grupos/rotulos-de-participantes";
import { conversaForaDoAlcance } from "@/lib/inbox/conversa-ao-alcance";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Um participante como a tela recebe: o endereço da menção e como chamá-lo. */
export interface MembroDoGrupo {
  jid: string;
  lid: string | null;
  phone: string | null;
  name: string | null;
}

/** Nome primeiro (em ordem alfabética), depois quem só tem telefone. */
function ordemDaLista(a: MembroDoGrupo, b: MembroDoGrupo): number {
  if (a.name && !b.name) return -1;
  if (!a.name && b.name) return 1;
  return (a.name ?? a.phone ?? a.jid).localeCompare(b.name ?? b.phone ?? b.jid, "pt-BR", { sensitivity: "base" });
}

export async function GET(_req: NextRequest, ctx: Context): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;

  const authz = await requireRole("agent", { requestId, resource: "conversations" });
  if (!authz.ok) return authz.response;
  const organizationId = authz.org.orgId;
  const t = (texto: string) => traduzir(texto, authz.user.idioma ?? "pt-BR");

  if (!UUID_RE.test(id)) {
    return fail("not_found", t("Conversa não encontrada."), 404, { requestId });
  }

  const supabase = await createClient();
  const foraDoAlcance = await conversaForaDoAlcance(
    supabase,
    { organizationId, actor: { type: "user", id: authz.user.id } },
    id,
    { requestId, t },
  );
  if (foraDoAlcance) return foraDoAlcance;
  const { data: bruta, error } = await supabase
    .from("conversations")
    .select(`id, is_group, group_chat_id, channel_sessions:channel_session_id(${CHANNEL_SESSION_REF_COLUMNS}, phone_number)`)
    .eq("organization_id", organizationId)
    .eq("id", id)
    .maybeSingle();
  if (error) {
    return fail("internal_error", t("Não foi possível ler a conversa."), 500, { requestId });
  }
  if (!bruta) {
    return fail("not_found", t("Conversa não encontrada."), 404, { requestId });
  }
  const conversa = bruta as unknown as {
    is_group: boolean | null;
    group_chat_id: string | null;
    channel_sessions: (ChannelSessionRef & { phone_number: string | null }) | null;
  };
  if (!conversa.is_group || !conversa.group_chat_id) {
    return fail("nao_e_grupo", t("Esta conversa não é um grupo."), 422, { requestId });
  }
  const sessao = conversa.channel_sessions;
  // Canal que não sabe mencionar responde lista vazia — a tela nem abre o menu
  // (ela pergunta a mesma capacidade antes). Pergunta à capacidade, nunca ao nome.
  if (!sessao || !canalMencionaEmGrupo(sessao.provider)) {
    return ok([] as MembroDoGrupo[], { requestId });
  }
  const adapter = getAdapter(sessao.provider as ChannelProvider);
  const sessionRef = resolveSessionRef(sessao);
  if (!adapter.participantesDoGrupo || !sessionRef) {
    return ok([] as MembroDoGrupo[], { requestId });
  }

  let participantes: Awaited<ReturnType<NonNullable<typeof adapter.participantesDoGrupo>>>;
  try {
    participantes = await adapter.participantesDoGrupo({ sessionRef, groupChatId: conversa.group_chat_id });
  } catch (err) {
    logger.warn("[grupos] participantes do grupo não lidos", {
      organization_id: organizationId,
      conversation_id: id,
      causa: err instanceof Error ? err.message : "unknown",
    });
    return fail("canal_indisponivel", t("O WhatsApp desta conexão não respondeu."), 503, { requestId });
  }

  const meusDigitos = sessao.phone_number?.replace(/\D/g, "") || null;
  const outros = participantes.filter((p) => !meusDigitos || p.phone?.replace(/\D/g, "") !== meusDigitos);
  const rotulados = await rotularParticipantes(
    supabase,
    organizationId,
    outros.map((p) => ({ lid: p.lid, phone: p.phone, name: null })),
  );
  const comNomesVistos = await completarMembrosPeloQueOGrupoJaViu(
    supabase,
    organizationId,
    id,
    rotulados,
  );
  const membros: MembroDoGrupo[] = outros
    .map((p, i) => ({ jid: p.jid, lid: p.lid, phone: p.phone, name: comNomesVistos[i]?.name ?? null }))
    .sort(ordemDaLista);

  return ok(membros, { requestId });
}
