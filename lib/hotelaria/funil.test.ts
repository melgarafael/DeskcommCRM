import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => ({ createLeadHandler: vi.fn(), moveLeadHandler: vi.fn() }));
vi.mock("@/app/api/v1/leads/_handler", () => handlers);

import type { HandlerCtx } from "@/lib/api/handlers/types";
import {
  criarFunilDeHospedagem,
  etapaPorStatusSchema,
  garantirNegocioDaReserva,
  ORIGEM_DO_NEGOCIO,
  regrasDeGanhoPerdaSemFunil,
  tituloDoNegocio,
} from "@/lib/hotelaria/funil";
import type { PropriedadeLida } from "@/lib/hotelaria/ingestao";
import { bancoFalsoDaHotelaria } from "@/tests/helpers/banco-falso-da-hotelaria";

type Linha = Record<string, unknown>;

/** Só o que o funil lê e escreve: `crm_leads` (leitura) e `hotelaria_reservas.lead_id`. */
function bancoFalso(leads: Linha[], reservas: Linha[]) {
  const escritas: Array<{ tabela: string; patch: Linha; filtros: Array<[string, unknown]> }> = [];
  const db = {
    escritas,
    from(tabela: string) {
      const filtros: Array<[string, unknown]> = [];
      let patch: Linha | null = null;
      const linhas = () => (tabela === "crm_leads" ? leads : reservas).filter((l) =>
        filtros.every(([c, v]) => (v === null ? l[c] == null : l[c] === v)));
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
        is: (c: string, v: unknown) => (filtros.push([c, v]), q),
        update: (p: Linha) => ((patch = p), q),
        maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) => {
          if (patch) {
            escritas.push({ tabela, patch, filtros: [...filtros] });
            for (const l of linhas()) Object.assign(l, patch);
          }
          return Promise.resolve({ data: null, error: null }).then(ok);
        },
      };
      return q;
    },
  };
  return db;
}

const ORG = "11111111-1111-4111-8111-111111111111";
const FUNIL = "33333333-3333-4333-8333-333333333333";
const ETAPA_CONFIRMADA = "44444444-4444-4444-8444-444444444441";
const ETAPA_PERDA = "44444444-4444-4444-8444-444444444449";

const propriedade: PropriedadeLida = {
  id: "22222222-2222-4222-8222-222222222222",
  organization_id: ORG,
  nome: "Pousada do Farol",
  fuso: "America/Sao_Paulo",
  adaptador: "universal",
  mapeamento: {},
  funil_id: FUNIL,
  etapa_por_status: { confirmada: ETAPA_CONFIRMADA, cancelada: ETAPA_PERDA, nao_compareceu: ETAPA_PERDA },
  falhas_seguidas: 0,
  capturando_amostra: false,
  channel_session_id: null,
};
const ctx: HandlerCtx = { organization_id: ORG, actor: { type: "webhook_source", id: propriedade.id }, requestId: "req-1" };
const reserva = (extra: Partial<Parameters<typeof garantirNegocioDaReserva>[3]> = {}) => ({
  id: "reserva-1",
  lead_id: null,
  contact_id: "contato-1",
  status: "confirmada" as const,
  titulo: "Maria Souza · 20/12–23/12",
  ...extra,
});

beforeEach(() => {
  handlers.createLeadHandler.mockReset().mockResolvedValue({ id: "lead-1" });
  handlers.moveLeadHandler.mockReset().mockResolvedValue({});
});

describe("garantirNegocioDaReserva", () => {
  it("cria o negócio na etapa mapeada e grava o lead_id na reserva", async () => {
    const reservas = [{ id: "reserva-1", organization_id: ORG, lead_id: null }];
    const db = bancoFalso([], reservas);
    const lead = await garantirNegocioDaReserva(db as unknown as SupabaseClient, ctx, propriedade, reserva());
    expect(lead).toBe("lead-1");
    expect(handlers.createLeadHandler).toHaveBeenCalledTimes(1);
    const [, ctxUsado, input] = handlers.createLeadHandler.mock.calls[0]!;
    expect(ctxUsado).toBe(ctx);
    expect(input).toMatchObject({
      pipeline_id: FUNIL,
      stage_id: ETAPA_CONFIRMADA,
      title: "Maria Souza · 20/12–23/12",
      contact_id: "contato-1",
      source: ORIGEM_DO_NEGOCIO,
      external_id: "reserva-1",
    });
    expect(reservas[0]!.lead_id).toBe("lead-1");
    // Só preenche o vazio, sempre dentro da organização.
    expect(db.escritas[0]!.filtros).toEqual([["organization_id", ORG], ["id", "reserva-1"], ["lead_id", null]]);
    expect(db.escritas[0]!.patch).toEqual({ lead_id: "lead-1" });
  });

  it("move para a etapa de perda com lost_reason \"Reserva cancelada\"", async () => {
    const db = bancoFalso([{ id: "lead-1", organization_id: ORG, stage_id: ETAPA_CONFIRMADA, pipeline_id: FUNIL }], []);
    const lead = await garantirNegocioDaReserva(db as unknown as SupabaseClient, ctx, propriedade, reserva({ lead_id: "lead-1", status: "cancelada" }));
    expect(lead).toBe("lead-1");
    expect(handlers.createLeadHandler).not.toHaveBeenCalled();
    expect(handlers.moveLeadHandler).toHaveBeenCalledWith(db, ctx, "lead-1", { to_stage_id: ETAPA_PERDA, lost_reason: "Reserva cancelada" });
  });

  it("não compareceu leva \"Hóspede não compareceu\"; funil sem esse motivo cai no motivo de fábrica", async () => {
    handlers.moveLeadHandler.mockRejectedValueOnce(new Error("lost_reason fora do vocabulário"));
    const db = bancoFalso([{ id: "lead-1", organization_id: ORG, stage_id: ETAPA_CONFIRMADA, pipeline_id: FUNIL }], []);
    await garantirNegocioDaReserva(db as unknown as SupabaseClient, ctx, propriedade, reserva({ lead_id: "lead-1", status: "nao_compareceu" }));
    expect(handlers.moveLeadHandler.mock.calls.map((c) => c[3])).toEqual([
      { to_stage_id: ETAPA_PERDA, lost_reason: "Hóspede não compareceu" },
      { to_stage_id: ETAPA_PERDA, lost_reason: "other" },
    ]);
  });

  it("segunda chamada com a mesma etapa não move", async () => {
    const leads = [{ id: "lead-1", organization_id: ORG, stage_id: ETAPA_CONFIRMADA, pipeline_id: FUNIL }];
    const db = bancoFalso(leads, []);
    expect(await garantirNegocioDaReserva(db as unknown as SupabaseClient, ctx, propriedade, reserva({ lead_id: "lead-1" }))).toBe("lead-1");
    expect(handlers.moveLeadHandler).not.toHaveBeenCalled();
    expect(handlers.createLeadHandler).not.toHaveBeenCalled();
  });

  it("card levado para outro funil por alguém não é puxado de volta", async () => {
    const db = bancoFalso([{ id: "lead-1", organization_id: ORG, stage_id: "outra", pipeline_id: "outro-funil" }], []);
    await garantirNegocioDaReserva(db as unknown as SupabaseClient, ctx, propriedade, reserva({ lead_id: "lead-1", status: "cancelada" }));
    expect(handlers.moveLeadHandler).not.toHaveBeenCalled();
  });

  it("criação que perde a corrida relê o card pelo índice (source, external_id) em vez de criar outro", async () => {
    handlers.createLeadHandler.mockRejectedValueOnce(new Error("duplicate key uniq_crm_leads_org_source_external"));
    const reservas = [{ id: "reserva-1", organization_id: ORG, lead_id: null }];
    const db = bancoFalso([{ id: "lead-vencedor", organization_id: ORG, source: ORIGEM_DO_NEGOCIO, external_id: "reserva-1" }], reservas);
    expect(await garantirNegocioDaReserva(db as unknown as SupabaseClient, ctx, propriedade, reserva())).toBe("lead-vencedor");
    expect(reservas[0]!.lead_id).toBe("lead-vencedor");
  });

  it("sem funil não faz nada; erro do funil não lança", async () => {
    const db = bancoFalso([], []);
    expect(await garantirNegocioDaReserva(db as unknown as SupabaseClient, ctx, { ...propriedade, funil_id: null }, reserva())).toBeNull();
    expect(handlers.createLeadHandler).not.toHaveBeenCalled();
    handlers.createLeadHandler.mockRejectedValueOnce(new Error("etapa apagada"));
    await expect(garantirNegocioDaReserva(db as unknown as SupabaseClient, ctx, propriedade, reserva())).resolves.toBeNull();
  });

  it("status sem etapa mapeada não cria card", async () => {
    const db = bancoFalso([], []);
    expect(await garantirNegocioDaReserva(db as unknown as SupabaseClient, ctx, propriedade, reserva({ status: "pendente" }))).toBeNull();
    expect(handlers.createLeadHandler).not.toHaveBeenCalled();
  });
});

describe("etapaPorStatusSchema e título", () => {
  it("aceita só status canônico → uuid", () => {
    expect(etapaPorStatusSchema.safeParse({ confirmada: ETAPA_CONFIRMADA }).success).toBe(true);
    expect(etapaPorStatusSchema.safeParse({ checked_in: ETAPA_CONFIRMADA }).success).toBe(false);
    expect(etapaPorStatusSchema.safeParse({ confirmada: "x" }).success).toBe(false);
  });

  it("título com o nome e as datas dd/mm", () => {
    expect(tituloDoNegocio("Maria Souza", "2026-12-20", "2027-01-02")).toBe("Maria Souza · 20/12–02/01");
  });
});

describe("criarFunilDeHospedagem", () => {
  const db = (b: ReturnType<typeof bancoFalsoDaHotelaria>) => b.cliente as unknown as SupabaseClient;

  it("cria 5 etapas, ganho só em Finalizado e perda só em Cancelado; não compareceu cai em Cancelado", async () => {
    const b = bancoFalsoDaHotelaria();
    const r = await criarFunilDeHospedagem(db(b), ORG, "pt-BR");
    expect(r.criado).toBe(true);
    const etapas = b.linhas("crm_stages");
    expect(etapas.map((e) => e.name)).toEqual(["Reservado", "Confirmado", "Hospedado", "Finalizado", "Cancelado"]);
    expect(etapas.filter((e) => e.is_won).map((e) => e.name)).toEqual(["Finalizado"]);
    expect(etapas.filter((e) => e.is_lost).map((e) => e.name)).toEqual(["Cancelado"]);
    for (const e of etapas) {
      expect(e.organization_id).toBe(ORG);
      expect(e.pipeline_id).toBe(r.funilId);
    }
    expect(r.etapaPorStatus.nao_compareceu).toBe(r.etapaPorStatus.cancelada);
    expect(Object.keys(r.etapaPorStatus).sort()).toEqual(
      ["cancelada", "confirmada", "finalizada", "hospedada", "nao_compareceu", "pendente"],
    );
    const funil = b.linhas("crm_pipelines")[0]!;
    expect(funil).toMatchObject({ organization_id: ORG, name: "Hospedagem", is_default: true });
    expect((funil.settings as { lost_reasons: string[] }).lost_reasons).toEqual(
      expect.arrayContaining(["Reserva cancelada", "Hóspede não compareceu"]),
    );
  });

  it("segundo hotel reaproveita o Hospedagem que tem as 5 etapas", async () => {
    const b = bancoFalsoDaHotelaria();
    const primeiro = await criarFunilDeHospedagem(db(b), ORG, "pt-BR");
    const segundo = await criarFunilDeHospedagem(db(b), ORG, "pt-BR");
    expect(segundo).toEqual({ ...primeiro, criado: false });
    expect(b.linhas("crm_pipelines")).toHaveLength(1);
  });

  it("nome ocupado por um funil que não serve → Hospedagem 2", async () => {
    const b = bancoFalsoDaHotelaria();
    b.semear("crm_pipelines", [
      { id: "p-1", organization_id: ORG, name: "Hospedagem", slug: "hospedagem", position: 1000, is_default: true, is_archived: false },
    ]);
    b.semear("crm_stages", [{ id: "s-1", organization_id: ORG, pipeline_id: "p-1", name: "Novo" }]);
    const r = await criarFunilDeHospedagem(db(b), ORG, "pt-BR");
    expect(r.criado).toBe(true);
    const novo = b.linhas("crm_pipelines").find((f) => f.id === r.funilId)!;
    expect(novo.name).toBe("Hospedagem 2");
    expect(novo.is_default).toBe(false);
  });

  it("funil de OUTRA organização com o mesmo nome não é reaproveitado", async () => {
    const b = bancoFalsoDaHotelaria();
    await criarFunilDeHospedagem(db(b), "99999999-9999-4999-8999-999999999999", "pt-BR");
    const r = await criarFunilDeHospedagem(db(b), ORG, "pt-BR");
    expect(r.criado).toBe(true);
    expect(b.linhas("crm_pipelines").filter((f) => f.organization_id === ORG)).toHaveLength(1);
  });
});

describe("regrasDeGanhoPerdaSemFunil", () => {
  it("lista a de lead.won sem condição de funil e omite a que filtra lead.pipeline_id", async () => {
    const b = bancoFalsoDaHotelaria();
    b.semear("automation_rules", [
      { id: "r1", organization_id: ORG, name: "Avisa o ERP", trigger_event: "lead.won", is_active: true, conditions: [] },
      {
        id: "r2",
        organization_id: ORG,
        name: "Só no funil de vendas",
        trigger_event: "lead.lost",
        is_active: true,
        conditions: [{ field: "lead.pipeline_id", op: "eq", value: "X" }],
      },
      {
        id: "r3",
        organization_id: ORG,
        name: "Grupo com funil",
        trigger_event: "lead.won",
        is_active: true,
        conditions: { any: [{ field: "lead.pipeline_id", op: "eq", value: "X" }] },
      },
      { id: "r4", organization_id: ORG, name: "Desligada", trigger_event: "lead.won", is_active: false, conditions: [] },
      { id: "r5", organization_id: ORG, name: "Outro gatilho", trigger_event: "lead.created", is_active: true, conditions: [] },
      { id: "r6", organization_id: "99999999-9999-4999-8999-999999999999", name: "De outra empresa", trigger_event: "lead.won", is_active: true, conditions: [] },
    ]);
    const r = await regrasDeGanhoPerdaSemFunil(b.cliente as unknown as SupabaseClient, ORG);
    expect(r).toEqual([{ id: "r1", name: "Avisa o ERP", trigger_event: "lead.won" }]);
  });
});
