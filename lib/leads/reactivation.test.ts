import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { venceReativacoes } from "./reactivation";

vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn().mockResolvedValue(undefined),
}));

const ORG = "00000000-0000-4000-8000-000000000001";
const LEAD_1 = "00000000-0000-4000-8000-000000000011";
const LEAD_2 = "00000000-0000-4000-8000-000000000012";
const LEAD_3 = "00000000-0000-4000-8000-000000000013";
const PROP_1 = "00000000-0000-4000-8000-000000000021";
const PROP_2 = "00000000-0000-4000-8000-000000000022";
const PROP_3 = "00000000-0000-4000-8000-000000000023";

interface PropostaMock {
  id: string;
  lead_id: string;
  organization_id: string;
  expires_at: string;
  crm_leads: {
    title: string;
    contact_id: string | null;
  } | null;
}

interface AvisoAbertoMock {
  id: string;
  ref_kind: string;
  ref_id: string;
  negocios?: unknown;
}

/** O que a consulta de `crm_leads` devolve: nome e etapa de cada negócio. */
type LojaMock = { nome: string; etapa: string | null };

function proposta(id: string, leadId: string, titulo: string): PropostaMock {
  return {
    id,
    lead_id: leadId,
    organization_id: ORG,
    expires_at: "2026-01-01T00:00:00Z",
    crm_leads: { title: titulo, contact_id: null },
  };
}

function criarAdminMock(
  propostas: PropostaMock[],
  jaAberto: AvisoAbertoMock | null = null,
  lojas: Record<string, LojaMock> = {},
) {
  const insertsInbox: Array<Record<string, unknown>> = [];
  const updatesInbox: Array<{ id: string; payload: Record<string, unknown> }> = [];
  const client = {
    from(tabela: string) {
      if (tabela === "crm_lead_reactivations") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                lt: async () => ({ data: propostas, error: null }),
              }),
            }),
          }),
          update: () => ({
            eq: () => ({
              eq: async () => ({ error: null }),
            }),
          }),
        };
      }
      if (tabela === "crm_leads") {
        return {
          select: () => ({
            eq: () => ({
              in: async (_coluna: string, ids: string[]) => ({
                data: ids.flatMap((id) => {
                  const loja = lojas[id];
                  return loja
                    ? [{ id, title: loja.nome, crm_stages: loja.etapa ? { name: loja.etapa } : null }]
                    : [];
                }),
                error: null,
              }),
            }),
          }),
        };
      }
      if (tabela === "agent_inbox_items") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: jaAberto, error: null }),
                }),
              }),
            }),
          }),
          insert: (payload: Record<string, unknown>) => {
            insertsInbox.push(payload);
            return {
              select: () => ({
                maybeSingle: async () => ({ data: { id: "inbox-1" }, error: null }),
              }),
            };
          },
          update: (payload: Record<string, unknown>) => ({
            eq: async (_col: string, id: string) => {
              updatesInbox.push({ id, payload });
              return { error: null };
            },
          }),
        };
      }
      if (tabela === "organizations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { locale: "pt-BR" }, error: null }),
            }),
          }),
        };
      }
      throw new Error(`Tabela inesperada no mock: ${tabela}`);
    },
  } as unknown as SupabaseClient;

  return { client, insertsInbox, updatesInbox };
}

const LOJAS: Record<string, LojaMock> = {
  [LEAD_1]: { nome: "Empresa Alpha", etapa: "Em negociação" },
  [LEAD_2]: { nome: "Empresa Beta", etapa: "Proposta enviada" },
  [LEAD_3]: { nome: "Empresa Gama", etapa: "Qualificação" },
};

describe("venceReativacoes", () => {
  it("para 1 negócio parado, nomeia o negócio no título e leva direto a ele", async () => {
    const { client, insertsInbox } = criarAdminMock(
      [proposta(PROP_1, LEAD_1, "Empresa Alpha")],
      null,
      LOJAS,
    );

    const res = await venceReativacoes(client, ORG, new Date("2026-01-02T00:00:00Z"));
    expect(res).toEqual({ vencidas: 1, itensDeCaixa: 1, falhasDeAtividade: 0 });
    expect(insertsInbox).toHaveLength(1);
    const aviso = insertsInbox[0]!;
    expect(aviso).toMatchObject({
      organization_id: ORG,
      kind: "reactivation_expired",
      ref_kind: "lead",
      ref_id: LEAD_1,
    });
    // O TÍTULO carrega o nome e a etapa: é o que a pessoa lê na fila.
    expect(String(aviso.title)).toContain("Empresa Alpha");
    expect(String(aviso.title)).toContain("Em negociação");
    expect(String(aviso.title)).toContain("a sugestão de retomar venceu");
    // A identidade também vai ESTRUTURADA — é dela que nasce o link direto.
    expect(aviso.negocios).toEqual([
      { id: LEAD_1, nome: "Empresa Alpha", etapa: "Em negociação" },
    ]);
    // O corpo é prosa e continua sem repetir o nome (a lista é o lugar do dado).
    expect(String(aviso.body)).not.toContain("Empresa Alpha");
  });

  it("para 3 negócios parados, lista cada um com nome e etapa e mantém o lote único", async () => {
    const { client, insertsInbox } = criarAdminMock(
      [
        proposta(PROP_1, LEAD_1, "Empresa Alpha"),
        proposta(PROP_2, LEAD_2, "Empresa Beta"),
        proposta(PROP_3, LEAD_3, "Empresa Gama"),
      ],
      null,
      LOJAS,
    );

    const res = await venceReativacoes(client, ORG, new Date("2026-01-02T00:00:00Z"));
    expect(res).toEqual({ vencidas: 3, itensDeCaixa: 1, falhasDeAtividade: 0 });
    expect(insertsInbox).toHaveLength(1);
    const aviso = insertsInbox[0]!;
    expect(aviso).toMatchObject({
      organization_id: ORG,
      kind: "reactivation_expired",
      ref_kind: "organization",
      ref_id: ORG,
    });
    expect(String(aviso.title)).toContain("3 negócios");
    expect(String(aviso.body)).toContain("3 negócios");
    // Cada negócio com o SEU id, nome e etapa — sem perder nenhum no caminho.
    expect(aviso.negocios).toEqual([
      { id: LEAD_1, nome: "Empresa Alpha", etapa: "Em negociação" },
      { id: LEAD_2, nome: "Empresa Beta", etapa: "Proposta enviada" },
      { id: LEAD_3, nome: "Empresa Gama", etapa: "Qualificação" },
    ]);
  });

  it("quando já existe aviso aberto apontando para 1 negócio e outro vence, a lista guarda os dois", async () => {
    const { client, insertsInbox, updatesInbox } = criarAdminMock(
      [proposta(PROP_2, LEAD_2, "Empresa Beta")],
      { id: "open-1", ref_kind: "lead", ref_id: LEAD_1, negocios: [] },
      LOJAS,
    );

    const res = await venceReativacoes(client, ORG, new Date("2026-01-02T00:00:00Z"));
    expect(res).toEqual({ vencidas: 1, itensDeCaixa: 0, falhasDeAtividade: 0 });
    expect(insertsInbox).toHaveLength(0);
    expect(updatesInbox).toHaveLength(1);
    expect(updatesInbox[0]).toMatchObject({
      id: "open-1",
      payload: {
        ref_kind: "organization",
        ref_id: ORG,
        negocios: [
          { id: LEAD_1, nome: "Empresa Alpha", etapa: "Em negociação" },
          { id: LEAD_2, nome: "Empresa Beta", etapa: "Proposta enviada" },
        ],
      },
    });
    expect(String(updatesInbox[0]?.payload.title)).toContain("2 negócios");
    expect(String(updatesInbox[0]?.payload.body)).toContain("2 negócios");
  });

  it("quando o aviso agrupado já lista 2 negócios e um terceiro vence, o terceiro entra na lista", async () => {
    const { client, insertsInbox, updatesInbox } = criarAdminMock(
      [proposta(PROP_3, LEAD_3, "Empresa Gama")],
      {
        id: "open-2",
        ref_kind: "organization",
        ref_id: ORG,
        negocios: [
          { id: LEAD_1, nome: "Empresa Alpha", etapa: "Em negociação" },
          { id: LEAD_2, nome: "Empresa Beta", etapa: "Proposta enviada" },
        ],
      },
      LOJAS,
    );

    const res = await venceReativacoes(client, ORG, new Date("2026-01-02T00:00:00Z"));
    expect(res).toEqual({ vencidas: 1, itensDeCaixa: 0, falhasDeAtividade: 0 });
    expect(insertsInbox).toHaveLength(0);
    expect(updatesInbox).toHaveLength(1);
    expect(updatesInbox[0]?.payload.negocios).toEqual([
      { id: LEAD_1, nome: "Empresa Alpha", etapa: "Em negociação" },
      { id: LEAD_2, nome: "Empresa Beta", etapa: "Proposta enviada" },
      { id: LEAD_3, nome: "Empresa Gama", etapa: "Qualificação" },
    ]);
    expect(String(updatesInbox[0]?.payload.title)).toContain("3 negócios");
  });

  it("negócio sem etapa nomeia só o nome — sem marcador vazando no título", async () => {
    const { client, insertsInbox } = criarAdminMock(
      [proposta(PROP_1, LEAD_1, "Empresa Alpha")],
      null,
      { [LEAD_1]: { nome: "Empresa Alpha", etapa: null } },
    );

    await venceReativacoes(client, ORG, new Date("2026-01-02T00:00:00Z"));
    const aviso = insertsInbox[0]!;
    expect(String(aviso.title)).toBe("Decida sobre «Empresa Alpha» — a sugestão de retomar venceu");
    expect(aviso.negocios).toEqual([{ id: LEAD_1, nome: "Empresa Alpha", etapa: null }]);
  });
});
