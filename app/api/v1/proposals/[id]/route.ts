import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import type { Json } from "@/lib/database.types";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { roleAtLeast } from "@/lib/auth/types";
import { custosDoCatalogo } from "@/lib/catalogo/custo-do-produto";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { resolverItensDaProposta } from "@/lib/propostas/itens";
import { propostaItemSchema } from "@/lib/schemas/propostas";
import { resolverAvisoDeRevisaoSeProntaOuEncerrada } from "@/lib/propostas/aviso-de-revisao";
import { sePropostasDesligadas } from "@/lib/propostas/porta";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const paramsSchema = z.object({ id: z.string().uuid() });
const patchSchema = z.object({
  revision: z.number().int().positive(),
  titulo: z.string().trim().min(1).max(200).optional(),
  condicoes: z.string().max(4000).nullable().optional(),
  valid_until: z.string().date().nullable().optional(),
  prazo_dias_uteis: z.number().int().min(1).max(365).nullable().optional(),
  pagamento: z.string().trim().max(500).nullable().optional(),
  itens: z.array(propostaItemSchema),
});

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, { requestId, resource: "crm_proposals", role: "viewer", scope: "mcp:read" });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "proposals_detalhe", requestId);
  if (teto) return teto;
  const desligada = await sePropostasDesligadas(authz.organizationId, requestId);
  if (desligada) return desligada;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);
  const params = paramsSchema.safeParse(await ctx.params);
  if (!params.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, { requestId, details: params.error.flatten() });
  }
  const { id } = params.data;
  const supabase = authz.supabase;
  const { data: proposta, error: propostaError } = await supabase
    .from("crm_proposals")
    .select("*")
    .eq("organization_id", authz.organizationId)
    .eq("id", id)
    .maybeSingle();

  if (propostaError) return fail("internal_error", t("Falha ao carregar a proposta."), 500, { requestId });
  if (!proposta) return fail("not_found", t("Proposta não encontrada."), 404, { requestId });

  const { data: itens, error: itensError } = await supabase
    .from("crm_proposal_items")
    .select("*")
    .eq("organization_id", authz.organizationId)
    .eq("proposal_id", id)
    .order("position", { ascending: true });

  if (itensError) return fail("internal_error", t("Falha ao carregar os itens."), 500, { requestId });

  // N4 — preço ATUAL do catálogo junto do item, para o editor detectar drift.
  // Uma consulta em lote (não N): item manual (product_id nulo) nunca participa;
  // produto apagado desde então contribui com null, sem quebrar.
  //
  // Custo do catálogo vem junto, para a margem do editor — mas só
  // para quem já vê custo na tela de Produtos: o campo de custo mora no
  // formulário de gestor+ (`podeEditar` em app/app/products/page.tsx), e é lido
  // pelo servidor: a sessão não tem SELECT na coluna (migration 9764). Token de
  // servidor não recebe a chave: a rota de produtos exige token admin para
  // devolver custo, e esta aceita qualquer token de leitura. Produto em outra
  // moeda conta como custo desconhecido (D11 — nunca converte); o booleano
  // `custo_catalogo_outra_moeda` diz só o MOTIVO, para a margem não chamar de
  // "sem custo" o que está em outra moeda. O valor estrangeiro não viaja.
  const podeVerCusto = authz.via === "session" && roleAtLeast(authz.papelDaSessao, "manager");
  const idsDeProduto = [...new Set((itens ?? []).map((it) => it.product_id).filter((pid): pid is string => pid !== null))];
  const precoAtualPorProduto = new Map<string, number>();
  const custoPorProduto = new Map<string, number | null>();
  const produtosEmOutraMoeda = new Set<string>();
  if (idsDeProduto.length > 0) {
    const { data: produtos } = await supabase
      .from("catalog_products")
      .select("id, preco_cents, moeda")
      .eq("organization_id", authz.organizationId)
      .in("id", idsDeProduto);
    const custos = podeVerCusto ? await custosDoCatalogo(authz.organizationId, idsDeProduto) : null;
    if (podeVerCusto && !custos) return fail("internal_error", t("Falha ao carregar os itens."), 500, { requestId });
    for (const p of (produtos ?? []) as Array<{ id: string; preco_cents: number; moeda: string }>) {
      precoAtualPorProduto.set(p.id, p.preco_cents);
      if (custos) {
        custoPorProduto.set(p.id, p.moeda === proposta.moeda ? (custos.get(p.id) ?? null) : null);
        if (p.moeda !== proposta.moeda) produtosEmOutraMoeda.add(p.id);
      }
    }
  }
  const itensComDrift = (itens ?? []).map((it) => ({
    ...it,
    preco_catalogo_atual_cents: it.product_id ? (precoAtualPorProduto.get(it.product_id) ?? null) : null,
    ...(podeVerCusto
      ? {
          custo_catalogo_cents: it.product_id ? (custoPorProduto.get(it.product_id) ?? null) : null,
          custo_catalogo_outra_moeda: it.product_id !== null && produtosEmOutraMoeda.has(it.product_id),
        }
      : {}),
  }));

  return ok({ ...proposta, itens: itensComDrift }, { requestId });
}

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, { requestId, resource: "crm_proposals", role: "agent", scope: "mcp:write" });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "proposals_editar", requestId);
  if (teto) return teto;
  const desligada = await sePropostasDesligadas(authz.organizationId, requestId);
  if (desligada) return desligada;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);
  const params = paramsSchema.safeParse(await ctx.params);
  if (!params.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, { requestId, details: params.error.flatten() });
  }
  const { id } = params.data;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, { requestId, details: parsed.error.flatten() });
  }
  const input = parsed.data;
  const supabase = authz.supabase;
  // D11 — a edição não muda a moeda da proposta (fora de escopo); os itens
  // são resolvidos contra a moeda JÁ GRAVADA. A leitura que falta devolve o
  // MESMO 409 ambíguo do UPDATE abaixo (convenção desta rota: nunca vazar a
  // existência para outra organização — ver teste "não altera proposta de
  // outra organização"), não o 404 do plano, de propósito.
  const { data: propostaAtual } = await supabase
    .from("crm_proposals")
    .select("moeda")
    .eq("organization_id", authz.organizationId)
    .eq("id", id)
    .maybeSingle();
  if (!propostaAtual) {
    return fail(
      "proposal_context_stale",
      t("A proposta mudou (ou não está mais em rascunho). Recarregue antes de editar."),
      409,
      { requestId },
    );
  }
  const resolvido = await resolverItensDaProposta(supabase, authz.organizationId, input.itens, (propostaAtual as { moeda: string }).moeda);
  if (!resolvido.ok) {
    return fail("validation_failed", t(resolvido.motivo), 422, { requestId });
  }
  const campos: { [key: string]: Json | undefined } = {};
  if (input.titulo !== undefined) campos.titulo = input.titulo;
  if (input.condicoes !== undefined) campos.condicoes = input.condicoes;
  if (input.valid_until !== undefined) campos.valid_until = input.valid_until;
  if (input.prazo_dias_uteis !== undefined) campos.prazo_dias_uteis = input.prazo_dias_uteis;
  if (input.pagamento !== undefined) campos.pagamento = input.pagamento === "" ? null : input.pagamento;

  // Cabeçalho (revision/total/campos), remoção dos itens antigos e inserção dos
  // substitutos na MESMA transação do banco (#6259): uma falha no meio não
  // deixa revisão nova órfã nem proposal sem itens, e a mesma revision pode ser
  // reenviada para repetir a edição.
  const { data: novaRevision, error } = await supabase.rpc("fn_proposta_substitui_itens", {
    p_org: authz.organizationId,
    p_proposal: id,
    p_revision: input.revision,
    p_campos: campos,
    p_total_cents: resolvido.totalCents,
    p_pricing_status: resolvido.pricingStatus,
    p_itens: resolvido.itens.map((it) => ({
      product_id: it.product_id,
      descricao: it.descricao,
      quantidade: it.quantidade,
      preco_unitario_cents: it.preco_unitario_cents,
      desconto_cents: it.desconto_cents,
      position: it.position,
    })),
  });

  if (error) return fail("internal_error", t("Falha ao editar a proposta."), 500, { requestId });
  if (novaRevision === null || novaRevision === undefined) {
    return fail(
      "proposal_context_stale",
      t("A proposta mudou (ou não está mais em rascunho). Recarregue antes de editar."),
      409,
      { requestId },
    );
  }

  const revision = Number(novaRevision);

  // A Central é escrita só pelo servidor.
  void resolverAvisoDeRevisaoSeProntaOuEncerrada(createAdminClient(), authz.organizationId, id);

  void audit({
    action: "proposal.edited",
    actorUserId: authz.actor.type === "user" ? authz.actor.id : null,
    actorApiTokenId: authz.apiTokenId ?? null,
    organizationId: authz.organizationId,
    resourceType: "crm_proposals",
    resourceId: id,
    requestId,
  });

  return ok({ id, revision, total_cents: resolvido.totalCents }, { requestId });
}

/**
 * D4, item 3 da spec ("descartar a v2 em rascunho não toca na v1") — achado
 * Importante da revisão C4: não existia rota nenhuma para desistir de um
 * rascunho. Sem ela, "Revisar" por engano (ou desistência do gerente) criava
 * a v2 e ela ficava como "o" rascunho aberto do negócio para sempre (§5.3),
 * bloqueando qualquer proposta nova até alguém enviá-la — mesmo sem querer.
 * Nunca apaga: vira `cancelada` (a v1, se houver, não é tocada — ela só sai
 * de `enviada` quando uma v2 é EFETIVAMENTE enviada, send/route.ts).
 */
export async function DELETE(req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, { requestId, resource: "crm_proposals", role: "manager", scope: "mcp:write" });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "proposals_descartar", requestId);
  if (teto) return teto;
  const desligada = await sePropostasDesligadas(authz.organizationId, requestId);
  if (desligada) return desligada;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);
  const params = paramsSchema.safeParse(await ctx.params);
  if (!params.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, { requestId, details: params.error.flatten() });
  }
  const { id } = params.data;
  const supabase = authz.supabase;
  const { data: proposta, error } = await supabase
    .from("crm_proposals")
    .update({ status: "cancelada" })
    .eq("organization_id", authz.organizationId)
    .eq("id", id)
    .eq("status", "rascunho")
    .select("id")
    .maybeSingle();

  if (error) return fail("internal_error", t("Falha ao descartar a proposta."), 500, { requestId });
  if (!proposta) {
    return fail(
      "proposal_context_stale",
      t("Só é possível descartar uma proposta em rascunho."),
      409,
      { requestId },
    );
  }

  // A Central é escrita só pelo servidor.
  void resolverAvisoDeRevisaoSeProntaOuEncerrada(createAdminClient(), authz.organizationId, id, { forcar: true });

  void audit({
    action: "proposal.discarded",
    actorUserId: authz.actor.type === "user" ? authz.actor.id : null,
    actorApiTokenId: authz.apiTokenId ?? null,
    organizationId: authz.organizationId,
    resourceType: "crm_proposals",
    resourceId: id,
    requestId,
  });

  return ok({ id, status: "cancelada" }, { requestId });
}
