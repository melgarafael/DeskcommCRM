import { createHash } from "node:crypto";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { audit } from "@/lib/audit";
import {
  TETO_NOME_DE_SESSAO_WAHA, nomeDaSessaoCabeNoWaha, nomeDaSessaoNovo, podeRenomearSessaoDoWaha,
} from "@/lib/channels/nome-da-sessao";
import { lerGuardarHistorico } from "@/lib/channels/acervo-do-historico";
import { resolverProxyDaConexao, semProxyNoMetadata } from "@/lib/channels/proxy-de-saida";
import type { WahaClient } from "@/lib/waha/client";
import { WahaSessionError } from "@/lib/waha/client";
import { sincronizarRecebimentoDeGrupos } from "@/lib/grupos/sincronizar-filtro";
import { lerLimiteEstourado } from "@/lib/cobranca/limites";

const channelSchema = z.object({
  id: z.string().uuid(), organization_id: z.string().uuid(), waha_session_name: z.string(),
  status: z.enum(["STARTING", "SCAN_QR_CODE", "WORKING", "STOPPED", "FAILED"]),
  display_name: z.string().nullable().optional(), phone_number: z.string().nullable().optional(),
  status_reason: z.string().nullable().optional(), archived_at: z.string().nullable().optional(),
  warmup_started_at: z.string().nullable().optional(), is_warmup_complete: z.boolean().optional(),
  // A opção por conexão da #999 mora no `metadata` (jsonb, SEM migration).
  metadata: z.record(z.string(), z.unknown()).optional(),
});
const receiptSchema = z.object({
  replay: z.boolean(), channel: channelSchema.nullable(), receipt_id: z.string().uuid(), lease_token: z.string().uuid().optional(),
});
export class ChannelConnectionError extends Error {
  constructor(public readonly code: string, public readonly status: number, public readonly technical?: Record<string, unknown>) { super(code); }
}
type Transport = Pick<WahaClient, "createSession" | "startExistingSession" | "stopSession" | "logoutSession" | "getVerifiedSession">
  & Partial<Pick<WahaClient, "definirRecebimentoDeGrupos">>;
export interface ConnectChannelInput {
  organizationId: string; idempotencyKey: string; userId: string; requestId: string;
  displayName?: string; onboarding?: boolean; restart?: boolean;
}

/** Única reserva WAHA: auth client reserva, service client confirma por lease+org.
 * HTTP não participa da transação. Falha mantém FAILED e identidade; retry
 * reutiliza o remoto existente. Nunca exclui uma sessão automaticamente.
 */
export async function connectWahaChannel(authDb: SupabaseClient, serviceDb: SupabaseClient, waha: Transport, input: ConnectChannelInput): Promise<{ channel: z.infer<typeof channelSchema>; replay: boolean }> {
  if (!z.string().uuid().safeParse(input.idempotencyKey).success) throw new ChannelConnectionError("idempotency_key_required", 422);
  const hash = createHash("sha256").update(JSON.stringify({ display_name: input.displayName ?? null, onboarding: input.onboarding ?? false, restart: input.restart ?? false })).digest("hex");
  const { data, error } = await authDb.rpc("fn_reserve_channel_connection", {
    p_org: input.organizationId, p_key: input.idempotencyKey, p_hash: hash,
    p_display_name: input.displayName ?? null, p_onboarding: input.onboarding ?? false,
  });
  if (error) {
    // O gatilho de canais do plano (spec cobrança §5) recusa de dentro da
    // reserva. Sobe CRU: a rota traduz para 409 com o número, e embrulhar aqui
    // apagaria a mensagem que o carrega.
    if (lerLimiteEstourado(error)) throw error;
    const code = ["idempotency_conflict", "connection_in_progress", "connection_mfa_required", "connection_forbidden"].find((c) => error.message.includes(c));
    throw new ChannelConnectionError(code ?? "connection_reservation_failed", error.code === "42501" ? 403 : code ? 409 : 500);
  }
  const receipt = receiptSchema.parse(data);
  const channel = receipt.channel;
  if (!channel || channel.organization_id !== input.organizationId) throw new ChannelConnectionError("connection_reservation_missing", 410);
  // A senha do proxy (#4916) é write-only: nem o replay nem a resposta da
  // criação podem devolver o `metadata` com ela.
  if (receipt.replay) return { channel: { ...channel, metadata: semProxyNoMetadata(channel.metadata) ?? undefined }, replay: true };
  if (!receipt.lease_token) throw new ChannelConnectionError("connection_lease_lost", 409);
  let created = false;
  async function finish(status: string, reason?: string) {
    const result = await serviceDb.rpc("fn_finish_channel_connection", {
      p_org: input.organizationId, p_receipt: receipt.receipt_id, p_lease: receipt.lease_token,
      p_status: status, p_reason: reason ?? null, p_created: created,
    });
    if (result.error) throw new ChannelConnectionError("connection_checkpoint_failed", 503);
    return result.data;
  }
  // Teto do WAHA conferido AQUI, antes de qualquer chamada ao transporte.
  //
  // Deixar passar é o defeito da issue #667: o WAHA devolve um 400 opaco no
  // meio do fluxo, com a reserva já feita, e o card de Conexões fica preso em
  // `Parado`. Nome fora do teto não é falha de transporte — é dado de uma
  // instalação cujo banco ainda não recebeu o backfill da 0232.
  //
  // O que dá para curar, é curado; o que não dá, para aqui. A fronteira é a
  // da 0232 (`podeRenomearSessaoDoWaha`), e ela existe porque renomear um
  // canal que já pareou o desliga do diretório de sessão do WAHA — o número
  // some e só volta com QR novo. A reserva é fechada em `FAILED` para não
  // travar a próxima tentativa.
  if (!nomeDaSessaoCabeNoWaha(channel.waha_session_name)) {
    if (!podeRenomearSessaoDoWaha(channel)) {
      await finish("FAILED", "session_name_too_long");
      throw new ChannelConnectionError("connection_session_name_too_long", 409, {
        waha_session_name: channel.waha_session_name,
        comprimento: channel.waha_session_name.length,
        teto: TETO_NOME_DE_SESSAO_WAHA,
      });
    }
    try {
      channel.waha_session_name = await renomearSessaoParaOTeto(serviceDb, channel);
    } catch (cause) {
      await finish("FAILED", "session_name_too_long");
      throw cause;
    }
  }
  try {
    // O proxy de saída (#4916) é resolvido UMA vez, pela régua única: o do
    // número, senão o padrão da empresa, senão nenhum. `undefined` = instalação
    // sem proxy, e aí a chamada continua sendo a de sempre (sem segundo
    // argumento), byte a byte como era antes do recurso. `null` = um proxy do
    // CRM foi removido: a sessão existente o perde na convergência.
    // Resolvido ANTES de parar a sessão: um proxy recusado falha a conexão sem
    // derrubar o que estava no ar.
    const proxy = await resolverProxyDaConexao(serviceDb, input.organizationId, channel.metadata);
    // Quem pede outro código pode ter acabado de conectar com o anterior: parar aqui
    // derrubaria o número recém-ligado. O start responde WORKING e a tela segue.
    const jaConectou = input.restart && (await waha.getVerifiedSession(channel.waha_session_name))?.status === "WORKING";
    if (input.restart && !jaConectou) await waha.stopSession(channel.waha_session_name);
    const guardarHistorico = lerGuardarHistorico(channel.metadata);
    const opcoes = {
      ...(guardarHistorico ? { guardarHistorico: true } : {}),
      ...(proxy !== undefined ? { proxy } : {}),
    };
    // A opção por conexão decide o corpo da criação (desligada por padrão —
    // decisão do mantenedor na #999). Com ela DESLIGADA a chamada continua
    // sendo a de sempre, sem segundo argumento: o rastro não muda para quem
    // não ligou nada — e o mesmo vale para quem não configurou proxy.
    const creation = Object.keys(opcoes).length
      ? await waha.createSession(channel.waha_session_name, opcoes)
      : await waha.createSession(channel.waha_session_name);
    created = creation.created;
    if (created) await finish("remote_created");
    // Pedir o código já grava o telefone na sessão do WAHA. Se ele vence antes de a pessoa
    // digitar, sobra uma credencial pela metade: todo start tenta ENTRAR com ela, o WhatsApp
    // recusa e «Gerar outro código» falha para sempre. Número que nunca pareou não tem o
    // que perder, então a tentativa morta é descartada antes de subir.
    // `phone_number` nulo não basta: só a leitura de Conexões o grava, e um número conectado
    // pelo assistente trabalha sem ele. Quem já conectou começou o aquecimento, a mesma régua
    // do cron `channel-health`. Campo ausente na linha: na dúvida, não descarta.
    else if (
      channel.phone_number === null && channel.warmup_started_at === null && channel.is_warmup_complete === false
      && ["FAILED", "STOPPED"].includes(creation.session.status)
    ) {
      if (creation.session.status === "FAILED") await waha.stopSession(channel.waha_session_name);
      await waha.logoutSession(channel.waha_session_name);
    }
    const remote = await waha.startExistingSession(channel.waha_session_name);
    if (remote.name !== channel.waha_session_name || !["STARTING", "SCAN_QR_CODE", "WORKING"].includes(remote.status)) {
      throw new Error("connection_postcondition_failed");
    }
    const persisted = channelSchema.parse(await finish(remote.status));
    if (persisted.organization_id !== input.organizationId || persisted.id !== channel.id || persisted.status !== remote.status) {
      throw new Error("connection_checkpoint_mismatch");
    }
    // Sessão (re)criada nasce ignorando grupos; reativar um canal arquivado mantém
    // o mesmo id e as linhas LIGADAS de `channel_session_groups`. Ressincroniza o
    // filtro com o banco (sem PUT quando já está certo). Nunca lança.
    await sincronizarRecebimentoDeGrupos(
      serviceDb,
      waha.definirRecebimentoDeGrupos ? (ref, receber) => waha.definirRecebimentoDeGrupos!(ref, receber) : undefined,
      { organizationId: input.organizationId, channelSessionId: channel.id, sessionRef: channel.waha_session_name },
    );
    void audit({ action: channel.archived_at ? "channel.reactivated" : "channel.connected", actorUserId: input.userId,
      organizationId: input.organizationId, resourceType: "channel_session", resourceId: channel.id,
      requestId: input.requestId, metadata: { provider: "waha", origin: input.onboarding ? "onboarding" : "connections" } });
    return { channel: { ...persisted, metadata: semProxyNoMetadata(persisted.metadata) ?? undefined }, replay: false };
  } catch (cause) {
    const code = "connection_repair_required";
    await finish("FAILED", code);
    throw new ChannelConnectionError(code, 502, cause instanceof WahaSessionError
      ? { operation: cause.operation, http_status: cause.httpStatus } : undefined);
  }
}

/**
 * Troca o nome fora do teto por um `org_<8>_<32>`, e só quando é seguro.
 *
 * A guarda de `podeRenomearSessaoDoWaha` é repetida no WHERE de propósito: a
 * decisão em memória parte de uma linha lida antes, e o que impede o UPDATE de
 * alcançar um canal pareado precisa estar no próprio UPDATE. Nenhuma linha
 * casada = ninguém renomeia e ninguém finge que renomeou.
 */
export async function renomearSessaoParaOTeto(
  db: SupabaseClient,
  canal: { id: string; organization_id: string; waha_session_name: string },
): Promise<string> {
  const novo = nomeDaSessaoNovo(canal.organization_id);
  const { data, error } = await db.from("channel_sessions")
    .update({ waha_session_name: novo })
    .eq("organization_id", canal.organization_id).eq("id", canal.id)
    .is("phone_number", null).neq("status", "WORKING")
    .select("id").maybeSingle();
  if (error || !data) {
    throw new ChannelConnectionError("connection_session_name_too_long", 409, {
      waha_session_name: canal.waha_session_name,
      comprimento: canal.waha_session_name.length,
      teto: TETO_NOME_DE_SESSAO_WAHA,
      renomeio_recusado: true,
    });
  }
  return novo;
}

/** Ações manuais aguardam apenas a reserva em execução; FAILED é recuperável. */
export async function assertWahaConnectionIdle(db: SupabaseClient,
  organizationId: string, channelSessionId: string): Promise<void> {
  const { data, error } = await db.from("channel_connection_requests")
    .select("id, lease_until").eq("organization_id", organizationId)
    .eq("channel_session_id", channelSessionId).in("state", ["processing"])
    .order("lease_until", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new ChannelConnectionError("connection_reservation_failed", 503);
  if (data && new Date(data.lease_until).getTime() > Date.now()) throw new ChannelConnectionError("connection_in_progress", 409);
}
