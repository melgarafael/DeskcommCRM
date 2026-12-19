/**
 * Credencial do provedor hospedado de QR (#4917, fatia F1).
 *
 * ─── Módulo opcional da instalação, desligado de fábrica ────────────────────
 *
 * No molde do `DATAFY_ENABLED`: só `UAZAPI_ENABLED=true` abre o canal. Sem
 * isso não há aba, a entrada do webhook recusa a entrega e o envio desiste
 * antes de tocar na rede. Quem lê é `canalUazapiLigado()`.
 *
 * ─── Credencial POR ORGANIZAÇÃO, cifrada ────────────────────────────────────
 *
 * O token da instância é a credencial da conta que o provedor cria para esta
 * organização. Ele NÃO vem do ambiente: quem o grava cifra com
 * `encryptWebhookSecret` (`fn_encrypt_oauth`, a mesma cifra do Datafy e do
 * SMS). Seguimos o precedente do SMS: a coluna cifrada é
 * `channel_sessions.webhook_secret_encrypted`, porque o provedor repete esse
 * mesmo token no corpo do aviso — ele autentica o envio E a origem do webhook,
 * uma fonte só. O `UAZAPI_SERVER_URL` é só o endereço do servidor do provedor
 * (não é segredo) e continua no ambiente da instalação, como o
 * `DATAFY_API_BASE_URL`.
 *
 * Uma sessão por credencial da organização: `criarSessaoUazapi` recusa criar
 * outra sessão com o mesmo token ou o mesmo id de instância, e a resolução
 * filtra por `organization_id` (o client de serviço ignora RLS).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { timingSafeEqual } from "node:crypto";

import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";
import { metadataInicialDoCanal } from "@/lib/ai/elegibilidade/pre-go-live";

import { ARCHIVED_AT, queryTolerantToMissingArchived } from "../archived";
import { CHANNEL_PROVIDER_UAZAPI } from "../capabilities";

/** Nota de privacidade do módulo: o dado da conversa sai da VPS. */
export const UAZAPI_PRIVACY_NOTE =
  "Os dados da conversa passam por servidor de terceiro: a instância do WhatsApp roda no provedor hospedado, fora da VPS.";

/** Tamanho mínimo aceito para um token de instância — não é segredo curto. */
const MIN_TOKEN_LEN = 8;

export interface UazapiCredentials {
  /** A conexão (`channel_sessions.id`) — escopo da organização. */
  channelSessionId: string;
  /** Id da instância no provedor (`channel_sessions.uazapi_instance_id`). */
  instanceId: string;
  /** Base sem barra final, ex.: `https://api.uazapi.com`. */
  baseUrl: string;
  /** Token da instância. Nunca entra em log nem em URL. */
  token: string;
}

/**
 * A instalação liga este canal?
 *
 * Só `true` literal liga (sem diferenciar caixa, com `trim`): um `.env` escrito
 * à mão com `1`, `sim` ou espaço sobrando não pode ligar o canal por acidente.
 * O parâmetro existe para o teste; em produção o padrão lê o ambiente.
 */
export function canalUazapiLigado(valor: string | undefined = process.env.UAZAPI_ENABLED): boolean {
  return (valor ?? "").trim().toLowerCase() === "true";
}

/**
 * Raiz da API do provedor hospedado. Vazio, inválida ou com credencial na URL
 * devolve `null` — falhar fechado é melhor que chamar um host arbitrário com o
 * token da organização no cabeçalho.
 */
export function uazapiServerUrl(valor: string | undefined = process.env.UAZAPI_SERVER_URL): string | null {
  const bruta = (valor ?? "").trim();
  if (!bruta) return null;
  let url: URL;
  try {
    url = new URL(bruta);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function tokensIguais(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  try {
    return timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

/**
 * Credencial gravada na sessão DESTA ORGANIZAÇÃO que atende esta instância.
 *
 * `null` = não há token gravado (canal não conectado) ou falta o servidor.
 * **LANÇA quando a consulta falha** — descartar o `error` foi metade do defeito
 * da issue #236.
 */
export async function resolveUazapiCreds(
  admin: SupabaseClient,
  lookup: { organizationId: string; sessionRef: string },
): Promise<UazapiCredentials | null> {
  const { organizationId, sessionRef } = lookup;
  if (!organizationId || !sessionRef) return null;

  const base = () =>
    admin
      .from("channel_sessions")
      .select("id, uazapi_instance_id, webhook_secret_encrypted")
      .eq("organization_id", organizationId)
      .eq("uazapi_instance_id", sessionRef);
  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );
  if (error) {
    throw new Error(
      `uazapi_creds_lookup_failed: ${error.code ?? "sem_codigo"} ${error.message ?? ""}`.trim(),
    );
  }

  const linha = data as {
    id?: string;
    uazapi_instance_id?: unknown;
    webhook_secret_encrypted?: unknown;
  } | null;
  if (!linha?.id || !linha.webhook_secret_encrypted) return null;

  const baseUrl = uazapiServerUrl();
  if (!baseUrl) return null;

  const token = await decryptWebhookSecret(admin, linha.webhook_secret_encrypted as string);
  if (!token) return null;

  return {
    channelSessionId: linha.id,
    instanceId: typeof linha.uazapi_instance_id === "string" ? linha.uazapi_instance_id : sessionRef,
    baseUrl,
    token,
  };
}

/**
 * Procura outra sessão ATIVA da mesma organização com a mesma credencial
 * (mesmo id de instância ou mesmo token decifrado). Devolve o id da sessão
 * conflitante, ou `null`.
 */
export async function sessaoComMesmaCredencialUazapi(
  admin: SupabaseClient,
  input: { organizationId: string; instanceId: string; token: string; ignorarSessaoId?: string | null },
): Promise<string | null> {
  const base = () =>
    admin
      .from("channel_sessions")
      .select("id, uazapi_instance_id, webhook_secret_encrypted")
      .eq("organization_id", input.organizationId)
      .eq("provider", CHANNEL_PROVIDER_UAZAPI);
  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null),
    () => base(),
  );
  if (error) {
    throw new Error(
      `uazapi_credencial_conflito_lookup_failed: ${error.code ?? "sem_codigo"} ${error.message ?? ""}`.trim(),
    );
  }
  const linhas = (Array.isArray(data) ? data : []) as Array<{
    id: string;
    uazapi_instance_id?: unknown;
    webhook_secret_encrypted?: unknown;
  }>;
  for (const linha of linhas) {
    if (!linha?.id || linha.id === input.ignorarSessaoId) continue;
    if (linha.uazapi_instance_id === input.instanceId) return linha.id;
    if (!linha.webhook_secret_encrypted) continue;
    const token = await decryptWebhookSecret(admin, linha.webhook_secret_encrypted as string);
    if (token && tokensIguais(token, input.token)) return linha.id;
  }
  return null;
}

/**
 * Cria a sessão do canal nesta organização com a credencial CIFRADA.
 *
 * É a fundação da porta que a tela de Conexões vai chamar na próxima fatia:
 * hoje não há rota/tela (fragmento `nada_mudou`), mas a regra de produto já
 * mora aqui — cifra o token, recusa a segunda sessão com a mesma credencial e
 * falha fechado com o módulo desligado.
 */
export async function criarSessaoUazapi(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    instanceId: string;
    token: string;
    displayName?: string | null;
    phoneNumber?: string | null;
  },
): Promise<{ error: string | null; channelSessionId: string | null }> {
  if (!canalUazapiLigado()) return { error: "uazapi_canal_desligado", channelSessionId: null };
  const organizationId = input.organizationId?.trim();
  const instanceId = input.instanceId?.trim();
  const token = input.token?.trim();
  if (!organizationId || !instanceId) return { error: "uazapi_instancia_obrigatoria", channelSessionId: null };
  if (!token || token.length < MIN_TOKEN_LEN) return { error: "uazapi_token_curto", channelSessionId: null };
  if (!uazapiServerUrl()) return { error: "uazapi_servidor_ausente", channelSessionId: null };

  const conflito = await sessaoComMesmaCredencialUazapi(admin, { organizationId, instanceId, token });
  if (conflito) return { error: "uazapi_credencial_em_uso", channelSessionId: null };

  const cifrado = await encryptWebhookSecret(admin, token);
  if (!cifrado) return { error: "uazapi_cifra_indisponivel", channelSessionId: null };

  const { data, error } = await admin
    .from("channel_sessions")
    .insert({
      organization_id: organizationId,
      provider: CHANNEL_PROVIDER_UAZAPI,
      uazapi_instance_id: instanceId,
      webhook_secret_encrypted: cifrado,
      display_name: input.displayName ?? "WhatsApp QR hospedado",
      phone_number: input.phoneNumber ?? null,
      status: "WORKING",
      metadata: metadataInicialDoCanal(),
    })
    .select("id")
    .maybeSingle();
  return {
    error: error?.message ?? null,
    channelSessionId: (data as { id: string } | null)?.id ?? null,
  };
}
