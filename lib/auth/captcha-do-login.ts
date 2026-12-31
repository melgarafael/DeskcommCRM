import { z } from "zod";

import {
  ACAO_DO_LOGIN,
  CAPTCHA_POR_PROVEDOR,
  PROVEDORES_DE_CAPTCHA,
  type DesafioDoLogin,
} from "@/lib/auth/captcha-provedores";
import { valorDaInstalacao } from "@/lib/instalacao/config";
import { logger } from "@/lib/logger";

export const CHAVE_DO_CAPTCHA = "LOGIN_CAPTCHA";
const TEMPO_LIMITE_MS = 5000;

const chave = z.string().trim().regex(/^[A-Za-z0-9_-]{10,200}$/);
export const captchaDoLoginSchema = z.object({
  provedor: z.enum(PROVEDORES_DE_CAPTCHA),
  chavePublica: chave,
  segredo: chave,
});
export type CaptchaDoLogin = z.infer<typeof captchaDoLoginSchema>;

export function escreverCaptcha(c: CaptchaDoLogin): string {
  return [c.provedor, c.chavePublica, c.segredo].join(":");
}

export async function lerCaptchaDoLogin(): Promise<CaptchaDoLogin | null> {
  const { valor, fonte } = await valorDaInstalacao("LOGIN_CAPTCHA");
  if (fonte !== "banco" || !valor) return null;
  const [provedor, chavePublica, segredo] = valor.split(":");
  const lido = captchaDoLoginSchema.safeParse({ provedor, chavePublica, segredo });
  return lido.success ? lido.data : null;
}

export function desafioDe(c: CaptchaDoLogin): DesafioDoLogin {
  return { provedor: c.provedor, chavePublica: c.chavePublica };
}

export async function conferirCaptcha(
  c: CaptchaDoLogin,
  token: unknown,
  fazerRequisicao: typeof fetch = fetch,
): Promise<boolean> {
  if (typeof token !== "string" || token.length === 0 || token.length > 8192) return false;
  const corpo = new URLSearchParams({ secret: c.segredo, response: token });
  if (c.provedor === "hcaptcha") corpo.set("sitekey", c.chavePublica);
  try {
    const resp = await fazerRequisicao(CAPTCHA_POR_PROVEDOR[c.provedor].conferencia, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: corpo,
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    if (!resp.ok) {
      logger.warn("login: a verificação humana respondeu erro; a tentativa foi recusada", {
        provedor: c.provedor,
        status: resp.status,
      });
      return false;
    }
    const dados = (await resp.json()) as { success?: unknown; action?: unknown } | null;
    if (dados?.success !== true) return false;
    return !dados.action || dados.action === ACAO_DO_LOGIN;
  } catch (erro) {
    logger.warn("login: a verificação humana não respondeu; a tentativa foi recusada", {
      provedor: c.provedor,
      erro: erro instanceof Error ? erro.name : "desconhecido",
    });
    return false;
  }
}
