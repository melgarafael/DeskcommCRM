/**
 * O relatório do faturamento.
 *
 * ⚠️ A ROTA NÃO SOMA NADA. Quem agrega é `fn_relatorio_financeiro`, no banco, e a
 * razão está escrita no cabeçalho da migration 0244: o PostgREST corta em 1000
 * linhas sem avisar, e somar aqui devolveria um número menor que o verdadeiro,
 * com cara de certo. Nesta mesma base a primeira medição do saldo deu
 * R$ 141.436,00 em vez de R$ 641.103,60.
 *
 * Se um dia alguém quiser "só mais um total", ele entra na função — não num
 * `reduce` deste arquivo.
 *
 * Sessão OU token `dsk_…` (`mcp:read`, viewer+; Spec 33, R3): a organização vem
 * da sessão ou da linha do token.
 *
 * A função é INVOKER, então a RLS continua decidindo o que cada pessoa vê; esta
 * rota resolve a organização do lado confiável (a sessão) e nunca do corpo.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { semLinhasPessoais } from "@/lib/inbox/contato-e-pessoal";
import { periodoPadrao, periodoPassaDoTeto } from "@/lib/relatorios/janela";
import { fusoUtilizavel } from "@/lib/tempo/fusos";

export const dynamic = "force-dynamic";

const periodoSchema = z.object({
  de: z.iso.date({ message: "Data inicial inválida." }).optional(),
  ate: z.iso.date({ message: "Data final inválida." }).optional(),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "reports",
    role: "viewer",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  // Está em PUBLIC_PATHS: o teto do token é a única contagem das chamadas dele.
  const teto = await tetoDeEscritaDoToken(authz, "reports", requestId);
  if (teto) return teto;

  const url = new URL(req.url);
  const lido = periodoSchema.safeParse({
    de: url.searchParams.get("de") ?? undefined,
    ate: url.searchParams.get("ate") ?? undefined,
  });
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "período inválido", 422, {
      requestId,
    });
  }
  const supabase = authz.supabase;
  let { de, ate } = lido.data;
  if (!de || !ate) {
    // Match the local calendar and fallback used by fn_relatorio_financeiro.
    const { data: org, error } = await supabase
      .from("organizations")
      .select("timezone")
      .eq("id", authz.organizationId)
      .maybeSingle();
    if (error) return fail("internal_error", error.message, 500, { requestId });
    const defaults = periodoPadrao(new Date(), fusoUtilizavel(org?.timezone));
    de ??= defaults.de;
    ate ??= defaults.ate;
  }
  if (de > ate) {
    // Invertido devolveria zero em tudo, e zero lê como "não faturamos nada" —
    // a resposta errada mais convincente que este relatório pode dar.
    return fail("validation_failed", "A data inicial é depois da final.", 422, { requestId });
  }

  // O teto e a conta são compartilhados com `/reports/comercial` (`lib/relatorios/janela.ts`).
  if (periodoPassaDoTeto(de, ate)) {
    return fail("validation_failed", "O período não pode passar de 400 dias.", 422, { requestId });
  }

  const { data, error } = await supabase.rpc("fn_relatorio_financeiro", {
    p_org: authz.organizationId,
    p_de: de,
    p_ate: ate,
  });

  if (error) return fail("internal_error", error.message, 500, { requestId });

  return ok(authz.via === "token" ? await semClientesPessoais(authz.organizationId, data) : data, { requestId });
}

interface BlocoDoRelatorio {
  por_cliente?: Array<{ contact_id: string }>;
}

/**
 * O relatório que o token lê: contato pessoal não aparece em `por_cliente`, no topo nem em cada moeda.
 * Os totais são os da empresa.
 */
async function semClientesPessoais(organizationId: string, dados: unknown): Promise<unknown> {
  const relatorio = dados as (BlocoDoRelatorio & { por_moeda?: Record<string, BlocoDoRelatorio> }) | null;
  if (!relatorio) return relatorio;
  const recortar = async <T extends BlocoDoRelatorio>(bloco: T): Promise<T> => ({
    ...bloco,
    por_cliente: await semLinhasPessoais(organizationId, bloco.por_cliente ?? [], { contact_id: "contacts" }),
  });
  const porMoeda: Record<string, BlocoDoRelatorio> = {};
  for (const [moeda, bloco] of Object.entries(relatorio.por_moeda ?? {})) porMoeda[moeda] = await recortar(bloco);
  return { ...(await recortar(relatorio)), por_moeda: porMoeda };
}
