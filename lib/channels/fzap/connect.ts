/**
 * Ciclo de vida da conexão FZAP — do lado de dentro do seam.
 *
 * As rotas e a tela falam em "canal de WhatsApp por QR" e "servidor de WhatsApp";
 * o nome do provedor e as colunas dele moram aqui e em `../whatsapp-qr` (barrel
 * neutro). Toda consulta usa service role, então o filtro por `organization_id`
 * é manual em cada consulta.
 *
 * Nada destrutivo na instância: desconectar e excluir removem SÓ o webhook que
 * nós registramos. Nunca chamamos `/session/logout`, `/session/reset` nem
 * `DELETE /admin/users` — a instância do operador continua existindo.
 */
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { metadataInicialDoCanal } from "@/lib/ai/elegibilidade/pre-go-live";
import { DEFAULT_APP_NAME } from "@/lib/branding";
import { fecharAvisoDePausaDoCanalArquivado } from "@/lib/channels/central-de-pausa";
import { resolverSaudeDaConexaoRemovida } from "@/lib/channels/health";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";

import { CHANNEL_PROVIDER_FZAP } from "../capabilities";
import type { EstadoDoCanal } from "../estado";
import { reactivateChannelSession } from "../reactivate";
import { credenciaisDaInstanciaFzap, modoGerenciadoFzap } from "./credentials";
import { fzapRequest, normalizarBaseUrl } from "./http";
import { telefoneDoJid } from "./inbound";

export { modoGerenciadoFzap };

const ROTULO_DO_CANAL = "FZAP";
const PROVIDER = CHANNEL_PROVIDER_FZAP;

const EVENTOS = ["Message", "Receipt", "ReadReceipt", "Connected", "Disconnected", "MediaRetry"] as const;

export interface ConexaoFzapNaTela {
  id: string;
  display_name: string | null;
  phone_number: string | null;
  status: string | null;
  fzap_instance_id: string | null;
  fzap_webhook_id: string | null;
  webhook_path_token: string | null;
  webhook_url: string | null;
  created_at: string | null;
}

interface FalhaDaConexao {
  ok: false;
  status: number;
  code: string;
  message: string;
}

interface ConexaoCriada {
  ok: true;
  channelSessionId: string;
  displayName: string;
  webhookUrl: string;
  instanceId: string | null;
}

export interface EstadoVivoFzap {
  session_id: string;
  display_name: string | null;
  phone_number: string | null;
  connected: boolean;
  logged_in: boolean;
  qr_code: string | null;
  jid: string | null;
  status: EstadoDoCanal;
  reachable: boolean;
}

export type ResultadoConexaoFzap =
  | ConexaoCriada
  | { ok: true; status: "STARTING" }
  | { ok: true; estado: EstadoVivoFzap }
  | { ok: true; webhook: "removido" | "sem_webhook" | "falhou" }
  | FalhaDaConexao;

function falha(status: number, code: string, message: string): FalhaDaConexao {
  return { ok: false, status, code, message };
}

export function urlDoWebhook(base: string, pathToken: string): string {
  return `${base.replace(/\/+$/, "")}/api/v1/webhooks/channel/${pathToken}`;
}

function nomeDeExibicao(informado: string | undefined, phone: string | null, instanceId: string | null): string {
  const limpo = informado?.trim();
  if (limpo) return limpo;
  return `WhatsApp ${phone ?? instanceId ?? "conectado"}`;
}

function extrairId(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const id = (data as { id?: unknown }).id;
  return typeof id === "string" && id.trim() ? id : null;
}

function corpoDoWebhook(url: string, segredo: string): Record<string, unknown> {
  return {
    url,
    label: DEFAULT_APP_NAME,
    events: EVENTOS,
    headers: { "x-fzap-secret": segredo },
  };
}

async function registrarWebhook(
  baseUrl: string,
  token: string,
  url: string,
  segredo: string,
  webhookIdExistente?: string | null,
): Promise<{ ok: true; id: string; criado: boolean } | FalhaDaConexao> {
  const body = corpoDoWebhook(url, segredo);

  if (webhookIdExistente) {
    const put = await fzapRequest<{ id?: unknown } | null>({
      baseUrl,
      auth: { kind: "instance", token },
      method: "PUT",
      path: `/webhook/${encodeURIComponent(webhookIdExistente)}`,
      body,
    });
    if (put.ok) {
      // Webhook já existia: atualizado, não criado. Se a gravação da sessão
      // falhar depois, ele NÃO pode ser removido (é o webhook vivo da conexão).
      return { ok: true, id: extrairId(put.data) ?? webhookIdExistente, criado: false };
    }
    const naoAchou = put.status === 404 || /not\s*found/i.test(put.detalhe);
    if (!naoAchou) {
      return falha(502, "upstream_unavailable", "O servidor de WhatsApp não aceitou a URL do webhook.");
    }
  }

  const post = await fzapRequest<{ id?: unknown } | null>({
    baseUrl,
    auth: { kind: "instance", token },
    method: "POST",
    path: "/webhook",
    body,
  });
  if (!post.ok) {
    return falha(502, "upstream_unavailable", "O servidor de WhatsApp não aceitou a URL do webhook.");
  }
  const id = extrairId(post.data);
  if (!id) {
    return falha(502, "upstream_unavailable", "O servidor de WhatsApp não devolveu o identificador do webhook.");
  }
  return { ok: true, id, criado: true };
}

async function removerWebhook(baseUrl: string, token: string, id: string): Promise<boolean> {
  const res = await fzapRequest<unknown>({
    baseUrl,
    auth: { kind: "instance", token },
    method: "DELETE",
    path: `/webhook/${encodeURIComponent(id)}`,
  });
  if (res.ok) return true;
  return res.status === 404;
}

export function mapearStatusFzap(input: {
  connected?: boolean | null;
  loggedIn?: boolean | null;
  qrCode?: string | null;
}): { status: EstadoDoCanal; qrCode: string | null } {
  const connected = input.connected === true;
  const loggedIn = input.loggedIn === true;
  const qr = typeof input.qrCode === "string" && input.qrCode.length > 0 ? input.qrCode : null;

  if (loggedIn) return { status: "WORKING", qrCode: null };
  if (connected) {
    if (qr) return { status: "SCAN_QR_CODE", qrCode: qr };
    return { status: "STARTING", qrCode: null };
  }
  return { status: "STOPPED", qrCode: null };
}

interface DbErrorLike {
  code?: string | null;
  message?: string | null;
}

interface SessaoExistente {
  id: string;
  archivedAt: string | null;
  webhookPathToken: string | null;
  webhookId: string | null;
}

async function acharSessaoParaConexao(
  admin: SupabaseClient,
  input: { organizationId: string; baseUrl: string; instanceId: string | null },
): Promise<{ sessao: SessaoExistente | null; error: DbErrorLike | null }> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("id, archived_at, webhook_path_token, fzap_webhook_id, fzap_base_url, fzap_instance_id")
    .eq("organization_id", input.organizationId)
    .eq("provider", PROVIDER);

  if (error) return { sessao: null, error: error as DbErrorLike };
  const rows = ((data as Array<Record<string, unknown>> | null) ?? []).filter((r) => {
    if (r.fzap_base_url !== input.baseUrl) return false;
    const instanceId = (r.fzap_instance_id as string | null) ?? null;
    return input.instanceId ? instanceId === input.instanceId : instanceId === null;
  });
  const escolhida = rows.find((r) => (r.archived_at ?? null) === null) ?? rows[0] ?? null;
  if (!escolhida) return { sessao: null, error: null };
  return {
    sessao: {
      id: String(escolhida.id),
      archivedAt: (escolhida.archived_at as string | null) ?? null,
      webhookPathToken: (escolhida.webhook_path_token as string | null) ?? null,
      webhookId: (escolhida.fzap_webhook_id as string | null) ?? null,
    },
    error: null,
  };
}

async function salvarSessao(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    existente: SessaoExistente | null;
    baseUrl: string;
    instanceId: string | null;
    tokenEncrypted: string;
    webhookSecretEncrypted: string;
    webhookId: string;
    webhookPathToken: string;
    phoneNumber: string | null;
    displayName: string;
    userId: string;
    requestId: string;
  },
): Promise<{ error: DbErrorLike | null; channelSessionId: string | null }> {
  const patch = {
    display_name: input.displayName,
    phone_number: input.phoneNumber,
    fzap_instance_id: input.instanceId,
    fzap_base_url: input.baseUrl,
    fzap_token_encrypted: input.tokenEncrypted,
    webhook_secret_encrypted: input.webhookSecretEncrypted,
    fzap_webhook_id: input.webhookId,
    webhook_path_token: input.webhookPathToken,
    status: "STARTING",
    status_reason: null,
  };

  if (input.existente) {
    if (input.existente.archivedAt) {
      const r = await reactivateChannelSession(
        admin,
        {
          organizationId: input.organizationId,
          channelSessionId: input.existente.id,
          archivedAt: input.existente.archivedAt,
        },
        patch,
        {
          userId: input.userId,
          requestId: input.requestId,
          metadata: { provider: PROVIDER, fzap_instance_id: input.instanceId },
        },
      );
      return {
        error: r.error ?? null,
        channelSessionId: input.existente.id,
      };
    }

    const { error } = await admin
      .from("channel_sessions")
      .update(patch)
      .eq("organization_id", input.organizationId)
      .eq("id", input.existente.id);
    return {
      error: (error as DbErrorLike | null) ?? null,
      channelSessionId: input.existente.id,
    };
  }

  const { data, error } = await admin
    .from("channel_sessions")
    .insert({
      ...patch,
      organization_id: input.organizationId,
      provider: PROVIDER,
      metadata: metadataInicialDoCanal(),
    })
    .select("id")
    .maybeSingle();
  return {
    error: (error as DbErrorLike | null) ?? null,
    channelSessionId: (data as { id?: string } | null)?.id ?? null,
  };
}

export async function conectarFzapManual(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    baseUrl: string;
    token: string;
    webhookUrlBase: string;
    displayName?: string;
    userId: string;
    requestId: string;
  },
): Promise<ConexaoCriada | FalhaDaConexao> {
  const baseUrl = normalizarBaseUrl(input.baseUrl);
  if (!baseUrl) {
    return falha(422, "invalid_request", "Informe uma URL http(s) válida do servidor de WhatsApp.");
  }
  const token = input.token.trim();
  if (token.length < 8) {
    return falha(422, "invalid_request", "Informe um token válido da instância.");
  }

  const statusRes = await fzapRequest<Record<string, unknown> | null>({
    baseUrl,
    auth: { kind: "instance", token },
    method: "GET",
    path: "/session/status",
  });
  if (!statusRes.ok) {
    if (
      statusRes.status === 401 ||
      statusRes.status === 403 ||
      statusRes.status === 422 ||
      statusRes.motivo === "credencial" ||
      statusRes.motivo === "destino_invalido"
    ) {
      return falha(422, "invalid_request", "O servidor de WhatsApp recusou o token da instância.");
    }
    return falha(502, "upstream_unavailable", "Não foi possível falar com o servidor de WhatsApp.");
  }

  const dados =
    statusRes.data && typeof statusRes.data === "object" ? (statusRes.data as Record<string, unknown>) : {};
  const jid = typeof dados.jid === "string" ? dados.jid : null;
  const instanceId = typeof dados.instanceId === "string" && dados.instanceId.trim() ? dados.instanceId : null;
  const phone = telefoneDoJid(jid);
  const displayName = nomeDeExibicao(input.displayName, phone, instanceId);

  const { sessao: existente, error: erroLookup } = await acharSessaoParaConexao(admin, {
    organizationId: input.organizationId,
    baseUrl,
    instanceId,
  });
  if (erroLookup) {
    return falha(500, "internal_error", "Não foi possível consultar as conexões existentes.");
  }

  const segredo = randomBytes(32).toString("hex");
  const pathToken = randomBytes(24).toString("hex");
  const webhookUrl = urlDoWebhook(input.webhookUrlBase, pathToken);

  // Cifra ANTES de registrar o webhook: se a cifra faltar, nenhum webhook é
  // criado ou alterado na instância.
  const tokenEncrypted = await encryptWebhookSecret(admin, token);
  const segredoEncrypted = await encryptWebhookSecret(admin, segredo);
  if (!tokenEncrypted || !segredoEncrypted) {
    return falha(422, "invalid_request", "Cifra indisponível nesta instalação — a chave não foi configurada.");
  }

  // Reaproveita o webhook já registrado para esta sessão (PUT) em vez de criar
  // outro e deixar o antigo órfão na instância; 404 no PUT cai para POST.
  const webhook = await registrarWebhook(baseUrl, token, webhookUrl, segredo, existente?.webhookId);
  if (!webhook.ok) return webhook;

  const salvo = await salvarSessao(admin, {
    organizationId: input.organizationId,
    existente,
    baseUrl,
    instanceId,
    tokenEncrypted,
    webhookSecretEncrypted: segredoEncrypted,
    webhookId: webhook.id,
    webhookPathToken: pathToken,
    phoneNumber: phone,
    displayName,
    userId: input.userId,
    requestId: input.requestId,
  });

  if (salvo.error || !salvo.channelSessionId) {
    // Só compensa (remove) o webhook que ESTA chamada criou. Um PUT que
    // atualizou o webhook existente não pode ser apagado numa falha de gravação.
    if (webhook.criado) {
      await removerWebhook(baseUrl, token, webhook.id).catch(() => false);
    }
    if (salvo.error?.code === "23505") {
      return falha(409, "conflict", "Já existe uma conexão ativa para esta instância.");
    }
    return falha(500, "internal_error", "Não foi possível gravar a conexão.");
  }

  return {
    ok: true,
    channelSessionId: salvo.channelSessionId,
    displayName,
    webhookUrl,
    instanceId,
  };
}

export async function conectarFzapGerenciado(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    webhookUrlBase: string;
    displayName?: string;
    userId: string;
    requestId: string;
  },
): Promise<ConexaoCriada | FalhaDaConexao> {
  const modo = modoGerenciadoFzap();
  if (!modo) {
    return falha(422, "invalid_request", "O modo gerenciado não está habilitado nesta instalação.");
  }

  const token = randomBytes(32).toString("hex");
  const criada = await fzapRequest<{ id?: unknown } | null>({
    baseUrl: modo.baseUrl,
    auth: { kind: "admin", token: modo.adminToken },
    method: "POST",
    path: "/admin/users",
    body: { name: DEFAULT_APP_NAME, token },
  });
  if (!criada.ok) {
    return falha(502, "upstream_unavailable", "Não foi possível criar a instância no servidor de WhatsApp.");
  }
  const instanceId = extrairId(criada.data);
  if (!instanceId) {
    return falha(502, "upstream_unavailable", "O servidor de WhatsApp não devolveu o identificador da instância.");
  }

  const conexao = await fzapRequest<unknown>({
    baseUrl: modo.baseUrl,
    auth: { kind: "instance", token },
    method: "POST",
    path: "/session/connect",
    body: { immediate: true },
  });
  if (!conexao.ok) {
    return falha(502, "upstream_unavailable", "Não foi possível conectar a instância no servidor de WhatsApp.");
  }

  const segredo = randomBytes(32).toString("hex");
  const pathToken = randomBytes(24).toString("hex");
  const webhookUrl = urlDoWebhook(input.webhookUrlBase, pathToken);

  // Cifra ANTES de registrar o webhook: se a cifra faltar, nenhum webhook é
  // criado na instância recém-criada.
  const tokenEncrypted = await encryptWebhookSecret(admin, token);
  const segredoEncrypted = await encryptWebhookSecret(admin, segredo);
  if (!tokenEncrypted || !segredoEncrypted) {
    return falha(422, "invalid_request", "Cifra indisponível nesta instalação — a chave não foi configurada.");
  }

  // Instância gerenciada é sempre nova (id recém-criado em `/admin/users`):
  // não existe webhook anterior desta conexão para atualizar via PUT.
  const webhook = await registrarWebhook(modo.baseUrl, token, webhookUrl, segredo);
  if (!webhook.ok) return webhook;

  const displayName = nomeDeExibicao(input.displayName, null, instanceId);
  const salvo = await salvarSessao(admin, {
    organizationId: input.organizationId,
    existente: null,
    baseUrl: modo.baseUrl,
    instanceId,
    tokenEncrypted,
    webhookSecretEncrypted: segredoEncrypted,
    webhookId: webhook.id,
    webhookPathToken: pathToken,
    phoneNumber: null,
    displayName,
    userId: input.userId,
    requestId: input.requestId,
  });

  if (salvo.error || !salvo.channelSessionId) {
    // Desfaz só o webhook que esta chamada criou; a instância do admin NUNCA
    // é apagada por nós.
    if (webhook.criado) {
      await removerWebhook(modo.baseUrl, token, webhook.id).catch(() => false);
    }
    if (salvo.error?.code === "23505") {
      return falha(409, "conflict", "Já existe uma conexão ativa para esta instância.");
    }
    return falha(500, "internal_error", "Não foi possível gravar a conexão.");
  }

  return {
    ok: true,
    channelSessionId: salvo.channelSessionId,
    displayName,
    webhookUrl,
    instanceId,
  };
}

interface SessaoFzapCarregada {
  id: string;
  displayName: string | null;
  phoneNumber: string | null;
  status: EstadoDoCanal;
  archivedAt: string | null;
  baseUrl: string | null;
  token: string | null;
  instanceId: string | null;
  webhookId: string | null;
}

async function credenciaisPorSessaoId(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
): Promise<SessaoFzapCarregada | null> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select(
      "id, display_name, phone_number, status, archived_at, fzap_instance_id, fzap_base_url, fzap_token_encrypted, fzap_webhook_id",
    )
    .eq("organization_id", organizationId)
    .eq("provider", PROVIDER)
    .eq("id", channelSessionId)
    .maybeSingle();
  if (error) throw new Error(`fzap_session_lookup_failed: ${error.message}`);
  const row = data as Record<string, unknown> | null;
  if (!row) return null;

  const baseUrl = typeof row.fzap_base_url === "string" ? normalizarBaseUrl(row.fzap_base_url) : null;
  const cifrado = typeof row.fzap_token_encrypted === "string" ? row.fzap_token_encrypted : null;
  const token = cifrado ? await decryptWebhookSecret(admin, cifrado) : null;
  const statusBruto = typeof row.status === "string" ? row.status : "STOPPED";
  const status: EstadoDoCanal =
    statusBruto === "STARTING" ||
    statusBruto === "SCAN_QR_CODE" ||
    statusBruto === "WORKING" ||
    statusBruto === "STOPPED" ||
    statusBruto === "FAILED"
      ? statusBruto
      : "STOPPED";

  return {
    id: String(row.id),
    displayName: (row.display_name as string | null) ?? null,
    phoneNumber: (row.phone_number as string | null) ?? null,
    status,
    archivedAt: (row.archived_at as string | null) ?? null,
    baseUrl,
    token,
    instanceId: (row.fzap_instance_id as string | null) ?? null,
    webhookId: (row.fzap_webhook_id as string | null) ?? null,
  };
}

export async function reconectarFzap(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string },
): Promise<{ ok: true; status: "STARTING" } | FalhaDaConexao> {
  const sessao = await credenciaisPorSessaoId(admin, input.organizationId, input.channelSessionId);
  if (!sessao) return falha(404, "not_found", "Conexão não encontrada.");
  if (sessao.archivedAt !== null) return falha(404, "not_found", "Conexão não encontrada.");
  if (!sessao.baseUrl || !sessao.token) {
    return falha(422, "invalid_request", "A credencial desta conexão não está disponível.");
  }

  const res = await fzapRequest<unknown>({
    baseUrl: sessao.baseUrl,
    auth: { kind: "instance", token: sessao.token },
    method: "POST",
    path: "/session/connect",
    body: { immediate: true },
  });
  const jaConectado = !res.ok && (res.status === 409 || /already\s+(connected|logged\s*in)/i.test(res.detalhe));
  if (!res.ok && !jaConectado) {
    return falha(502, "upstream_unavailable", "Não foi possível reconectar a instância no servidor de WhatsApp.");
  }

  const { error } = await admin
    .from("channel_sessions")
    .update({ status: "STARTING", status_reason: null })
    .eq("organization_id", input.organizationId)
    .eq("id", input.channelSessionId)
    .eq("provider", PROVIDER);
  if (error) return falha(500, "internal_error", "Não foi possível atualizar o estado da conexão.");

  return { ok: true, status: "STARTING" };
}

export async function statusVivoFzap(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string },
): Promise<{ ok: true; estado: EstadoVivoFzap } | FalhaDaConexao> {
  const sessao = await credenciaisPorSessaoId(admin, input.organizationId, input.channelSessionId);
  if (!sessao) return falha(404, "not_found", "Conexão não encontrada.");
  if (sessao.archivedAt !== null) return falha(404, "not_found", "Conexão não encontrada.");

  const base = {
    session_id: sessao.id,
    display_name: sessao.displayName,
    phone_number: sessao.phoneNumber,
  };

  const atualizarStatus = async (novo: EstadoDoCanal) => {
    if (novo === sessao.status) return;
    await admin
      .from("channel_sessions")
      .update({ status: novo })
      .eq("organization_id", input.organizationId)
      .eq("id", input.channelSessionId)
      .eq("provider", PROVIDER);
  };

  if (!sessao.baseUrl || !sessao.token) {
    await atualizarStatus("FAILED");
    return {
      ok: true,
      estado: {
        ...base,
        connected: false,
        logged_in: false,
        qr_code: null,
        jid: null,
        status: "FAILED",
        reachable: true,
      },
    };
  }

  const res = await fzapRequest<Record<string, unknown> | null>({
    baseUrl: sessao.baseUrl,
    auth: { kind: "instance", token: sessao.token },
    method: "GET",
    path: "/session/status",
  });

  if (!res.ok) {
    const credencialRecusada =
      res.status === 401 ||
      res.status === 403 ||
      res.status === 422 ||
      res.motivo === "credencial" ||
      res.motivo === "destino_invalido";
    if (credencialRecusada) {
      await atualizarStatus("FAILED");
      return {
        ok: true,
        estado: {
          ...base,
          connected: false,
          logged_in: false,
          qr_code: null,
          jid: null,
          status: "FAILED",
          reachable: true,
        },
      };
    }
    return {
      ok: true,
      estado: {
        ...base,
        connected: false,
        logged_in: false,
        qr_code: null,
        jid: null,
        status: sessao.status,
        reachable: false,
      },
    };
  }

  const dados = res.data && typeof res.data === "object" ? (res.data as Record<string, unknown>) : {};
  const connected = dados.connected === true;
  const loggedIn = dados.loggedIn === true;
  const qrCode = typeof dados.qrCode === "string" && dados.qrCode.length > 0 ? dados.qrCode : null;
  const jid = typeof dados.jid === "string" ? dados.jid : null;
  const mapeado = mapearStatusFzap({ connected, loggedIn, qrCode });
  await atualizarStatus(mapeado.status);

  return {
    ok: true,
    estado: {
      ...base,
      connected,
      logged_in: loggedIn,
      qr_code: mapeado.qrCode,
      jid,
      status: mapeado.status,
      reachable: true,
    },
  };
}

async function buscarConexoesFzap(admin: SupabaseClient, organizationId: string): Promise<ConexaoFzapNaTela[]> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select(
      "id, display_name, phone_number, status, fzap_instance_id, fzap_webhook_id, webhook_path_token, created_at",
    )
    .eq("organization_id", organizationId)
    .eq("provider", PROVIDER)
    .is("archived_at", null)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`fzap_connections_lookup_failed: ${error.message}`);

  const rows = (data as Array<Record<string, unknown>> | null) ?? [];
  const basePublica = env.NEXT_PUBLIC_APP_URL;
  return rows.map((row) => {
    const pathToken =
      typeof row.webhook_path_token === "string" && row.webhook_path_token ? row.webhook_path_token : null;
    return {
      id: String(row.id),
      display_name: (row.display_name as string | null) ?? null,
      phone_number: (row.phone_number as string | null) ?? null,
      status: (row.status as string | null) ?? null,
      fzap_instance_id: (row.fzap_instance_id as string | null) ?? null,
      fzap_webhook_id: (row.fzap_webhook_id as string | null) ?? null,
      webhook_path_token: pathToken,
      webhook_url: pathToken ? urlDoWebhook(basePublica, pathToken) : null,
      created_at: (row.created_at as string | null) ?? null,
    };
  });
}

export async function listarConexoesFzap(
  admin: SupabaseClient,
  organizationId: string,
): Promise<ConexaoFzapNaTela[]> {
  return buscarConexoesFzap(admin, organizationId);
}

export async function estadoDasConexoesFzap(
  admin: SupabaseClient,
  organizationId: string,
): Promise<{
  label: string;
  modes: { managed: boolean; manual: true };
  connections: ConexaoFzapNaTela[];
}> {
  const connections = await buscarConexoesFzap(admin, organizationId);
  return {
    label: ROTULO_DO_CANAL,
    modes: { managed: Boolean(modoGerenciadoFzap()), manual: true },
    connections,
  };
}

export async function desconectarFzap(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string; userId: string; requestId: string },
): Promise<{ ok: true; webhook: "removido" | "sem_webhook" | "falhou" } | FalhaDaConexao> {
  // `userId`/`requestId` ficam no contrato para a rota auditar; a auditoria mora na rota.
  const sessao = await credenciaisPorSessaoId(admin, input.organizationId, input.channelSessionId);
  if (!sessao) return falha(404, "not_found", "Conexão não encontrada.");

  // Cifra ANTES de remover o webhook: se a cifra faltar, a linha ativa continua
  // apontando para o webhook que ainda existe na instância.
  const tokenNovo = await encryptWebhookSecret(admin, randomBytes(32).toString("hex"));
  const segredoNovo = await encryptWebhookSecret(admin, randomBytes(32).toString("hex"));
  if (!tokenNovo || !segredoNovo) {
    return falha(422, "invalid_request", "Cifra indisponível nesta instalação — a chave não foi configurada.");
  }

  let webhook: "removido" | "sem_webhook" | "falhou" = "sem_webhook";
  if (sessao.webhookId) {
    if (sessao.baseUrl && sessao.token) {
      const removido = await removerWebhook(sessao.baseUrl, sessao.token, sessao.webhookId).catch(() => false);
      webhook = removido ? "removido" : "falhou";
    } else {
      webhook = "falhou";
    }
  }

  const agora = new Date().toISOString();
  const arquivamento: Record<string, unknown> = {
    archived_at: agora,
    status: "STOPPED",
    status_reason: "desconectado_pelo_crm",
    last_status_change_at: agora,
    webhook_path_token: randomBytes(24).toString("hex"),
    webhook_secret_encrypted: segredoNovo,
    // Se o webhook não pôde ser removido, guarda o id para a exclusão ou uma
    // reconexão posterior encontrar o órfão; sem webhook vivo fica nulo.
    fzap_webhook_id: webhook === "falhou" ? sessao.webhookId : null,
  };
  // Com o webhook órfão preservado, mantém também o token válido da instância:
  // a limpeza posterior (exclusão/reconexão) precisa autenticar no FZAP com
  // ele. O caminho e o segredo do webhook continuam rotacionados para que
  // entregas do órfão não sejam aceitas.
  if (webhook !== "falhou") arquivamento.fzap_token_encrypted = tokenNovo;
  const { error } = await admin
    .from("channel_sessions")
    .update(arquivamento)
    .eq("organization_id", input.organizationId)
    .eq("id", input.channelSessionId)
    .eq("provider", PROVIDER);
  if (error) return falha(500, "internal_error", "Não foi possível arquivar a conexão.");

  // Todo arquivamento de `channel_sessions` resolve os avisos de saúde da conexão
  // removida (issue #1023). Best-effort como os demais fechamentos: não desfaz o
  // arquivamento nem derruba a desconexão.
  try {
    await resolverSaudeDaConexaoRemovida(admin, {
      id: input.channelSessionId,
      organization_id: input.organizationId,
      status: "STOPPED",
    });
  } catch (err) {
    logger.warn("desconexão FZAP: não fechei os avisos de saúde", {
      channel_session_id: input.channelSessionId,
      organization_id: input.organizationId,
      erro: err instanceof Error ? err.message : String(err),
    });
  }

  // Todo arquivamento de `channel_sessions` fecha o aviso de pausa (issue #2389).
  // Best-effort: uma falha aqui não desfaz o arquivamento nem derruba a desconexão.
  try {
    await fecharAvisoDePausaDoCanalArquivado(admin, {
      id: input.channelSessionId,
      organization_id: input.organizationId,
    });
  } catch (err) {
    logger.warn("desconexão FZAP: não fechei o aviso de pausa", {
      channel_session_id: input.channelSessionId,
      organization_id: input.organizationId,
      erro: err instanceof Error ? err.message : String(err),
    });
  }

  return { ok: true, webhook };
}

export async function limparWebhookFzapDaConexao(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string },
): Promise<"removido" | "nada_a_remover" | "falhou"> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("id, provider, fzap_instance_id, fzap_base_url, fzap_token_encrypted, fzap_webhook_id")
    .eq("organization_id", input.organizationId)
    .eq("id", input.channelSessionId)
    .eq("provider", PROVIDER)
    .maybeSingle();
  if (error) return "falhou";

  const row = data as Record<string, unknown> | null;
  if (!row) return "nada_a_remover";
  const webhookId = typeof row.fzap_webhook_id === "string" ? row.fzap_webhook_id : null;
  if (!webhookId) return "nada_a_remover";

  const baseUrlLinha = typeof row.fzap_base_url === "string" ? normalizarBaseUrl(row.fzap_base_url) : null;
  const cifrado = typeof row.fzap_token_encrypted === "string" ? row.fzap_token_encrypted : null;
  let tokenDaLinha: string | null = null;
  if (cifrado) {
    try {
      tokenDaLinha = await decryptWebhookSecret(admin, cifrado);
    } catch {
      tokenDaLinha = null;
    }
  }

  // Prefere a credencial da PRÓPRIA linha (inclusive arquivada): outra linha
  // ativa com o mesmo instanceId pode apontar para base/token diferentes, e o
  // webhook a remover é o desta linha.
  let baseUrl: string | null = baseUrlLinha;
  let token: string | null = tokenDaLinha;
  if (!baseUrl || !token) {
    const sessionRef =
      typeof row.fzap_instance_id === "string" && row.fzap_instance_id
        ? row.fzap_instance_id
        : baseUrlLinha;
    if (sessionRef) {
      try {
        const creds = await credenciaisDaInstanciaFzap(admin, {
          organizationId: input.organizationId,
          sessionRef,
        });
        if (creds) {
          baseUrl = baseUrl ?? creds.baseUrl;
          token = token ?? creds.token;
        }
      } catch {
        // Sem fallback possível: abaixo devolve "falhou" em vez de arriscar outra instância.
      }
    }
  }
  if (!baseUrl || !token) return "falhou";

  const removido = await removerWebhook(baseUrl, token, webhookId).catch(() => false);
  return removido ? "removido" : "falhou";
}
