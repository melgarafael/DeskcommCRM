"use server";

import { z } from "zod";
import { sessaoDeLogin } from "@/lib/ai/credenciais/sessao-de-login";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { conexaoDoFunil } from "@/lib/assistente-gerencial/conexao-do-funil";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadOnboardingState, requireOnboardingCtx } from "./_shared";

const entrada = z.strictObject({
  org: z.uuid(),
  usuario: z.uuid(),
  acao: z.enum(["login", "conferir", "revisar"]),
});

export async function prepararConexaoDoFunil(input: z.infer<typeof entrada>) {
  const pedido = entrada.safeParse(input);
  if (!pedido.success) return null;
  const ctx = await requireOnboardingCtx().catch(() => null);
  if (
    !ctx ||
    ctx.role !== "admin" ||
    ctx.orgId !== pedido.data.org ||
    ctx.userId !== pedido.data.usuario ||
    !(await assistenteHabilitado(ctx.orgId)) ||
    (await loadOnboardingState(ctx.orgId)).onboardedAt
  )
    return null;

  if (pedido.data.acao === "login") {
    if (!(await moduloLigado(createAdminClient(), "login_codex"))) return null;
    const { sessaoPkce } = await sessaoDeLogin(ctx.orgId, ctx.userId);
    return sessaoPkce
      ? { estado: "login" as const, url: sessaoPkce.url, codeVerifier: sessaoPkce.codeVerifier }
      : null;
  }
  return conexaoDoFunil(ctx.orgId, pedido.data.acao === "revisar");
}
