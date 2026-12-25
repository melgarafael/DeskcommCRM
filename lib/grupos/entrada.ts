/**
 * Controle de entrada em grupos do WhatsApp (#6346).
 *
 * A regra de ouro desta fatia: a automação (API) só AGE quando confere o
 * número com prova. O pedido de entrada chega com `requesterId` em `@lid` e o
 * telefone à parte em `requesterPn`; os dígitos do `@lid` são identidade
 * opaca e NUNCA são lidos como telefone. Se o pedido não tem telefone (ou o
 * número não confere com nenhum pendente), o pedido FICA PENDENTE para uma
 * pessoa decidir — nenhum caminho recusa sozinho. A remoção segue a mesma
 * régua: na dúvida (sem confirmação ou com mais de um candidato), ninguém é
 * removido e a rota avisa a equipe.
 */
import { audit as auditReal } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { getAdapter, resolveSessionRef, CHANNEL_SESSION_REF_COLUMNS, type ChannelSessionRef } from "@/lib/channels";
import { capabilitiesOf, type ChannelProvider } from "@/lib/channels/capabilities";
import { samePhone } from "@/lib/channels/phone-variants";
import { lerControleDeEntradaPorApi } from "@/lib/grupos/entrada-por-api";
import type { PedidoDeEntradaDoGrupo } from "@/lib/channels/types";
import type { SupabaseClient } from "@supabase/supabase-js";

export type CodigoDeEntrada =
  | "sessao_nao_encontrada"
  | "canal_sem_controle_de_entrada"
  | "controle_de_entrada_por_api_desligado"
  | "pedido_nao_encontrado"
  | "pedido_ambiguo"
  | "participante_nao_confirmado"
  | "participante_ambiguo"
  | "aprovacao_nao_confirmada"
  | "decisao_nao_confirmada";

export class EntradaDeGrupoError extends Error {
  constructor(public readonly code: CodigoDeEntrada) {
    super(code);
    this.name = "EntradaDeGrupoError";
  }
}

export interface ParticipanteDoGrupo {
  jid: string;
  lid: string | null;
  phone: string | null;
}

export interface AtorDaEntrada {
  userId: string | null;
  apiTokenId: string | null;
}

export interface SessaoComEntrada {
  provider: ChannelProvider;
  sessionRef: string;
  groupsCapability: "full" | "limited" | "none";
  /** `metadata` da conexão: casa do interruptor por NÚMERO do controle por API. */
  metadata?: unknown;
}

export interface DepsDeEntrada {
  db: {
    lerSessao(organizationId: string, channelSessionId: string): Promise<SessaoComEntrada | null>;
  };
  pedidosDeEntrada(
    provider: ChannelProvider,
    sessionRef: string,
    groupChatId: string,
  ): Promise<PedidoDeEntradaDoGrupo[]>;
  aprovarPedidosDeEntrada(
    provider: ChannelProvider,
    sessionRef: string,
    groupChatId: string,
    requesterIds: string[],
  ): Promise<Array<{ requesterId: string; success: boolean }>>;
  recusarPedidosDeEntrada(
    provider: ChannelProvider,
    sessionRef: string,
    groupChatId: string,
    requesterIds: string[],
  ): Promise<Array<{ requesterId: string; success: boolean }>>;
  lerParticipantes(
    provider: ChannelProvider,
    sessionRef: string,
    groupChatId: string,
  ): Promise<ParticipanteDoGrupo[]>;
  removerParticipantes(
    provider: ChannelProvider,
    sessionRef: string,
    groupChatId: string,
    participantIds: string[],
  ): Promise<void>;
  lerAprovacaoDeEntrada(provider: ChannelProvider, sessionRef: string, groupChatId: string): Promise<boolean>;
  definirAprovacaoDeEntrada(
    provider: ChannelProvider,
    sessionRef: string,
    groupChatId: string,
    exigir: boolean,
  ): Promise<boolean>;
  audit(entry: {
    action: string;
    organizationId: string;
    actorUserId: string | null;
    actorApiTokenId: string | null;
    resourceId: string;
    requestId: string;
    metadata: Record<string, unknown>;
  }): Promise<void>;
}

export interface ContextoDaEntrada {
  organizationId: string;
  channelSessionId: string;
  groupChatId: string;
  ator: AtorDaEntrada;
  requestId: string;
}

/** Telefone só com dígitos suficientes para ser E.164; `null` = entrada inválida. */
export function normalizarTelefoneDeEntrada(raw: string): string | null {
  const digitos = raw.replace(/\D/g, "");
  if (digitos.length < 8 || digitos.length > 15) return null;
  return `+${digitos}`;
}

/** Pedidos cujo TELEFONE confere — nunca pelos dígitos do `@lid`. */
export function pedidosQueConferemComTelefone(
  pedidos: readonly PedidoDeEntradaDoGrupo[],
  telefone: string,
): PedidoDeEntradaDoGrupo[] {
  return pedidos.filter((p) => p.phone !== null && samePhone(p.phone, telefone));
}

async function sessaoComEntrada(deps: DepsDeEntrada, ctx: ContextoDaEntrada): Promise<SessaoComEntrada> {
  const sessao = await deps.db.lerSessao(ctx.organizationId, ctx.channelSessionId);
  if (!sessao) throw new EntradaDeGrupoError("sessao_nao_encontrada");
  if (sessao.groupsCapability === "none") throw new EntradaDeGrupoError("canal_sem_controle_de_entrada");
  // #6346 (decisão B) — as rotas por CHAVE só respondem depois que um Gerente
  // ligar "Permitir controle de entrada por API" neste número. Ausente/off é
  // fechado; a sessão de gerente (a tela) não depende do interruptor, porque
  // é dela que o interruptor é ligado. A chave de API não se liga sozinha.
  const veioPorChave = ctx.ator.apiTokenId !== null || ctx.ator.userId === null;
  if (veioPorChave && !lerControleDeEntradaPorApi(sessao.metadata)) {
    throw new EntradaDeGrupoError("controle_de_entrada_por_api_desligado");
  }
  return sessao;
}

export async function listarPedidosDeEntrada(
  deps: DepsDeEntrada,
  ctx: ContextoDaEntrada,
): Promise<PedidoDeEntradaDoGrupo[]> {
  const sessao = await sessaoComEntrada(deps, ctx);
  return deps.pedidosDeEntrada(sessao.provider, sessao.sessionRef, ctx.groupChatId);
}

/**
 * Aprova o pedido pendente que confere com o telefone informado.
 *
 * Sem confirmação (ou com mais de um candidato) NÃO age: o pedido continua
 * pendente. Em nenhum ramo esta função chama a recusa.
 */
export async function aprovarPedidoPorTelefone(
  deps: DepsDeEntrada,
  ctx: ContextoDaEntrada & { telefone: string },
): Promise<PedidoDeEntradaDoGrupo> {
  const sessao = await sessaoComEntrada(deps, ctx);
  const pendentes = await deps.pedidosDeEntrada(sessao.provider, sessao.sessionRef, ctx.groupChatId);
  const compativeis = pedidosQueConferemComTelefone(pendentes, ctx.telefone);
  if (compativeis.length === 0) throw new EntradaDeGrupoError("pedido_nao_encontrado");
  if (compativeis.length > 1) throw new EntradaDeGrupoError("pedido_ambiguo");
  const pedido = compativeis[0]!;
  const resultado = await deps.aprovarPedidosDeEntrada(sessao.provider, sessao.sessionRef, ctx.groupChatId, [
    pedido.requesterId,
  ]);
  if (!resultado.some((r) => r.requesterId === pedido.requesterId && r.success)) {
    throw new EntradaDeGrupoError("decisao_nao_confirmada");
  }
  await deps.audit({
    action: "channel.group_join_request_approved",
    organizationId: ctx.organizationId,
    actorUserId: ctx.ator.userId,
    actorApiTokenId: ctx.ator.apiTokenId,
    resourceId: ctx.channelSessionId,
    requestId: ctx.requestId,
    metadata: {
      group_chat_id: ctx.groupChatId,
      requester_id: pedido.requesterId,
      lid: pedido.lid,
      como: "telefone_conferido",
    },
  });
  return pedido;
}

/**
 * Recusa UM pedido explicitamente escolhido pelo `requesterId` que está na
 * lista de pendentes. É decisão humana/tela — a automação não infere recusa
 * por telefone.
 */
export async function recusarPedidoExplicito(
  deps: DepsDeEntrada,
  ctx: ContextoDaEntrada & { requesterId: string },
): Promise<PedidoDeEntradaDoGrupo> {
  const sessao = await sessaoComEntrada(deps, ctx);
  const pendentes = await deps.pedidosDeEntrada(sessao.provider, sessao.sessionRef, ctx.groupChatId);
  const pedido = pendentes.find((p) => p.requesterId === ctx.requesterId);
  if (!pedido) throw new EntradaDeGrupoError("pedido_nao_encontrado");
  const resultado = await deps.recusarPedidosDeEntrada(sessao.provider, sessao.sessionRef, ctx.groupChatId, [
    pedido.requesterId,
  ]);
  if (!resultado.some((r) => r.requesterId === pedido.requesterId && r.success)) {
    throw new EntradaDeGrupoError("decisao_nao_confirmada");
  }
  await deps.audit({
    action: "channel.group_join_request_rejected",
    organizationId: ctx.organizationId,
    actorUserId: ctx.ator.userId,
    actorApiTokenId: ctx.ator.apiTokenId,
    resourceId: ctx.channelSessionId,
    requestId: ctx.requestId,
    metadata: { group_chat_id: ctx.groupChatId, requester_id: pedido.requesterId, lid: pedido.lid },
  });
  return pedido;
}

/**
 * Remove o participante que confere com o telefone informado.
 *
 * O JID do participante pode ser `@lid`: a confirmação vem do `phone` (o `pn`
 * da lista). Sem confirmação ou com mais de um candidato, ninguém é removido.
 */
export async function removerParticipantePorTelefone(
  deps: DepsDeEntrada,
  ctx: ContextoDaEntrada & { telefone: string },
): Promise<ParticipanteDoGrupo> {
  const sessao = await sessaoComEntrada(deps, ctx);
  const participantes = await deps.lerParticipantes(sessao.provider, sessao.sessionRef, ctx.groupChatId);
  const compativeis = participantes.filter((p) => p.phone !== null && samePhone(p.phone, ctx.telefone));
  if (compativeis.length === 0) throw new EntradaDeGrupoError("participante_nao_confirmado");
  if (compativeis.length > 1) throw new EntradaDeGrupoError("participante_ambiguo");
  const alvo = compativeis[0]!;
  await deps.removerParticipantes(sessao.provider, sessao.sessionRef, ctx.groupChatId, [alvo.jid]);
  await deps.audit({
    action: "channel.group_participant_removed",
    organizationId: ctx.organizationId,
    actorUserId: ctx.ator.userId,
    actorApiTokenId: ctx.ator.apiTokenId,
    resourceId: ctx.channelSessionId,
    requestId: ctx.requestId,
    metadata: { group_chat_id: ctx.groupChatId, jid: alvo.jid, lid: alvo.lid, como: "telefone_conferido" },
  });
  return alvo;
}

export async function lerAprovacaoDeEntradaDoGrupo(
  deps: DepsDeEntrada,
  ctx: ContextoDaEntrada,
): Promise<boolean> {
  const sessao = await sessaoComEntrada(deps, ctx);
  return deps.lerAprovacaoDeEntrada(sessao.provider, sessao.sessionRef, ctx.groupChatId);
}

export async function definirAprovacaoDeEntradaDoGrupo(
  deps: DepsDeEntrada,
  ctx: ContextoDaEntrada & { exigir: boolean },
): Promise<boolean> {
  const sessao = await sessaoComEntrada(deps, ctx);
  const confirmado = await deps.definirAprovacaoDeEntrada(
    sessao.provider,
    sessao.sessionRef,
    ctx.groupChatId,
    ctx.exigir,
  );
  if (!confirmado) throw new EntradaDeGrupoError("aprovacao_nao_confirmada");
  await deps.audit({
    action: "channel.group_membership_approval_changed",
    organizationId: ctx.organizationId,
    actorUserId: ctx.ator.userId,
    actorApiTokenId: ctx.ator.apiTokenId,
    resourceId: ctx.channelSessionId,
    requestId: ctx.requestId,
    metadata: { group_chat_id: ctx.groupChatId, new_members_approval_required: ctx.exigir },
  });
  return confirmado;
}

function exigirMetodo<T>(metodo: T | undefined): T {
  if (typeof metodo !== "function") throw new EntradaDeGrupoError("canal_sem_controle_de_entrada");
  return metodo;
}

/** Monta as dependências reais: banco pela sessão + adapter do canal. */
export function criarDepsDeEntrada(admin: SupabaseClient): DepsDeEntrada {
  return {
    db: {
      async lerSessao(organizationId, channelSessionId) {
        const { data } = await admin
          .from("channel_sessions")
          .select(`id, metadata, ${CHANNEL_SESSION_REF_COLUMNS}`)
          .eq("organization_id", organizationId)
          .eq("id", channelSessionId)
          .maybeSingle();
        if (!data) return null;
        const ref = data as unknown as ChannelSessionRef & { metadata?: unknown };
        return {
          provider: ref.provider,
          sessionRef: resolveSessionRef(ref),
          groupsCapability: capabilitiesOf(ref.provider).groups,
          metadata: ref.metadata,
        };
      },
    },
    async pedidosDeEntrada(provider, sessionRef, groupChatId) {
      const adapter = getAdapter(provider);
      const metodo = exigirMetodo(adapter.pedidosDeEntrada);
      return metodo.call(adapter, { sessionRef, groupChatId });
    },
    async aprovarPedidosDeEntrada(provider, sessionRef, groupChatId, requesterIds) {
      const adapter = getAdapter(provider);
      const metodo = exigirMetodo(adapter.aprovarPedidosDeEntrada);
      return metodo.call(adapter, { sessionRef, groupChatId, requesterIds });
    },
    async recusarPedidosDeEntrada(provider, sessionRef, groupChatId, requesterIds) {
      const adapter = getAdapter(provider);
      const metodo = exigirMetodo(adapter.recusarPedidosDeEntrada);
      return metodo.call(adapter, { sessionRef, groupChatId, requesterIds });
    },
    async lerParticipantes(provider, sessionRef, groupChatId) {
      const adapter = getAdapter(provider);
      const metodo = exigirMetodo(adapter.participantesDoGrupo);
      return metodo.call(adapter, { sessionRef, groupChatId });
    },
    async removerParticipantes(provider, sessionRef, groupChatId, participantIds) {
      const adapter = getAdapter(provider);
      const metodo = exigirMetodo(adapter.removerParticipantesDoGrupo);
      return metodo.call(adapter, { sessionRef, groupChatId, participantIds });
    },
    async lerAprovacaoDeEntrada(provider, sessionRef, groupChatId) {
      const adapter = getAdapter(provider);
      const metodo = exigirMetodo(adapter.lerAprovacaoDeEntrada);
      return metodo.call(adapter, { sessionRef, groupChatId });
    },
    async definirAprovacaoDeEntrada(provider, sessionRef, groupChatId, exigir) {
      const adapter = getAdapter(provider);
      const metodo = exigirMetodo(adapter.definirAprovacaoDeEntrada);
      return metodo.call(adapter, { sessionRef, groupChatId, exigir });
    },
    async audit(entry) {
      await auditReal({
        action: entry.action as AuditAction,
        organizationId: entry.organizationId,
        actorUserId: entry.actorUserId,
        actorApiTokenId: entry.actorApiTokenId,
        resourceType: "channel_session_group",
        resourceId: entry.resourceId,
        requestId: entry.requestId,
        metadata: entry.metadata,
      });
    },
  };
}
