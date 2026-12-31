"use server";
/**
 * Server Action: accept a team invite token.
 *
 * Steps:
 *   1. Verify HMAC token (signature + expiry).
 *   2. Get current authenticated user from cookie session.
 *   3. Email mismatch → return error (UI tells user to sign out / use the right account).
 *   4. INSERT user_organizations (organization_id, user_id, role, accepted_at, invited_by assinado).
 *      Replay preserva vínculo ativo; revogado exige convite posterior à revogação.
 *   5. Audit `member.accepted` and redirect to /app/inbox.
 */
import { permanentAccessError, readSupportContext } from "@/lib/impersonate/support";
import { redirect } from "next/navigation";

import { aplicarConvite } from "@/lib/auth/aplicar-convite";
import { verifyInviteToken } from "@/lib/auth/invite-token";
import { bloqueioProgressivoDeConta, registrarFalhaNaRegua } from "@/lib/auth/rate-limit";
import { createClient } from "@/lib/supabase/server";

export type AcceptInviteResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | "invalid_or_expired"
        | "email_mismatch"
        | "not_authenticated"
        | "internal_error"
        | "limite_do_plano"
        | "empresa_suspensa"
        | "rate_limited"
        | "conta_trancada";
      message?: string;
      expectedEmail?: string;
    };

export async function acceptInviteAction(token: string): Promise<AcceptInviteResult> {
  const payload = verifyInviteToken(token);
  if (!payload) return { ok: false, error: "invalid_or_expired" };

  // MESMA RÉGUA DO LOGIN (issue #4743, item 1). O aceite é a terceira porta que
  // confere credencial de conta (aqui, o token assinado). A página já tem teto
  // por IP; o que faltava era a conta entrar na conta do bloqueio progressivo —
  // senão trocar de IP a cada tentativa devolvia o orçamento inteiro.
  const bloqueio = await bloqueioProgressivoDeConta(payload.email);
  if (bloqueio.bloqueado) {
    return { ok: false, error: bloqueio.trancada ? "conta_trancada" : "rate_limited" };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "not_authenticated" };

  if (permanentAccessError(await readSupportContext(supabase)))
    return {
      ok: false,
      error: "internal_error",
      message: "Saia do acompanhamento antes de aceitar o convite.",
    };
  const userEmail = (user.email ?? "").trim().toLowerCase();
  const inviteEmail = payload.email.trim().toLowerCase();
  if (userEmail !== inviteEmail) {
    // Um token válido apresentado por OUTRA conta é exatamente a varredura que
    // a régua existe para frear: conta como falha da conta convidada.
    await registrarFalhaNaRegua(payload.email);
    return { ok: false, error: "email_mismatch", expectedEmail: payload.email };
  }

  // Org, papel e convidador vêm EXCLUSIVAMENTE do token assinado; usuário do JWT.
  //
  // A linha de `team_invites` (a revogação e o fechamento do convite) é tratada
  // dentro de `aplicarConvite`, e não aqui: `/auth/confirm` chama a MESMA função
  // e precisa das duas coisas. Ver o cabeçalho de `lib/auth/aplicar-convite.ts`.
  const resultado = await aplicarConvite({ userId: user.id, payload });
  if (!resultado.ok) return { ok: false, error: resultado.motivo };

  redirect("/app");
}
