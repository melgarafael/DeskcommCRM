"use server";

import { revalidatePath } from "next/cache";

import { audit } from "@/lib/audit";
import {
  CHAVE_DO_CAPTCHA,
  captchaDoLoginSchema,
  conferirCaptcha,
  desafioDe,
  escreverCaptcha,
} from "@/lib/auth/captcha-do-login";
import type { DesafioDoLogin } from "@/lib/auth/captcha-provedores";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { gravarPelaTela, voltarAoAmbiente } from "@/lib/instalacao/config";

export type ResultadoDoCaptcha =
  | { ok: true; ligado: DesafioDoLogin | null }
  | { ok: false; error: string };

export async function ligarCaptchaDoLogin(
  input: unknown,
  token: unknown,
): Promise<ResultadoDoCaptcha> {
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) return { ok: false, error: escrita.error };

  const lido = captchaDoLoginSchema.safeParse(input);
  if (!lido.success) return { ok: false, error: "invalid_input" };
  if (!(await conferirCaptcha(lido.data, token))) return { ok: false, error: "captcha_recusado" };

  const gravou = await gravarPelaTela(CHAVE_DO_CAPTCHA, escreverCaptcha(lido.data), {
    ehSegredo: true,
    ator: escrita.ctx.user.id,
  });
  if (!gravou.ok) return { ok: false, error: gravou.motivo };

  await audit({
    action: "platform.config_changed",
    actorUserId: escrita.ctx.user.id,
    actingAsPlatformAdmin: true,
    resourceType: "platform_config",
    resourceId: null,
    metadata: { chave: CHAVE_DO_CAPTCHA, provedor: lido.data.provedor, last4: lido.data.segredo.slice(-4) },
  });
  revalidatePath("/admin/sistema");
  return { ok: true, ligado: desafioDe(lido.data) };
}

export async function desligarCaptchaDoLogin(): Promise<ResultadoDoCaptcha> {
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) return { ok: false, error: escrita.error };

  const apagou = await voltarAoAmbiente(CHAVE_DO_CAPTCHA);
  if (!apagou.ok) return { ok: false, error: apagou.motivo };

  await audit({
    action: "platform.config_reset",
    actorUserId: escrita.ctx.user.id,
    actingAsPlatformAdmin: true,
    resourceType: "platform_config",
    resourceId: null,
    metadata: { chave: CHAVE_DO_CAPTCHA },
  });
  revalidatePath("/admin/sistema");
  return { ok: true, ligado: null };
}
