/**
 * Adapter do e-mail de atendimento (issue #1121, fatia T1).
 *
 * O e-mail nasce como canal pelo caminho de SAÍDA: o endereço do destinatário
 * é o e-mail normalizado do contato (`contacts.email_normalized`, ou
 * `contacts.email` quando o normalizado falta — `RecipientInput.email`), e o
 * remetente é a conta Resend da ORGANIZAÇÃO (`organization_resend_accounts`,
 * #3560) — nunca o roteador da instalação, que é de e-mail de sistema.
 *
 * ─── O que esta fatia cobre, e o que não cobre ───────────────────────────────
 *
 * Cobre: provider no seam, texto livre na saída, `From:` na caixa conectada da
 * sessão (`channel_sessions.email_address`), `Reply-To:` na mesma caixa e os
 * cabeçalhos de fio (`In-Reply-To`/`References`) para a resposta do cliente
 * cair na conversa certa.
 *
 * NÃO cobre (fatias seguintes da #1121): transporte de ENTRADA (webhook de
 * recebimento), tela de conexão, contato unificado, rascunho do agente e
 * Microsoft 365. Por isso `acceptsInboundWebhook` continua falso para `email`:
 * inventar um caminho de entrada que ainda não existe prometeria o que não há.
 *
 * ─── Por que o endereço fica FORA de `PROVIDERS_DE_TELEFONE` ────────────────
 *
 * O contato de e-mail é endereçado por `contacts.email`/`email_normalized`, não
 * por telefone. Quem tem um número na mão não alcança ninguém por e-mail, e a
 * prospecção por número não pode tratar um provider sem telefone como alcançável.
 */
import {
  carregarContaResend,
  enviarPelaContaDaOrganizacao,
  verificarDominioNaResend,
} from "@/lib/email/resend-da-organizacao";
import { createAdminClient } from "@/lib/supabase/admin";

import type {
  ChannelAdapter,
  ChannelHealth,
  ChannelTenantScope,
  OutboundEnvelope,
  RecipientInput,
} from "../types";

/** Assunto mínimo exigido pelo provedor quando a conversa não tem um. */
export const ASSUNTO_SEM_ASSUNTO = "(sem assunto)";

/**
 * Normaliza e valida um endereço de e-mail.
 *
 * Devolve `null` quando não há endereço utilizável: vazio, com caractere de
 * cabeçalho (o mesmo cuidado de `fromAddress`, em `lib/email/resend.ts`) ou sem
 * a forma `local@dominio.tld`. Quem chama trata `null` como "não há
 * destinatário/remetente", nunca como endereço a consertar.
 */
export function normalizarEmail(valor: string | null | undefined): string | null {
  const endereco = (valor ?? "").trim().toLowerCase();
  if (endereco.length === 0) return null;
  if (/[<>"\r\n,;\s]/.test(endereco)) return null;
  if (!/^[^@]+@[^@]+\.[^@]+$/.test(endereco)) return null;
  return endereco;
}

/**
 * Um id de mensagem de e-mail no formato de cabeçalho RFC 5322 (`<...>`).
 *
 * O id que o provedor entrega pode vir sem os sinais de ângulo; envolvê-lo é o
 * que faz o cliente de e-mail do outro lado reconhecer o fio. Caractere de
 * cabeçalho ou espaço recusa o id em vez de montar um cabeçalho inválido.
 */
function messageIdDeCabecalho(id: string | null | undefined): string | null {
  const bruto = (id ?? "").trim();
  if (bruto.length === 0) return null;
  if (/[\s<>",;]/.test(bruto)) return null;
  return `<${bruto}>`;
}

/**
 * `In-Reply-To`/`References` do fio, quando a conversa tem ids do provedor.
 *
 * `replyToExternalId` é a mensagem que ESTA responde; `providerConversationId`
 * é o id do fio. Sem nenhum dos dois a mensagem sai solta (é o primeiro
 * contato), e um id inválido é ignorado em vez de recusar o envio — o fio é o
 * enfeite que mantém a resposta na conversa certa, nunca condição de envio.
 */
export function cabecalhosDoFio(
  envelope: Pick<OutboundEnvelope, "replyToExternalId" | "providerConversationId">,
): Record<string, string> {
  const resposta = messageIdDeCabecalho(envelope.replyToExternalId);
  const conversa = messageIdDeCabecalho(envelope.providerConversationId);
  const cabecalhos: Record<string, string> = {};
  const respondida = resposta ?? conversa;
  if (respondida) cabecalhos["In-Reply-To"] = respondida;
  const referencias = Array.from(new Set([conversa, resposta].filter((id): id is string => !!id)));
  if (referencias.length > 0) cabecalhos.References = referencias.join(" ");
  return cabecalhos;
}

/** Sanitiza o assunto: uma linha só, e o literal do contrato quando vazio. */
export function assuntoDoEmail(subject: string | null | undefined): string {
  const assunto = (subject ?? "").replace(/[\r\n]+/g, " ").trim();
  return assunto.length > 0 ? assunto : ASSUNTO_SEM_ASSUNTO;
}

/** O texto puro em HTML, com o conteúdo do cliente escapado. */
export function textoEmHtml(texto: string): string {
  const escapado = texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  return `<div style="white-space:pre-wrap">${escapado}</div>`;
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
    let conta: Awaited<ReturnType<typeof carregarContaResend>>;
    try {
      conta = await carregarContaResend(admin, envelope.organizationId);
    } catch {
      throw new Error(
        "email_not_configured: a conta Resend da organização não pôde ser lida. Confira em Conexões › E-mail.",
      );
    }
    if (!conta) {
      throw new Error(
        "email_not_configured: nenhuma conta Resend conectada para a organização. Conecte em Conexões › E-mail.",
      );
    }

    // `email_address` da sessão é a caixa conectada: o `From:` e o `Reply-To:`
    // desta fatia. Sem ele (sessão antiga ou ref inválida), a conta da
    // organização responde pelo próprio `fromEmail`.
    const caixa = normalizarEmail(envelope.sessionRef);
    const remetente = caixa ?? conta.fromEmail;

    await envelope.beforeSend?.();

    const envio = await enviarPelaContaDaOrganizacao(conta, {
      to: destinatario,
      subject: assuntoDoEmail(envelope.subject),
      html: textoEmHtml(corpo),
      text: corpo,
      replyTo: remetente,
      fromEmail: remetente,
      headers: cabecalhosDoFio(envelope),
    });
    if (!envio.ok) {
      if (envio.error === "not_configured") {
        throw new Error(
          "email_not_configured: a conta Resend da organização não tem remetente utilizável.",
        );
      }
      throw new Error(`email_error: ${envio.details ?? envio.error ?? "falha ao enviar e-mail"}`);
    }
    if (!envio.id) {
      throw new Error("email_send_without_id: o provedor aceitou o envio sem devolver id.");
    }
    return { externalId: envio.id };
  },

  /**
   * A conexão está de pé AGORA? A pergunta certa é se o DOMÍNIO da caixa está
   * verificado na conta Resend da organização — o mesmo critério da conexão
   * (#3560): domínio caindo depois de conectado é a falha calada que este tipo
   * de sonda existe para pegar.
   *
   *   domínio ok        → WORKING
   *   domínio recusado  → FAILED (a falha calada)
   *   rede/timeout      → `reachable: false`, sem status: não deu para perguntar
   */
  async checkHealth(input: ChannelTenantScope & { sessionRef: string }): Promise<ChannelHealth> {
    const admin = createAdminClient();
    let conta: Awaited<ReturnType<typeof carregarContaResend>>;
    try {
      conta = await carregarContaResend(admin, input.organizationId);
    } catch {
      return { reachable: false, status: null, detail: "conta_ilegivel" };
    }
    if (!conta) return { reachable: false, status: null, detail: "sem_conta_resend" };

    const endereco = normalizarEmail(input.sessionRef) ?? conta.fromEmail;
    const verificacao = await verificarDominioNaResend(conta.apiKey, endereco);
    if (verificacao.ok) return { reachable: true, status: "WORKING", detail: null };
    if (verificacao.motivo === "consulta_indisponivel") {
      return { reachable: false, status: null, detail: verificacao.motivo };
    }
    return { reachable: true, status: "FAILED", detail: verificacao.motivo };
  },

  codes: {
    notConfigured: "email_not_configured",
    sendFailed: "email_error",
    unknownError: "email_unknown",
  },
};
