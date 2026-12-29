/**
 * POST /api/v1/admin/tenants/[id]/members/[userId]/access-link — quem administra a
 * instalação manda de novo o acesso a quem não consegue entrar.
 *
 * `via: "email"` manda à caixa da própria pessoa: o link de criar a senha, se ela
 * nunca criou uma, ou a redefinição de sempre. `via: "link"` devolve o link para
 * mandar por outro canal, e SÓ enquanto a senha não existe (`senha_pendente`): numa
 * conta que já tem dono de verdade, copiar o link seria entrar no lugar dele.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { enviarLinkDeCriarSenha } from "@/lib/auth/link-de-criar-senha";
import { linkDoPrimeiroAcesso, senhaPendente } from "@/lib/auth/primeiro-acesso";
import { falhaDaEscritaDePlatformAdmin, requirePlatformAdminEscrita } from "@/lib/auth/requirePlatformAdmin";
import { env } from "@/lib/env";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

const bodySchema = z.object({ via: z.enum(["email", "link"]) });
const EMAILS_POR_PESSOA_POR_HORA = 5;

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string; userId: string }> }) {
  const requestId = randomUUID();
  const { id, userId } = await params;
  if (!z.string().uuid().safeParse(id).success || !z.string().uuid().safeParse(userId).success) {
    return fail("not_found", "Membro não encontrado", 404, { requestId });
  }

  const supportDenied = await requireSupportWrite(id);
  if (supportDenied) return supportDenied;

  let atorId: string;
  try {
    atorId = (await requirePlatformAdminEscrita()).user.id;
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const corpo = bodySchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", "Escolha entre e-mail e link.", 400, { requestId });
  const { via } = corpo.data;

  const admin = createAdminClient();
  const [vinculo, plataforma, pessoa, org, assinatura] = await Promise.all([
    admin.from("user_organizations").select("user_id").eq("organization_id", id).eq("user_id", userId).is("revoked_at", null).maybeSingle(),
    admin.from("platform_admins").select("user_id").eq("user_id", userId).is("revoked_at", null).maybeSingle(),
    admin.auth.admin.getUserById(userId),
    admin.from("organizations").select("locale, timezone").eq("id", id).maybeSingle(),
    admin.from("cobranca_assinaturas").select("estado, trial_ate").eq("organization_id", id).maybeSingle(),
  ]);
  // Falha FECHADA: sem saber quem é o alvo, nenhum acesso sai daqui.
  if (vinculo.error ?? plataforma.error) {
    logger.error("[admin.members.access-link] leitura das guardas falhou", { requestId, organization_id: id });
    return fail("internal_error", "Não foi possível enviar o acesso agora.", 500, { requestId });
  }
  const email = pessoa.data?.user?.email;
  if (!vinculo.data || !email) return fail("not_found", "Membro sem acesso ativo neste tenant.", 404, { requestId });
  if (plataforma.data) {
    return fail("forbidden", "O acesso de um administrador da plataforma só é recuperado por ele mesmo.", 403, { requestId });
  }

  const pendente = senhaPendente(pessoa.data.user);
  if (via === "link" && !pendente) {
    return fail("state_conflict", "Esta pessoa já criou a senha: mande a redefinição para o e-mail dela.", 409, { requestId });
  }
  if (via === "email") {
    const vez = await checkRateLimit(`admin:acesso:${userId}`, EMAILS_POR_PESSOA_POR_HORA, 3600);
    if (!vez.allowed) return fail("rate_limited", "Já saíram vários e-mails para esta pessoa. Tente de novo em uma hora.", 429, { requestId });
    const ate = assinatura.data?.estado === "trial" ? (assinatura.data.trial_ate as string | null) : null;
    const saiu = pendente
      ? await enviarLinkDeCriarSenha(admin, {
          organizationId: id,
          email,
          idioma: normalizarIdioma(org.data?.locale),
          teste: { ate: ate ? new Date(ate) : null, fuso: org.data?.timezone ?? null },
        })
      : !(await admin.auth.resetPasswordForEmail(email, { redirectTo: `${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}/auth/confirm?type=recovery` })).error;
    if (!saiu) return fail("internal_error", "O e-mail não saiu. Confira o envio de e-mail da instalação.", 502, { requestId });
  }

  // O link é uma credencial: a auditoria guarda que ele saiu e por onde, nunca o link.
  void audit({
    action: "member.access_link_sent",
    actorUserId: atorId,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    organizationId: id,
    resourceType: "user",
    resourceId: userId,
    requestId,
    metadata: { via, senha_pendente: pendente },
  });

  return ok({ via, access_link: via === "link" ? linkDoPrimeiroAcesso(userId) : null }, { requestId });
}
