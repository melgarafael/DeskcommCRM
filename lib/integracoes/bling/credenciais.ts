/**
 * Credenciais do Bling no cofre — issue #5217.
 *
 * ─── Por que tabela própria e não `catalog_feed_sources` ────────────────────
 *
 * A fonte do feed guarda URL, formato e mapeamento; não tem onde morar segredo
 * de aplicativo OAuth (client_secret, access_token, refresh_token). Enfiar os
 * tokens num jsonb aberto faria a credencial aparecer em qualquer `select *` da
 * fonte, e o agendador lê a fonte toda batida. `bling_credentials` fica sem
 * GRANT para `authenticated` — só o service role (cron e rota de configuração)
 * alcança, como `amigo_credentials`.
 *
 * ─── Cifra ──────────────────────────────────────────────────────────────────
 *
 * Tudo que é segredo é cifrado antes de sair do processo com
 * `encryptWebhookSecret` (RPC `fn_encrypt_oauth`, AES-256, chave na GUC do
 * Supabase) — o mesmo cofre dos webhooks e do Amigo. Colunas `*_enc` guardam o
 * ciphertext; o `client_id` fica em texto porque não é segredo (o Bling exige
 * citá-lo na URL de autorização). Chave ausente = falha fechada: a gravação
 * responde motivo e o token não é guardado em claro.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";
import type { TokensDoBling } from "./oauth";

export interface CredenciaisBling {
  organizationId: string;
  clientId: string;
  clientSecret: string;
  accessToken: string | null;
  refreshToken: string | null;
  tokenExpiraEm: Date | null;
  status: string;
}

export class CredencialBlingIlegivelError extends Error {
  constructor(motivo: string) {
    super(motivo);
    this.name = "CredencialBlingIlegivelError";
  }
}

interface LinhaDeCredencial {
  organization_id: string;
  client_id: string;
  client_secret_enc: string;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  token_expira_em: string | null;
  status: string | null;
}

const COLUNAS =
  "organization_id,client_id,client_secret_enc,access_token_enc,refresh_token_enc,token_expira_em,status";

/**
 * Lê e abre a credencial ativa da organização. `null` = não há conexão do Bling
 * para ela (o caso normal). Credencial que existe mas não abre é ERRO, não
 * `null`: tratar como "sem conexão" faria a batida sair calada com o segredo
 * corrompido ou a chave de cifra ausente.
 */
export async function carregarCredenciaisBling(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
): Promise<CredenciaisBling | null> {
  const { data, error } = await admin
    .from("bling_credentials")
    .select(COLUNAS)
    .eq("organization_id", orgId)
    .eq("ativo", true)
    .maybeSingle();

  // Tabela ainda não migrada em instalação antiga: não é erro da rodada, é
  // ausência de conexão. O deploy aplica o baseline antes de subir a aplicação.
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") return null;
    throw new Error(`credencial_do_bling_leitura_falhou: ${error.message}`);
  }
  if (!data) return null;

  const linha = data as unknown as LinhaDeCredencial;
  const clientSecret = await decryptWebhookSecret(admin, linha.client_secret_enc);
  if (clientSecret === null) {
    throw new CredencialBlingIlegivelError("não foi possível abrir o client_secret do Bling");
  }

  let accessToken: string | null = null;
  if (linha.access_token_enc) {
    accessToken = await decryptWebhookSecret(admin, linha.access_token_enc);
    if (accessToken === null) {
      throw new CredencialBlingIlegivelError("não foi possível abrir o token de acesso do Bling");
    }
  }

  let refreshToken: string | null = null;
  if (linha.refresh_token_enc) {
    refreshToken = await decryptWebhookSecret(admin, linha.refresh_token_enc);
    if (refreshToken === null) {
      throw new CredencialBlingIlegivelError("não foi possível abrir o refresh_token do Bling");
    }
  }

  const expiraEm = linha.token_expira_em ? new Date(linha.token_expira_em) : null;

  return {
    organizationId: linha.organization_id,
    clientId: linha.client_id,
    clientSecret,
    accessToken,
    refreshToken,
    tokenExpiraEm: expiraEm && !Number.isNaN(expiraEm.getTime()) ? expiraEm : null,
    status: linha.status ?? "pendente",
  };
}

export interface EntradaDeCredenciaisBling {
  clientId: string;
  clientSecret: string;
  tokens?: TokensDoBling | null;
  ativo?: boolean;
}

/**
 * Grava (ou substitui) a conexão da organização. Sem `tokens`, só o par do
 * aplicativo é gravado — os tokens existentes na linha não são apagados, porque
 * upsert sem a coluna no payload preserva o valor atual.
 */
export async function salvarCredenciaisBling(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  entrada: EntradaDeCredenciaisBling,
): Promise<{ ok: true } | { ok: false; motivo: string }> {
  const clientId = entrada.clientId.trim();
  if (clientId === "" || entrada.clientSecret === "") {
    return { ok: false, motivo: "client_id e client_secret são obrigatórios" };
  }

  const clientSecretEnc = await encryptWebhookSecret(admin, entrada.clientSecret);
  if (clientSecretEnc === null) {
    return {
      ok: false,
      motivo: "não foi possível cifrar o segredo do Bling (chave de cifra ausente)",
    };
  }

  const payload: Record<string, unknown> = {
    organization_id: orgId,
    client_id: clientId,
    client_secret_enc: clientSecretEnc,
    ativo: entrada.ativo ?? true,
    updated_at: new Date().toISOString(),
  };

  if (entrada.tokens) {
    const accessTokenEnc = await encryptWebhookSecret(admin, entrada.tokens.accessToken);
    if (accessTokenEnc === null) {
      return {
        ok: false,
        motivo: "não foi possível cifrar o token de acesso do Bling (chave de cifra ausente)",
      };
    }
    payload.access_token_enc = accessTokenEnc;
    payload.token_expira_em = entrada.tokens.expiraEm.toISOString();
    if (entrada.tokens.refreshToken) {
      const refreshTokenEnc = await encryptWebhookSecret(admin, entrada.tokens.refreshToken);
      if (refreshTokenEnc === null) {
        return {
          ok: false,
          motivo: "não foi possível cifrar o refresh_token do Bling (chave de cifra ausente)",
        };
      }
      payload.refresh_token_enc = refreshTokenEnc;
    }
    payload.status = "conectado";
    payload.ultimo_erro = null;
  } else {
    payload.status = "pendente";
  }

  const { error } = await admin
    .from("bling_credentials")
    .upsert(payload, { onConflict: "organization_id" });
  if (error) {
    return { ok: false, motivo: `não foi possível gravar a credencial do Bling: ${error.message}` };
  }
  return { ok: true };
}

/**
 * Atualiza os tokens depois de uma renovação. Devolve `null` em sucesso ou a
 * mensagem do erro — mesmo contrato do `BancoDoFeed`.
 */
export async function gravarTokensBling(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  tokens: TokensDoBling,
): Promise<string | null> {
  const accessTokenEnc = await encryptWebhookSecret(admin, tokens.accessToken);
  if (accessTokenEnc === null) {
    return "não foi possível cifrar o token de acesso do Bling (chave de cifra ausente)";
  }
  const atualizacao: Record<string, unknown> = {
    access_token_enc: accessTokenEnc,
    token_expira_em: tokens.expiraEm.toISOString(),
    status: "conectado",
    ultimo_erro: null,
    updated_at: new Date().toISOString(),
  };
  if (tokens.refreshToken) {
    const refreshTokenEnc = await encryptWebhookSecret(admin, tokens.refreshToken);
    if (refreshTokenEnc === null) {
      return "não foi possível cifrar o refresh_token do Bling (chave de cifra ausente)";
    }
    atualizacao.refresh_token_enc = refreshTokenEnc;
  }

  const { error } = await admin
    .from("bling_credentials")
    .update(atualizacao)
    .eq("organization_id", orgId);
  return error ? error.message : null;
}

/** Marca a rodada como bem-sucedida — o resumo é o que o operador olha. */
export async function marcarSucessoBling(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  resumo: Record<string, unknown>,
): Promise<string | null> {
  const { error } = await admin
    .from("bling_credentials")
    .update({
      ultima_sincronizacao_em: new Date().toISOString(),
      ultimo_resumo: resumo,
      ultimo_erro: null,
      status: "conectado",
      updated_at: new Date().toISOString(),
    })
    .eq("organization_id", orgId);
  return error ? error.message : null;
}

/** Marca a falha da rodada; erro de token deixa o status visível para a tela. */
export async function registrarFalhaBling(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  motivo: string,
  erroDeToken: boolean,
): Promise<string | null> {
  const { error } = await admin
    .from("bling_credentials")
    .update({
      ultimo_erro: motivo.slice(0, 300),
      status: erroDeToken ? "token_expirado" : "erro",
      updated_at: new Date().toISOString(),
    })
    .eq("organization_id", orgId);
  return error ? error.message : null;
}
