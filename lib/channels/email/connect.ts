/**
 * Conexão da caixa de e-mail — do lado de dentro do seam (issue #1121, fatia T1b).
 *
 * A rota e a tela não nomeiam o provider nem as colunas dele (invariante 1 de
 * `docs/doctrine/restricao-de-canal.md`, vigiado por `lint:channels`): elas
 * falam em "o endereço da caixa", "o segredo do webhook" e "a URL do webhook".
 * A leitura, a escrita e a identidade do canal moram aqui.
 *
 * O segredo do webhook (Resend/Svix) vive em `webhook_secret_encrypted`, a
 * MESMA coluna dos outros canais: a rota neutra do webhook já decifra de lá e
 * entrega ao seam sem saber de quem é. Nenhuma função deste arquivo devolve o
 * segredo — nem em claro, nem cifrado.
 *
 * Toda consulta leva `organization_id` À MÃO: o client é de service role e
 * ignora a RLS. A única pergunta que atravessa organizações de propósito é a
 * de "esta caixa já está ativa em outra sessão?", que precisa alcançar a
 * conexão de outra empresa para não trocar a URL de quem já atende.
 */
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { metadataInicialDoCanal } from "@/lib/ai/elegibilidade/pre-go-live";
import { chaveDeEmail } from "@/lib/contacts/duplicados";
import { estadoDaContaResend } from "@/lib/email/resend-da-organizacao";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";

import { DRIVER_DE_EMAIL_PADRAO, normalizarEmail } from "../adapters/email";
import { CHANNEL_PROVIDER_EMAIL } from "../capabilities";
import { reactivateChannelSession } from "../reactivate";
import { fecharAvisoDePausaDoCanalArquivado } from "@/lib/channels/central-de-pausa";

/** Como o canal se chama PARA O USUÁRIO. */
export const ROTULO_DO_CANAL = "E-mail";

/** O provider do canal de e-mail no seam. */
export const EMAIL_CHANNEL_PROVIDER = CHANNEL_PROVIDER_EMAIL;

export interface EmailSession {
  id: string;
  emailAddress: string | null;
  displayName: string | null;
  status: string | null;
  webhookPathToken: string | null;
  hasWebhookSecret: boolean;
  archivedAt: string | null;
  metadata: Record<string, unknown> | null;
}

const COLUNAS =
  "id, email_address, display_name, status, webhook_path_token, webhook_secret_encrypted, archived_at, metadata";

function toSessao(row: Record<string, unknown> | null): EmailSession | null {
  if (!row) return null;
  return {
    id: row.id as string,
    emailAddress: (row.email_address as string) ?? null,
    displayName: (row.display_name as string) ?? null,
    status: (row.status as string) ?? null,
    webhookPathToken: (row.webhook_path_token as string) ?? null,
    hasWebhookSecret: !!row.webhook_secret_encrypted,
    archivedAt: (row.archived_at as string) ?? null,
    metadata: (row.metadata as Record<string, unknown> | null) ?? null,
  };
}

/**
 * A sessão deste canal na organização — a ATIVA primeiro. Reconectar por cima de
 * uma arquivada precisa trazer a linha de volta, não criar outra ao lado.
 *
 * LANÇA quando a consulta falha: "não há sessão" e "não consegui perguntar"
 * levam a desfechos diferentes (conectar de novo × tentar depois).
 */
export async function acharSessaoDoEmail(
  admin: SupabaseClient,
  organizationId: string,
): Promise<EmailSession | null> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select(COLUNAS)
    .eq("organization_id", organizationId)
    .eq("provider", EMAIL_CHANNEL_PROVIDER)
    .order("archived_at", { ascending: true, nullsFirst: true })
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`email_session_lookup_failed: ${error.message}`);
  return toSessao((data as Record<string, unknown>[] | null)?.[0] ?? null);
}

/** O token do caminho neutro do webhook (`/api/v1/webhooks/channel/<token>`). */
export function novoTokenDeCaminho(): string {
  return randomBytes(24).toString("hex");
}

/** Normaliza (trim + minúsculas) e valida o endereço da caixa. */
function normalizarEnderecoDaCaixa(valor: string): string | null {
  const base = chaveDeEmail({ email: valor, email_normalized: null });
  return normalizarEmail(base);
}

/**
 * O segredo que o painel do provedor mostra para assinar o webhook chega no
 * formato `whsec_…` (Resend/Svix). Fora disso não há o que conferir na entrada:
 * gravar um valor qualquer deixaria a caixa "conectada" recusando ou aceitando
 * todo evento sem prova de origem.
 */
function segredoNoFormatoDoWebhook(valor: string): boolean {
  return /^whsec_[A-Za-z0-9+/=_-]{8,}$/.test(valor.trim());
}

/**
 * A caixa já está ATIVA em outra sessão — desta ou de outra organização?
 *
 * Pergunta feita ANTES de gravar: o índice único da caixa ativa chega tarde
 * (depois do INSERT) e o erro do Postgres não diz ao operador onde desligar.
 * Recusar aqui deixa a conexão existente intacta. A resposta é só sim/não:
 * nada da outra conexão sai daqui.
 *
 * LANÇA quando a consulta falha: na dúvida, não se mexe na caixa de ninguém.
 */
export async function enderecoAtivoEmOutraSessao(
  admin: SupabaseClient,
  endereco: string,
  sessaoPropria: string | null,
): Promise<boolean> {
  let q = admin
    .from("channel_sessions")
    .select("id")
    .eq("provider", EMAIL_CHANNEL_PROVIDER)
    .eq("email_address", endereco)
    .is("archived_at", null);
  if (sessaoPropria) q = q.neq("id", sessaoPropria);
  const { data, error } = await q.limit(1);
  if (error) throw new Error(`email_address_lookup_failed: ${error.message}`);
  return ((data as unknown[] | null) ?? []).length > 0;
}

export interface ConexaoEmailInput {
  organizationId: string;
  endereco: string;
  segredoDoWebhook: string;
  userId?: string;
  requestId?: string;
}

export type DesfechoDaConexaoEmail =
  | {
      ok: true;
      channelSessionId: string;
      emailAddress: string;
      webhookPathToken: string;
      status: string;
      reactivated: boolean;
    }
  | { ok: false; reason: string; status: number };

/**
 * Grava (ou ressuscita) a conexão da caixa.
 *
 * A ordem: normaliza, confere o segredo, mede a conta da organização, recusa
 * caixa em uso, cifra e só então grava. O `webhook_path_token` e o segredo
 * giram em TODA conexão — reconectar é o gesto de quem desconfia de vazamento,
 * e a URL antiga precisa deixar de valer.
 */
export async function conectarEmail(
  admin: SupabaseClient,
  input: ConexaoEmailInput,
): Promise<DesfechoDaConexaoEmail> {
  const endereco = normalizarEnderecoDaCaixa(input.endereco);
  if (!endereco) {
    return { ok: false, reason: "email_address_invalid", status: 422 };
  }

  const segredo = input.segredoDoWebhook.trim();
  if (!segredoNoFormatoDoWebhook(segredo)) {
    return { ok: false, reason: "email_webhook_secret_missing", status: 422 };
  }

  let conta: Awaited<ReturnType<typeof estadoDaContaResend>>;
  try {
    conta = await estadoDaContaResend(admin, input.organizationId);
  } catch {
    return { ok: false, reason: "email_account_unavailable", status: 503 };
  }
  if (!conta) {
    return { ok: false, reason: "email_account_missing", status: 409 };
  }

  let existente: EmailSession | null;
  try {
    existente = await acharSessaoDoEmail(admin, input.organizationId);
  } catch {
    return { ok: false, reason: "email_lookup_failed", status: 503 };
  }

  let emUso: boolean;
  try {
    emUso = await enderecoAtivoEmOutraSessao(admin, endereco, existente?.id ?? null);
  } catch {
    return { ok: false, reason: "email_lookup_failed", status: 503 };
  }
  if (emUso) {
    return { ok: false, reason: "email_address_in_use", status: 409 };
  }

  const segredoCifrado = await encryptWebhookSecret(admin, segredo);
  if (!segredoCifrado) {
    return { ok: false, reason: "email_encryption_unavailable", status: 422 };
  }

  const webhookPathToken = novoTokenDeCaminho();
  const linha = {
    organization_id: input.organizationId,
    provider: EMAIL_CHANNEL_PROVIDER,
    email_address: endereco,
    display_name: endereco,
    webhook_secret_encrypted: segredoCifrado,
    webhook_path_token: webhookPathToken,
    status: "WORKING",
  };
  // O driver escolhido pela conexão mora no `metadata` da sessão, junto dos
  // campos que já existiam; reconectar preserva o restante do blob e fixa o
  // driver padrão desta fatia (Resend).
  const metadataDaConexao = (base: Record<string, unknown> | null | undefined) => ({
    ...(base ?? metadataInicialDoCanal()),
    driver: DRIVER_DE_EMAIL_PADRAO,
  });

  if (existente) {
    // Reconectar é RESSUSCITAR: a linha arquivada volta à vida no mesmo update,
    // e a auditoria da volta sai de `reactivateChannelSession`.
    const r = await reactivateChannelSession(
      admin,
      {
        organizationId: input.organizationId,
        channelSessionId: existente.id,
        archivedAt: existente.archivedAt,
      },
      { ...linha, metadata: metadataDaConexao(existente.metadata) },
      {
        userId: input.userId ?? "",
        requestId: input.requestId ?? null,
        metadata: {
          provider: EMAIL_CHANNEL_PROVIDER,
          email_address: endereco,
          driver: DRIVER_DE_EMAIL_PADRAO,
        },
      },
    );
    if (r.error) {
      return { ok: false, reason: "email_save_failed", status: 500 };
    }
    return {
      ok: true,
      channelSessionId: existente.id,
      emailAddress: endereco,
      webhookPathToken,
      status: "WORKING",
      reactivated: Boolean(existente.archivedAt),
    };
  }

  const { data, error } = await admin
    .from("channel_sessions")
    .insert({ ...linha, metadata: metadataDaConexao(null) })
    .select("id")
    .maybeSingle();
  if (error) {
    // Duas conexões simultâneas do mesmo endereço ainda chegam ao índice
    // único; o nome do índice não distingue org, mas o desfecho é o mesmo.
    if ((error as { code?: string }).code === "23505") {
      return { ok: false, reason: "email_address_in_use", status: 409 };
    }
    return { ok: false, reason: "email_save_failed", status: 500 };
  }
  const channelSessionId = (data as { id: string } | null)?.id ?? null;
  if (!channelSessionId) {
    return { ok: false, reason: "email_save_failed", status: 500 };
  }
  return {
    ok: true,
    channelSessionId,
    emailAddress: endereco,
    webhookPathToken,
    status: "WORKING",
    reactivated: false,
  };
}

export type DesfechoDaDesconexaoEmail =
  | { ok: true; channelSessionId: string; emailAddress: string | null }
  | { ok: false; reason: string; status: number };

/**
 * Desconecta a caixa ativa: arquiva a sessão, marca STOPPED e gira o token do
 * caminho, como o bot. A linha fica como âncora do histórico; reconectar pelo
 * mesmo endereço ressuscita esta linha em vez de criar outra ao lado.
 */
export async function desconectarEmail(
  admin: SupabaseClient,
  organizationId: string,
): Promise<DesfechoDaDesconexaoEmail> {
  let sessao: EmailSession | null;
  try {
    sessao = await acharSessaoDoEmail(admin, organizationId);
  } catch {
    return { ok: false, reason: "email_lookup_failed", status: 503 };
  }
  if (!sessao || sessao.archivedAt) {
    return { ok: false, reason: "email_not_connected", status: 404 };
  }

  const agora = new Date().toISOString();
  const { error } = await admin
    .from("channel_sessions")
    .update({
      archived_at: agora,
      status: "STOPPED",
      last_status_change_at: agora,
      webhook_path_token: novoTokenDeCaminho(),
    })
    .eq("organization_id", organizationId)
    .eq("id", sessao.id);
  if (error) {
    return { ok: false, reason: "email_save_failed", status: 500 };
  }
  await fecharAvisoDePausaDoCanalArquivado(admin, {
    id: sessao.id,
    organization_id: organizationId,
  });
  return { ok: true, channelSessionId: sessao.id, emailAddress: sessao.emailAddress };
}
