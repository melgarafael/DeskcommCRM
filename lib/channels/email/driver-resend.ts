/**
 * Driver Resend do canal de e-mail (issue #1121, fatia T1).
 *
 * É o 1º driver do provider `email`: o remetente é a conta Resend da
 * ORGANIZAÇÃO (`organization_resend_accounts`, #3560) — nunca o roteador da
 * instalação, que é de e-mail de sistema. O adapter escolhe o driver pelo dado
 * da conexão (`channel_sessions.metadata.driver`); este módulo só implementa o
 * transporte da Resend.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  carregarContaResend,
  enviarPelaContaDaOrganizacao,
  verificarDominioNaResend,
} from "@/lib/email/resend-da-organizacao";

import type { ChannelHealth, OutboundEnvelope } from "../types";
import { assuntoDoEmail, cabecalhosDoFio, normalizarEmail, textoEmHtml } from "./formato";

/** Entrada já validada pelo adapter para um envio de texto. */
export interface EnvioPeloDriverDeEmail {
  admin: SupabaseClient;
  envelope: OutboundEnvelope;
  /** Destinatário normalizado pelo adapter. */
  destinatario: string;
  /** Corpo não vazio, como o adapter recebeu do envelope. */
  corpo: string;
}

/** Entrada da sonda de saúde do driver. */
export interface SondaDoDriverDeEmail {
  admin: SupabaseClient;
  organizationId: string;
  sessionRef: string;
}

export const driverResend = {
  nome: "resend" as const,

  async enviar({
    admin,
    envelope,
    destinatario,
    corpo,
  }: EnvioPeloDriverDeEmail): Promise<{ externalId: string | null }> {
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
  async verificarSaude({
    admin,
    organizationId,
    sessionRef,
  }: SondaDoDriverDeEmail): Promise<ChannelHealth> {
    let conta: Awaited<ReturnType<typeof carregarContaResend>>;
    try {
      conta = await carregarContaResend(admin, organizationId);
    } catch {
      return { reachable: false, status: null, detail: "conta_ilegivel" };
    }
    if (!conta) return { reachable: false, status: null, detail: "sem_conta_resend" };

    const endereco = normalizarEmail(sessionRef) ?? conta.fromEmail;
    const verificacao = await verificarDominioNaResend(conta.apiKey, endereco);
    if (verificacao.ok) return { reachable: true, status: "WORKING", detail: null };
    if (verificacao.motivo === "consulta_indisponivel") {
      return { reachable: false, status: null, detail: verificacao.motivo };
    }
    return { reachable: true, status: "FAILED", detail: verificacao.motivo };
  },
};
