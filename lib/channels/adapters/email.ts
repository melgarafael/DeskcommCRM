/**
 * Adapter do e-mail de atendimento (issue #1121, fatia T1).
 *
 * O e-mail nasce como canal pelo caminho de SAÍDA: o endereço do destinatário
 * é o e-mail normalizado do contato (`contacts.email_normalized`, ou
 * `contacts.email` quando o normalizado falta — `RecipientInput.email`), e o
 * remetente é a conta Resend da ORGANIZAÇÃO (`organization_resend_accounts`,
 * #3560) — nunca o roteador da instalação, que é de e-mail de sistema.
 *
 * ─── Driver escolhido pela CONEXÃO ──────────────────────────────────────────
 *
 * O provider continua um só (`email`), mas o transporte sai de um driver
 * escolhido pelo dado da sessão (`channel_sessions.metadata.driver`, gravado
 * pela conexão). Resend é o 1º driver implementado; SMTP/IMAP ou Microsoft 365
 * entram depois como outros drivers do mesmo provider, sem vocabulário novo de
 * provider. Sessão antiga sem o campo `driver` continua valendo como `resend`.
 * Driver desconhecido RECUSA com erro explícito (`email_driver_unknown`), nunca
 * cai em Resend em silêncio.
 *
 * ─── O que esta fatia cobre, e o que não cobre ───────────────────────────────
 *
 * Cobre: provider no seam, texto livre na saída, `From:` na caixa conectada da
 * sessão (`channel_sessions.email_address`), `Reply-To:` na mesma caixa e os
 * cabeçalhos de fio (`In-Reply-To`/`References`) para a resposta do cliente
 * cair na conversa certa.
 *
 * NÃO cobre (fatias seguintes da #1121): transporte de ENTRADA (webhook de
 * recebimento), contato unificado, rascunho do agente e Microsoft 365. Por
 * isso `acceptsInboundWebhook` continua falso para `email`: inventar um
 * caminho de entrada que ainda não existe prometeria o que não há.
 *
 * ─── Por que o endereço fica FORA de `PROVIDERS_DE_TELEFONE` ────────────────
 *
 * O contato de e-mail é endereçado por `contacts.email`/`email_normalized`, não
 * por telefone. Quem tem um número na mão não alcança ninguém por e-mail, e a
 * prospecção por número não pode tratar um provider sem telefone como alcançável.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";

import { CHANNEL_PROVIDER_EMAIL } from "../capabilities";
import { driverResend } from "../email/driver-resend";
import {
  ASSUNTO_SEM_ASSUNTO,
  assuntoDoEmail,
  cabecalhosDoFio,
  normalizarEmail,
  textoEmHtml,
} from "../email/formato";
import type {
  ChannelAdapter,
  ChannelHealth,
  ChannelTenantScope,
  OutboundEnvelope,
  RecipientInput,
} from "../types";

// Quem importa os helpers pelo adapter (conexão e testes) continua com o mesmo
// caminho; a implementação mora em `../email/formato`, compartilhada com os
// drivers.
export { ASSUNTO_SEM_ASSUNTO, assuntoDoEmail, cabecalhosDoFio, normalizarEmail, textoEmHtml };

/** O driver que uma sessão sem o campo `driver` usa (conexões antigas). */
export const DRIVER_DE_EMAIL_PADRAO = "resend" as const;

export type NomeDeDriverDeEmail = typeof DRIVER_DE_EMAIL_PADRAO;

/** O contrato mínimo que todo driver de transporte do canal `email` cumpre. */
export interface DriverDeEmail {
  readonly nome: NomeDeDriverDeEmail;
  enviar(input: {
    admin: SupabaseClient;
    envelope: OutboundEnvelope;
    destinatario: string;
    corpo: string;
  }): Promise<{ externalId: string | null }>;
  verificarSaude(input: {
    admin: SupabaseClient;
    organizationId: string;
    sessionRef: string;
  }): Promise<ChannelHealth>;
}

/**
 * O ponto de escolha de driver. A chave vem do `metadata.driver` da sessão:
 * ausente (sessão antiga) vale o padrão `resend`; valor fora do registro
 * RECUSA nomeando o driver, em vez de cair no primeiro driver em silêncio.
 */
const DRIVERS_DE_EMAIL: Record<string, DriverDeEmail> = {
  [driverResend.nome]: driverResend,
};

export function escolherDriverDeEmail(metadata: unknown): DriverDeEmail {
  const registro =
    metadata !== null && typeof metadata === "object"
      ? (metadata as Record<string, unknown>)
      : {};
  const bruto = registro.driver;
  if (bruto === undefined || bruto === null) {
    return DRIVERS_DE_EMAIL[DRIVER_DE_EMAIL_PADRAO]!;
  }
  if (typeof bruto !== "string" || !Object.prototype.hasOwnProperty.call(DRIVERS_DE_EMAIL, bruto)) {
    throw new Error(
      `email_driver_unknown: driver de e-mail "${String(bruto)}" não é suportado. ` +
        `Drivers disponíveis: ${Object.keys(DRIVERS_DE_EMAIL).join(", ")}.`,
    );
  }
  return DRIVERS_DE_EMAIL[bruto]!;
}

/**
 * Lê o `metadata` da sessão de e-mail da organização e devolve o driver
 * escolhido. A consulta leva `organization_id` à mão (client service role) e
 * usa o endereço da caixa que identifica a sessão no provider.
 */
async function driverDaSessaoDeEmail(
  admin: SupabaseClient,
  organizationId: string,
  sessionRef: string,
): Promise<DriverDeEmail> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("metadata")
    .eq("organization_id", organizationId)
    .eq("provider", CHANNEL_PROVIDER_EMAIL)
    .eq("email_address", sessionRef)
    .is("archived_at", null)
    .maybeSingle();
  if (error) {
    throw new Error(
      `email_driver_lookup_failed: não foi possível ler a conexão de e-mail: ${error.message}`,
    );
  }
  return escolherDriverDeEmail((data as { metadata?: unknown } | null)?.metadata);
}

export const emailAdapter: ChannelAdapter = {
  provider: "email",

  resolveRecipient(input: RecipientInput): string | null {
    // E-mail é conversa 1:1 (`groups: "none"`): grupo fica fora desta fatia.
    if (input.isGroup) return null;
    return normalizarEmail(input.email ?? null);
  },

  /**
   * SEMPRE `true`, pelo mesmo motivo do Telegram: a credencial (chave Resend)
   * vive cifrada no banco e este método é síncrono. Responder `false` faria o
   * handler gravar `queued` sem tentar enviar. Quem desiste é `send`, que lança
   * `email_not_configured: ...` quando a conta da organização não existe ou não
   * pode ser lida.
   */
  isConfigured(): boolean {
    return true;
  },

  async send(envelope: OutboundEnvelope): Promise<{ externalId: string | null }> {
    if (envelope.kind !== "text") {
      // Mídia/anexo é fatia posterior: recusar nomeando o motivo é melhor que
      // mandar o texto de uma legenda e perder o anexo em silêncio.
      throw new Error(
        `email_media_not_supported: este canal ainda não envia ${envelope.kind} (fatia T1 da #1121).`,
      );
    }
    const corpo = envelope.body?.trim();
    if (!corpo) {
      throw new Error("email_empty_body: mensagem de texto sem corpo.");
    }
    const destinatario = normalizarEmail(envelope.to);
    if (!destinatario) {
      throw new Error(
        "email_invalid_recipient: o contato não tem e-mail válido para este canal.",
      );
    }

    const admin = createAdminClient();
    const driver = await driverDaSessaoDeEmail(
      admin,
      envelope.organizationId,
      envelope.sessionRef,
    );
    return driver.enviar({ admin, envelope, destinatario, corpo });
  },

  async checkHealth(input: ChannelTenantScope & { sessionRef: string }): Promise<ChannelHealth> {
    const admin = createAdminClient();
    const driver = await driverDaSessaoDeEmail(
      admin,
      input.organizationId,
      input.sessionRef,
    );
    return driver.verificarSaude({
      admin,
      organizationId: input.organizationId,
      sessionRef: input.sessionRef,
    });
  },

  codes: {
    notConfigured: "email_not_configured",
    sendFailed: "email_error",
    unknownError: "email_unknown",
  },
};
