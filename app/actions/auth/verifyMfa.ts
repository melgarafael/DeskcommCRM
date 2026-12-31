"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { safeNext } from "@/lib/auth/safe-next";

import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { createClient } from "@/lib/supabase/server";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { reconhecerDispositivo } from "@/lib/auth/dispositivo-conhecido";
import { confiarNesteDispositivo, DIAS_DE_CONFIANCA } from "@/lib/auth/dispositivo-confiavel";
import {
  AUTH_LIMITS,
  devolverTentativaDeMfa,
  mfaBloqueadoPorFalhas,
  reservarTentativaDeMfa,
} from "@/lib/auth/rate-limit";

export type VerifyMfaResult =
  | { ok: false; error: "mfa_invalid" }
  | { ok: false; error: "mfa_locked"; retry_in_seconds: number };

const TRAVADO = {
  ok: false,
  error: "mfa_locked",
  retry_in_seconds: AUTH_LIMITS.mfa.windowSec,
} as const;

/**
 * Verifies a TOTP code against the user's verified factor and (on success)
 * elevates the session to AAL2. The attempt is reserved in the server-side
 * counter (`lib/auth/rate-limit.ts`) before the code is checked, and given back
 * when it is right.
 */
export async function verifyMfa(code: string, next?: string, confiar = false): Promise<VerifyMfaResult> {
  const supabase = await createClient();
  const hdrs = await headers();
  const requestId = hdrs.get("x-request-id");
  const ip = ipDoCliente(hdrs);
  const userAgent = hdrs.get("user-agent") ?? null;

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // Sanity-check: must have a verified TOTP factor.
  const { data: factorsData } = await supabase.auth.mfa.listFactors();
  const totp = factorsData?.totp?.find((f) => f.status === "verified");
  if (!totp) redirect("/app");

  if (!/^\d{6}$/.test(code)) {
    return (await mfaBloqueadoPorFalhas(user.id)) ? TRAVADO : { ok: false, error: "mfa_invalid" };
  }

  const falhas = await reservarTentativaDeMfa(user.id);
  if (falhas === null) return TRAVADO;

  // Issue challenge + verify.
  const { data: challenge, error: challengeErr } = await supabase.auth.mfa.challenge({
    factorId: totp.id,
  });
  if (challengeErr || !challenge) {
    // Nenhum código foi conferido: a vaga volta.
    await devolverTentativaDeMfa(user.id);
    return { ok: false, error: "mfa_invalid" };
  }

  const { error: verifyErr } = await supabase.auth.mfa.verify({
    factorId: totp.id,
    challengeId: challenge.id,
    code,
  });

  if (verifyErr) {
    // 429: o serviço de login tem o próprio limite e recusou antes de responder pelo código.
    const locked = verifyErr.status === 429 || (await mfaBloqueadoPorFalhas(user.id));
    await audit({
      action: "auth.mfa_failed",
      actorUserId: user.id,
      metadata: { locked, attempts: falhas },
      requestId,
      ip,
      userAgent,
    });
    return locked ? TRAVADO : { ok: false, error: "mfa_invalid" };
  }

  await devolverTentativaDeMfa(user.id);
  await audit({
    action: "auth.mfa_success",
    actorUserId: user.id,
    metadata: {},
    requestId,
    ip,
    userAgent,
  });

  await reconhecerDispositivo(user.id, { ip, userAgent, requestId });

  // O código já foi provado e a sessão já é aal2: falhar em LEMBRAR o navegador
  // não pode virar falha de login. Sem a linha, o próximo login só pede o código.
  const lembrou =
    confiar &&
    (await confiarNesteDispositivo(user.id, totp.id, userAgent).then(
      () => true,
      (e: unknown) => {
        logger.error("mfa_dispositivo_confiavel_falhou", {
          userId: user.id,
          message: e instanceof Error ? e.message : String(e),
        });
        return false;
      },
    ));
  if (lembrou) {
    await audit({
      action: "auth.mfa_device_trusted",
      actorUserId: user.id,
      resourceType: "user",
      resourceId: user.id,
      metadata: { dias: DIAS_DE_CONFIANCA },
      requestId,
      ip,
      userAgent,
    });
  }

  redirect(safeNext(next, "/app"));
}
