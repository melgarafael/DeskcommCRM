/**
 * O e-mail que sai EM NOME DE UMA ORGANIZAÇÃO para um cliente dela, fora das regras de automação.
 *
 * Mesma ordem da ação `send_email`: a conta Resend da organização, quando ela conectou uma; sem
 * conta, o remetente da instalação (`lib/email/roteador.ts`), com o nome e o "responder para" da
 * organização. Conta conectada e ilegível NÃO cai no remetente da instalação: trocaria a
 * identidade de quem envia sem ninguém decidir.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  remetenteDaOrganizacaoDeSettings,
  SEM_REMETENTE_DA_ORGANIZACAO,
} from "@/lib/email/remetente-da-organizacao";
import {
  carregarContaResend,
  enviarPelaContaDaOrganizacao,
  estadoDaContaResend,
} from "@/lib/email/resend-da-organizacao";
import { emailConfigurado, sendEmail, type EmailSendResult } from "@/lib/email/roteador";
import { logger } from "@/lib/logger";

/** O endereço aparado, ou `null` quando não é um endereço. */
export function enderecoDeEmail(valor: unknown): string | null {
  const lido = z.string().trim().max(254).email().safeParse(valor);
  return lido.success ? lido.data : null;
}

/** Esta organização tem por onde mandar e-mail? Nunca lança: sem leitura, a resposta é não. */
export async function organizacaoEnviaEmail(admin: SupabaseClient, organizationId: string): Promise<boolean> {
  try {
    return (await estadoDaContaResend(admin, organizationId)) !== null || (await emailConfigurado());
  } catch (erro) {
    logger.warn("e-mail da organização: configuração ilegível", {
      organization_id: organizationId,
      erro: erro instanceof Error ? erro.message : "desconhecido",
    });
    return false;
  }
}

export async function enviarEmailDaOrganizacao(
  admin: SupabaseClient,
  organizationId: string,
  pedido: { to: string; subject: string; html: string; text: string; origem: string },
): Promise<EmailSendResult> {
  const { origem, ...mensagem } = pedido;
  let conta;
  try {
    conta = await carregarContaResend(admin, organizationId);
  } catch {
    return { ok: false, error: "not_configured", via: "resend" };
  }
  const { data, error } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", organizationId)
    .maybeSingle();
  const remetente = error
    ? SEM_REMETENTE_DA_ORGANIZACAO
    : remetenteDaOrganizacaoDeSettings((data as { settings?: unknown } | null)?.settings ?? null);
  const args = {
    ...mensagem,
    ...(remetente.fromName ? { fromName: remetente.fromName } : {}),
    ...(remetente.replyTo ? { replyTo: remetente.replyTo } : {}),
    tags: [{ name: "origem", value: origem }],
  };
  return conta ? { ...(await enviarPelaContaDaOrganizacao(conta, args)), via: "resend" } : sendEmail(args);
}
