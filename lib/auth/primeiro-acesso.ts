/**
 * O LINK DO PRIMEIRO ACESSO — para a conta que nasceu sem a pessoa escolher uma
 * senha (o teste pedido pelo site do revendedor).
 *
 * O link de recuperação do provedor de auth vence em uma hora e vale um só: quem
 * abria o e-mail à noite encontrava "link inválido" sem nunca ter entrado, e um
 * segundo e-mail matava o primeiro. Este é assinado por nós, serve em todos os
 * lugares ao mesmo tempo (a página do site, o e-mail, o que o dono reenvia)
 * e morre sozinho quando a senha é criada: a marca `senha_pendente`, em
 * `app_metadata`, só o servidor escreve.
 *
 * O token não abre sessão. Quem o apresenta em `/auth/confirm` — pelo botão, nunca
 * no GET — faz o servidor pedir ali o link de uso único do provedor.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient, User } from "@supabase/supabase-js";

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

/** O `type` deste link em `/auth/confirm`, ao lado dos do provedor (`recovery`, `signup`…). */
export const TIPO_DO_PRIMEIRO_ACESSO = "primeiro_acesso";
const VALIDADE_MS = 30 * 24 * 60 * 60 * 1_000;
const FORMATO = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(\d{10})\.([0-9a-f]{64})$/;

const assinar = (corpo: string) => createHmac("sha256", env.INTERNAL_SECRET).update("primeiro-acesso-v1\0").update(corpo).digest("hex");

export function senhaPendente(user: Pick<User, "app_metadata"> | null | undefined): boolean {
  return user?.app_metadata?.senha_pendente === true;
}

export function linkDoPrimeiroAcesso(userId: string, agora = Date.now()): string {
  const corpo = `${userId}.${Math.floor((agora + VALIDADE_MS) / 1_000)}`;
  const base = env.NEXT_PUBLIC_APP_URL.trim().replace(/\/+$/, "");
  return `${base}/auth/confirm?type=${TIPO_DO_PRIMEIRO_ACESSO}&token_hash=${corpo}.${assinar(corpo)}`;
}

/** De quem é o token; `null` quando a assinatura não confere ou ele venceu. */
export function donoDoPrimeiroAcesso(token: string | null, agora = Date.now()): string | null {
  const partes = FORMATO.exec(token ?? "");
  if (!partes) return null;
  const [, userId, vence, recebida] = partes as unknown as [string, string, string, string];
  const confere = timingSafeEqual(Buffer.from(recebida, "hex"), Buffer.from(assinar(`${userId}.${vence}`), "hex"));
  return confere && Number(vence) * 1_000 > agora ? userId : null;
}

/** Troca o nosso token pelo de uso único do provedor. */
export async function abrirPrimeiroAcesso(
  admin: SupabaseClient,
  token: string | null,
): Promise<{ tipo: "abrir"; tokenHash: string } | { tipo: "ja_tem_senha" } | { tipo: "invalido" }> {
  const userId = donoDoPrimeiroAcesso(token);
  if (userId === null) return { tipo: "invalido" };
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data.user?.email) return { tipo: "invalido" };
  if (!senhaPendente(data.user)) return { tipo: "ja_tem_senha" };
  const link = await admin.auth.admin.generateLink({ type: "recovery", email: data.user.email });
  const tokenHash = link.data?.properties?.hashed_token;
  if (link.error || !tokenHash) {
    logger.error("acesso.primeiro_acesso.link_nao_gerado", { user_id: userId, codigo: link.error?.code ?? null });
    return { tipo: "invalido" };
  }
  return { tipo: "abrir", tokenHash };
}
