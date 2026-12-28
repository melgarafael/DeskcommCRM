/**
 * PARCELAS de um contrato de honorários — o calendário de pagamento.
 *
 * Pagar uma parcela NÃO acontece aqui: é `/api/v1/honorarios/parcelas/[id]/pagar`, que cria o
 * `financial_entries` do caixa núcleo (DIRC "integrar" — não há tabela de "pagamento" própria).
 *
 * Leitura por SESSÃO OU TOKEN (`mcp:read`, Spec 33 R2, doc 376): com token o client é a
 * service role, e o GET filtra `organization_id` da linha do token. O POST segue só de
 * sessão e recusa o Bearer com 401 no `requireRole`.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { pessoaisEntre } from "@/lib/inbox/contato-e-pessoal";
import { moduloDaEmpresaLigado } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MODULO_NAO_INSTALADO =
  "O módulo de honorários não está instalado nesta instalação. Peça ao administrador para " +
  "instalar em Configurações da instalação › Módulos.";

function moduloNaoInstalado(error: { code?: string } | null): boolean {
  return error?.code === "42P01";
}

const criarSchema = z.object({
  numero: z.number().int().min(1),
  vencimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida."),
  valor_cents: z.number().int().min(1),
});

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  // Leitura do calendário: sessão OU token `mcp:read`. O papel mínimo é o da sessão.
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "honorarios_parcelas",
    role: "viewer",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  // #5178 — o módulo de TABELA pergunta pela EMPRESA: instalação ligada E a
  // empresa não desligou (`settings.honorarios.ativa`). Desligado = 404, a mesma
  // resposta do módulo não instalado.
  if (!(await moduloDaEmpresaLigado(createAdminClient(), authz.organizationId, "honorarios"))) {
    return fail("not_found", "Not found.", 404, { requestId });
  }
  const teto = await tetoDeEscritaDoToken(authz, "honorarios_parcelas_listar", requestId);
  if (teto) return teto;
  const { id: contratoId } = await ctx.params;

  const supabase = authz.supabase;
  const org = authz.organizationId;

  // O contrato tem de ser da EMPRESA ATIVA antes de qualquer parcela sair. A RLS
  // libera toda empresa de que a pessoa é membro, então o filtro é explícito; o
  // contrato de outra empresa responde o mesmo 404 do inexistente (padrão #4845).
  const { data: contrato, error: erroContrato } = await supabase
    .from("honorarios_contratos")
    .select("id, lead_id")
    .eq("id", contratoId)
    .eq("organization_id", org)
    .maybeSingle();
  if (erroContrato) {
    if (moduloNaoInstalado(erroContrato)) {
      return fail("module_not_installed", MODULO_NAO_INSTALADO, 409, { requestId });
    }
    return fail("internal_error", erroContrato.message, 500, { requestId });
  }
  // Por token, o contrato de negócio de contato pessoal responde como o que não existe.
  const pessoal =
    authz.via === "token" && (await pessoaisEntre(org, "crm_leads", [contrato?.lead_id])).size > 0;
  if (!contrato || pessoal) return fail("not_found", "Contrato não encontrado.", 404, { requestId });

  const { data, error } = await supabase
    .from("honorarios_parcelas")
    .select("id, contrato_id, numero, vencimento, valor_cents, currency, financial_entry_id, status")
    .eq("contrato_id", contratoId)
    .eq("organization_id", org)
    .order("numero", { ascending: true });

  if (error) {
    if (moduloNaoInstalado(error)) {
      return fail("module_not_installed", MODULO_NAO_INSTALADO, 409, { requestId });
    }
    return fail("internal_error", error.message, 500, { requestId });
  }

  return ok(data ?? [], { requestId });
}

export async function POST(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("manager", { requestId, resource: "honorarios_parcelas" });
  if (!authz.ok) return authz.response;
  // #5178 — o módulo de TABELA pergunta pela EMPRESA: instalação ligada E a
  // empresa não desligou (`settings.honorarios.ativa`). Desligado = 404, a mesma
  // resposta do módulo não instalado.
  if (!(await moduloDaEmpresaLigado(createAdminClient(), authz.org.orgId, "honorarios"))) {
    return fail("not_found", "Not found.", 404, { requestId });
  }
  const { id: contratoId } = await ctx.params;

  const lido = criarSchema.safeParse(await req.json().catch(() => ({})));
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "corpo inválido", 422, {
      requestId,
    });
  }

  const supabase = await createClient();

  // ─── A PARCELA NASCE NA MOEDA DA ORGANIZAÇÃO (#3379) ───────────────────
  //
  // `honorarios_parcelas` ganhou coluna própria (`currency`, migration 0770) em
  // vez de herdar a moeda na hora de LER: parcela é linha de dinheiro, como
  // `financial_entries` e `sales`, e a moeda de uma linha é fato dela — herdar
  // do `organizations.currency` de hoje faria o histórico inteiro mudar de
  // rótulo no dia em que a organização trocasse de moeda. A unidade vem do
  // servidor; o corpo nem declara o campo, então o Zod o descarta.
  const moeda = await moedaDaOrganizacao(supabase, authz.org.orgId);

  const { data, error } = await supabase
    .from("honorarios_parcelas")
    .insert({
      organization_id: authz.org.orgId,
      contrato_id: contratoId,
      numero: lido.data.numero,
      vencimento: lido.data.vencimento,
      valor_cents: lido.data.valor_cents,
      currency: moeda,
    })
    .select("id, contrato_id, numero, vencimento, valor_cents, currency, status")
    .single();

  if (error) {
    if (moduloNaoInstalado(error)) {
      return fail("module_not_installed", MODULO_NAO_INSTALADO, 409, { requestId });
    }
    // 23503: o contrato não existe. 42501: existe, mas é de outra organização — a RLS da
    // migration 0480 recusa a parcela que aponta para ele (o `manager` já foi cobrado acima).
    if (error.code === "23503" || error.code === "42501") {
      return fail("validation_failed", "Contrato inválido para esta organização.", 422, {
        requestId,
      });
    }
    if (error.code === "23505") {
      return fail("validation_failed", "Já existe uma parcela com este número.", 422, {
        requestId,
      });
    }
    return fail("internal_error", error.message, 500, { requestId });
  }

  await audit({
    action: "honorarios.parcela_criada",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "honorarios_parcela",
    resourceId: data.id,
    requestId,
    metadata: { contrato_id: contratoId, numero: data.numero, valor_cents: data.valor_cents },
  });

  return ok(data, { requestId });
}
