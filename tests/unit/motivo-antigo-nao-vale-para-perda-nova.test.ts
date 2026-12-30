/**
 * O MOTIVO DA PERDA ANTERIOR NÃO VALE PARA UMA PERDA NOVA — a decisão e o
 * `moveLeadHandler` (MCP, automação, acompanhamento).
 *
 * `fn_crm_lead_close_on_stage` reabre o negócio (`status = 'open'`) e não limpa
 * `lost_reason`. A CHECK `crm_leads_lost_reason_required` só confere que a coluna
 * tem valor, então ela aceita o motivo velho: quem tem de recusar é a decisão. O
 * duplo abaixo aceita a escrita como o banco aceitaria.
 *
 * O arrasto e o lote têm os mesmos casos em `etapa-de-perda-no-arrasto.test.ts` e
 * `etapa-de-perda-no-lote.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: vi.fn(() => false),
}));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
  stageChangeReason: () => "movido",
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn(async () => undefined),
}));
vi.mock("@/lib/atendimento/origem", () => ({ observeServiceOrigin: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({ rpc: vi.fn(async () => ({ error: null })) })),
}));
vi.mock("@/lib/financeiro/recorrencia-do-negocio", () => ({
  recorrenciaDoNegocio: vi.fn(async () => ({ estado: "criado" })),
  desativaRecorrenciaDoNegocio: vi.fn(async () => ({ estado: "desativado" })),
}));

import { moveLeadHandler } from "@/app/api/v1/leads/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { decideMotivoDaPerda } from "@/lib/leads/motivo-da-perda";

const ORG = "22222222-2222-4222-8222-222222222222";
const LEAD = "33333333-3333-4333-8333-333333333333";
const FUNIL = "44444444-4444-4444-8444-444444444444";
const ABERTA = "55555555-5555-4555-8555-555555555555";
const PERDIDO = "66666666-6666-4666-8666-666666666666";

const MOTIVOS_ANTIGOS = ["moved_to_another_pipeline", "price"];

function bancoFalso(linha: { status: string; stage_id: string; lost_reason: string | null }) {
  const escritas: Array<Record<string, unknown>> = [];
  const lead: Record<string, unknown> = {
    id: LEAD,
    organization_id: ORG,
    pipeline_id: FUNIL,
    contact_id: null,
    updated_at: "2026-12-29T12:00:00.000Z",
    position_in_stage: 1000,
    custom_fields: {},
    won_reason: null,
    ...linha,
  };
  const linhas: Record<string, unknown> = {
    crm_leads: lead,
    crm_pipelines: { settings: null },
    crm_stages: { id: PERDIDO, organization_id: ORG, pipeline_id: FUNIL, name: "Perdido", is_won: false, is_lost: true },
  };
  const from = (tabela: string) => {
    const cadeia: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order"]) cadeia[m] = () => cadeia;
    cadeia.limit = () => (tabela === "crm_lead_activities" ? Promise.resolve({ data: [], error: null }) : cadeia);
    cadeia.maybeSingle = async () => ({ data: linhas[tabela] ?? null, error: null });
    cadeia.update = (valores: Record<string, unknown>) => {
      escritas.push(valores);
      Object.assign(lead, valores, { status: "lost" });
      return cadeia;
    };
    return cadeia;
  };
  return { from, escritas };
}

const ctx: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "user", id: "11111111-1111-4111-8111-111111111111" },
  requestId: "req-motivo-antigo",
  idioma: "pt-BR",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("decideMotivoDaPerda — o motivo gravado só vale para quem JÁ está perdido", () => {
  const etapaDeDestino = { id: PERDIDO, is_lost: true };

  it.each(["open", "won", null])("status %s com motivo antigo: exige o motivo", (statusAtual) => {
    expect(decideMotivoDaPerda({ etapaDeDestino, motivoAtual: "price", statusAtual })).toMatchObject({
      ok: false,
      codigo: "lost_reason_required",
    });
  });

  it("status lost com motivo: passa e não regrava", () => {
    expect(decideMotivoDaPerda({ etapaDeDestino, motivoAtual: "price", statusAtual: "lost" })).toEqual({
      ok: true,
      patch: {},
    });
  });

  it("motivo novo no reaberto: vale, e é ele que vai na escrita", () => {
    expect(
      decideMotivoDaPerda({ etapaDeDestino, motivo: "no_response", motivoAtual: "price", statusAtual: "open" }),
    ).toEqual({ ok: true, patch: { lost_reason: "no_response" } });
  });
});

describe("moveLeadHandler — card reaberto levado de novo à etapa de perda", () => {
  it.each(MOTIVOS_ANTIGOS)("com o motivo antigo `%s`: 422 e zero escrita", async (lost_reason) => {
    const banco = bancoFalso({ status: "open", stage_id: ABERTA, lost_reason });

    await expect(moveLeadHandler(banco as never, ctx, LEAD, { to_stage_id: PERDIDO })).rejects.toMatchObject({
      status: 422,
      code: "lost_reason_required",
    });
    expect(banco.escritas).toHaveLength(0);
  });

  it("com o motivo desta perda: move e grava o novo", async () => {
    const banco = bancoFalso({ status: "open", stage_id: ABERTA, lost_reason: "price" });

    await moveLeadHandler(banco as never, ctx, LEAD, { to_stage_id: PERDIDO, lost_reason: "no_response" });

    expect(banco.escritas).toEqual([expect.objectContaining({ stage_id: PERDIDO, lost_reason: "no_response" })]);
  });

  it("card JÁ perdido reordenado: move sem pedir motivo e sem tocar no dele", async () => {
    const banco = bancoFalso({ status: "lost", stage_id: PERDIDO, lost_reason: "price" });

    await moveLeadHandler(banco as never, ctx, LEAD, { to_stage_id: PERDIDO, position_in_stage: 2000 });

    expect(banco.escritas).toHaveLength(1);
    expect(banco.escritas[0]).not.toHaveProperty("lost_reason");
  });
});
