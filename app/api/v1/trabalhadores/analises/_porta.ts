import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { ler, RecusaDaAnalise } from "@/lib/trabalhadores/analise/banco";

import { recusaDaContaAlheia } from "../_porta";

export interface PortaAberta {
  ok: true;
  requestId: string;
  orgId: string;
  userId: string;
  t: (texto: string) => string;
  admin: SupabaseClient;
}

/** Sessão de gerente ou administrador, com o módulo ligado na empresa. Desligado responde como rota que não existe. */
export async function abrirPorta(): Promise<PortaAberta | { ok: false; response: Response }> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "trabalhadores" });
  if (!authz.ok) return { ok: false, response: authz.response };
  const porta: PortaAberta = {
    ok: true, requestId, orgId: authz.org.orgId, userId: authz.user.id,
    t: (texto) => traduzir(texto, authz.user.idioma),
    admin: createAdminClient(),
  };
  try {
    const ligada = await ler<boolean>("empresa ligada", porta.admin.rpc("fn_trabalhadores_empresa_ligada", { p_org: porta.orgId }));
    return ligada ? porta : { ok: false, response: naoEncontrado(porta) };
  } catch (erro) {
    return { ok: false, response: await respostaDoErro(porta, erro) };
  }
}

export const naoEncontrado = (p: PortaAberta) => fail("not_found", p.t("Não encontrado nesta empresa."), 404, { requestId: p.requestId });
export const campoInvalido = (p: PortaAberta) =>
  fail("validation_error", p.t("Confira os campos e tente de novo."), 422, { requestId: p.requestId });

export async function idDoCaminho(params: Promise<{ id: string }>): Promise<string | null> {
  const { id } = await params;
  return z.uuid().safeParse(id).success ? id : null;
}

export async function respostaDoErro(p: PortaAberta, erro: unknown): Promise<Response> {
  if (erro instanceof RecusaDaAnalise) {
    if (erro.codigo === "conta_de_outra_pessoa") return recusaDaContaAlheia({ ...p, autor: p.userId });
    return fail(`trabalhadores_${erro.codigo}`, p.t(erro.mensagem), 422, { requestId: p.requestId });
  }
  logger.error("[trabalhadores] a rota falhou", {
    request_id: p.requestId, organization_id: p.orgId, error: (erro instanceof Error ? erro.message : String(erro)).slice(0, 500),
  });
  return fail("internal_error", p.t("Não foi possível concluir agora. Tente de novo em instantes."), 500, { requestId: p.requestId });
}
