import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { encerraPropostaDeReativacao, venceReativacoes } from "./reactivation";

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
    status: string | null;
    lost_reason?: string | null;
    nao_comercial_em?: string | null;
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

function proposta(
  id: string,
  leadId: string,
  titulo: string,
  status: string | null = "open",
  lostReason: string | null = null,
): PropostaMock {
  return {
    id,
    lead_id: leadId,
    organization_id: ORG,
    expires_at: "2026-01-01T00:00:00Z",
    crm_leads: { title: titulo, contact_id: null, status, lost_reason: lostReason },
  };
}

function criarAdminMock(
  propostas: PropostaMock[],
  jaAberto: AvisoAbertoMock | null = null,
  lojas: Record<string, LojaMock> = {},
) {
  const insertsInbox: Array<Record<string, unknown>> = [];
  const updatesInbox: Array<{ id: string; payload: Record<string, unknown> }> = [];
  /** Toda atualização sobre a própria proposta: status e data da decisão. */
  const updatesPropostas: Array<{ id: string; payload: Record<string, unknown> }> = [];
  /** Colunas pedidas na leitura das propostas vencidas. */
  const selectsPropostas: string[] = [];
  /** Toda vez que o código pediu `crm_leads`: o produtor não deve pedir. */
  const consultasCrmLeads: string[] = [];
  const client = {
    from(tabela: string) {
      if (tabela === "crm_lead_reactivations") {
        return {
          select: (colunas?: string) => {
            selectsPropostas.push(String(colunas ?? ""));
            return {
              eq: () => ({
                eq: () => ({
                  lt: async () => ({ data: propostas, error: null }),
                }),
              }),
            };
          },
          update: (payload: Record<string, unknown>) => ({
            eq: (_col: string, id: string) => ({
              eq: async () => {
                updatesPropostas.push({ id, payload });
                return { error: null };
              },
            }),
          }),
        };
      }
      if (tabela === "crm_leads") {
        return {
          select: (colunas?: string) => {
            consultasCrmLeads.push(String(colunas ?? ""));
            return {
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
            };
          },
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

  return { client, insertsInbox, updatesInbox, updatesPropostas, selectsPropostas, consultasCrmLeads };
}

const LOJAS: Record<string, LojaMock> = {
  [LEAD_1]: { nome: "Empresa Alpha", etapa: "Em negociação" },
  [LEAD_2]: { nome: "Empresa Beta", etapa: "Proposta enviada" },
  [LEAD_3]: { nome: "Empresa Gama", etapa: "Qualificação" },
};

describe("venceReativacoes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("para 1 negócio parado, o aviso guarda SÓ o id — o nome é resolvido na leitura", async () => {
    const { client, insertsInbox, consultasCrmLeads } = criarAdminMock(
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
    // O TÍTULO gravado NÃO carrega o nome: nome e etapa nascem na leitura da
    // Central (#5238) — jsonb gravado sobrevive à anonimização do titular.
    expect(String(aviso.title)).toBe("Decida sobre um negócio parado — a sugestão de retomar venceu");
    // A identidade vai ESTRUTURADA, mas só pelo id — é dele que nasce o link.
    expect(aviso.negocios).toEqual([{ id: LEAD_1 }]);
    // Nem o corpo, nem o título, nem a lista guardam o nome.
    expect(String(aviso.body)).not.toContain("Empresa Alpha");
    // E o produtor nem LÊ o título do negócio: o dado pessoal não passa por aqui.
    expect(consultasCrmLeads).toEqual([]);
  });

  it("para 3 negócios parados, a lista guarda os 3 ids e mantém o lote único", async () => {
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
    // Cada negócio com o SEU id — sem perder nenhum no caminho e sem nome.
    expect(aviso.negocios).toEqual([{ id: LEAD_1 }, { id: LEAD_2 }, { id: LEAD_3 }]);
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
        negocios: [{ id: LEAD_1 }, { id: LEAD_2 }],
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
    // A linha aberta é de antes da troca: trazia nome. Ele é DESCARTADO — o
    // aviso reescrito guarda só ids, sem herdar o nome antigo.
    expect(updatesInbox[0]?.payload.negocios).toEqual([
      { id: LEAD_1 },
      { id: LEAD_2 },
      { id: LEAD_3 },
    ]);
    expect(String(updatesInbox[0]?.payload.title)).toContain("3 negócios");
  });

  it("aviso de 1 negócio sem etapa não vaza marcador nem nome no título", async () => {
    const { client, insertsInbox } = criarAdminMock(
      [proposta(PROP_1, LEAD_1, "Empresa Alpha")],
      null,
      { [LEAD_1]: { nome: "Empresa Alpha", etapa: null } },
    );

    await venceReativacoes(client, ORG, new Date("2026-01-02T00:00:00Z"));
    const aviso = insertsInbox[0]!;
    expect(String(aviso.title)).toBe("Decida sobre um negócio parado — a sugestão de retomar venceu");
    expect(aviso.negocios).toEqual([{ id: LEAD_1 }]);
  });

  it("proposta vencida de negócio aberto: emite reactivation_expired e abre o item na Central", async () => {
    const emitMock = vi.mocked(emitLeadActivity);
    const { client, insertsInbox, updatesPropostas, selectsPropostas } = criarAdminMock(
      [proposta(PROP_1, LEAD_1, "Empresa Alpha", "open")],
      null,
      LOJAS,
    );

    const res = await venceReativacoes(client, ORG, new Date("2026-01-02T00:00:00Z"));
    expect(res).toEqual({ vencidas: 1, itensDeCaixa: 1, falhasDeAtividade: 0 });
    // O select traz o `status` do negócio: é dele que sai a cerca de "só aberto".
    expect(selectsPropostas[0]).toContain("crm_leads(contact_id, status, nao_comercial_em)");
    expect(updatesPropostas).toEqual([
      {
        id: PROP_1,
        payload: { status: "expired", decided_at: "2026-01-02T00:00:00.000Z" },
      },
    ]);
    expect(insertsInbox).toHaveLength(1);
    expect(insertsInbox[0]).toMatchObject({
      kind: "reactivation_expired",
      negocios: [{ id: LEAD_1 }],
    });
    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock.mock.calls[0]?.[1]).toMatchObject({
      leadId: LEAD_1,
      type: "reactivation_expired",
    });
  });

  it.each(["lost", "won"])(
    "proposta vencida de negócio %s é encerrada sem item de caixa, mas a timeline registra o vencimento",
    async (status) => {
      const emitMock = vi.mocked(emitLeadActivity);
      const { client, insertsInbox, updatesPropostas } = criarAdminMock(
        [proposta(PROP_1, LEAD_1, "Empresa Alpha", status)],
        null,
        LOJAS,
      );

      const res = await venceReativacoes(client, ORG, new Date("2026-01-02T00:00:00Z"));
      expect(res).toEqual({ vencidas: 1, itensDeCaixa: 0, falhasDeAtividade: 0 });
      expect(updatesPropostas).toEqual([
        {
          id: PROP_1,
          payload: { status: "expired", decided_at: "2026-01-02T00:00:00.000Z" },
        },
      ]);
      expect(insertsInbox).toHaveLength(0);
      expect(emitMock).toHaveBeenCalledTimes(1);
      expect(emitMock.mock.calls[0]?.[1]).toMatchObject({
        leadId: LEAD_1,
        type: "reactivation_expired",
      });
    },
  );

  it("proposta vencida de negócio transferido entre funis (moved_to_another_pipeline) é encerrada sem item, mas com a linha na timeline", async () => {
    const emitMock = vi.mocked(emitLeadActivity);
    const { client, insertsInbox, updatesPropostas } = criarAdminMock(
      [proposta(PROP_1, LEAD_1, "Empresa Alpha", "lost", "moved_to_another_pipeline")],
      null,
      LOJAS,
    );

    const res = await venceReativacoes(client, ORG, new Date("2026-01-02T00:00:00Z"));
    expect(res).toEqual({ vencidas: 1, itensDeCaixa: 0, falhasDeAtividade: 0 });
    expect(updatesPropostas).toEqual([
      {
        id: PROP_1,
        payload: { status: "expired", decided_at: "2026-01-02T00:00:00.000Z" },
      },
    ]);
    expect(insertsInbox).toHaveLength(0);
    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock.mock.calls[0]?.[1]).toMatchObject({
      leadId: LEAD_1,
      type: "reactivation_expired",
    });
  });

  it("lote misto: só o negócio aberto entra no aviso; a timeline registra o vencimento dos dois", async () => {
    const emitMock = vi.mocked(emitLeadActivity);
    const { client, insertsInbox, updatesPropostas } = criarAdminMock(
      [
        proposta(PROP_1, LEAD_1, "Empresa Alpha", "open"),
        proposta(PROP_2, LEAD_2, "Empresa Beta", "lost", "moved_to_another_pipeline"),
      ],
      null,
      LOJAS,
    );

    const res = await venceReativacoes(client, ORG, new Date("2026-01-02T00:00:00Z"));
    expect(res).toEqual({ vencidas: 2, itensDeCaixa: 1, falhasDeAtividade: 0 });
    expect(updatesPropostas).toHaveLength(2);
    expect(updatesPropostas.map((u) => u.id)).toEqual([PROP_1, PROP_2]);
    expect(insertsInbox).toHaveLength(1);
    expect(insertsInbox[0]).toMatchObject({
      kind: "reactivation_expired",
      ref_kind: "lead",
      ref_id: LEAD_1,
      negocios: [{ id: LEAD_1 }],
    });
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(emitMock.mock.calls.map((c) => c[1])).toEqual([
      expect.objectContaining({ leadId: LEAD_1, type: "reactivation_expired" }),
      expect.objectContaining({ leadId: LEAD_2, type: "reactivation_expired" }),
    ]);
  });

  it("negócio aberto mas não comercial (#4191): vence sem entrar no aviso, com a linha na timeline", async () => {
    const golpe = proposta(PROP_2, LEAD_2, "Empresa Beta", "open");
    golpe.crm_leads!.nao_comercial_em = "2025-12-20T10:00:00.000Z";
    const { client, insertsInbox } = criarAdminMock(
      [proposta(PROP_1, LEAD_1, "Empresa Alpha", "open"), golpe],
      null,
      LOJAS,
    );

    const res = await venceReativacoes(client, ORG, new Date("2026-01-02T00:00:00Z"));
    expect(res).toEqual({ vencidas: 2, itensDeCaixa: 1, falhasDeAtividade: 0 });
    expect(insertsInbox).toHaveLength(1);
    expect(insertsInbox[0]).toMatchObject({ ref_id: LEAD_1, negocios: [{ id: LEAD_1 }] });
    expect(vi.mocked(emitLeadActivity)).toHaveBeenCalledTimes(2);
  });
});

// ── A PROPOSTA VIVA ENCERRA PELO MOVIMENTO DO NEGÓCIO (#6517) ────────────────
//
// O vencimento já não alarma sobre negócio fechado; esta cerca é a outra ponta:
// quando o negócio volta a andar (`lead_reactivated`) ou é fechado, a proposta
// `pending` é encerrada NA HORA — some do card e não chega a vencer.
describe("encerraPropostaDeReativacao", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("encerra a proposta viva do negócio — sem item na Central e sem outra linha na timeline", async () => {
    const emitMock = vi.mocked(emitLeadActivity);
    const updates: Array<{ payload: Record<string, unknown>; filtros: Array<[string, unknown]> }> =
      [];
    const inseriu: string[] = [];
    const client = {
      from(tabela: string) {
        if (tabela === "crm_lead_reactivations") {
          return {
            update: (payload: Record<string, unknown>) => {
              const filtros: Array<[string, unknown]> = [];
              const builder = {
                eq: (coluna: string, valor: unknown) => {
                  filtros.push([coluna, valor]);
                  return builder;
                },
                select: async (_colunas: string) => {
                  updates.push({ payload, filtros });
                  return { data: [{ id: PROP_1 }], error: null };
                },
              };
              return builder;
            },
          };
        }
        inseriu.push(tabela);
        throw new Error(`Tabela inesperada no mock: ${tabela}`);
      },
    } as unknown as SupabaseClient;

    const encerrou = await encerraPropostaDeReativacao(client, {
      organizationId: ORG,
      leadId: LEAD_1,
      now: new Date("2026-01-02T00:00:00Z"),
    });

    expect(encerrou).toBe(true);
    // `expired` é o status de encerramento que o CHECK da tabela já aceita;
    // `decided_at` é obrigatório para qualquer status não-pendente.
    expect(updates).toEqual([
      {
        payload: { status: "expired", decided_at: "2026-01-02T00:00:00.000Z" },
        filtros: [
          ["organization_id", ORG],
          ["lead_id", LEAD_1],
          ["status", "pending"],
        ],
      },
    ]);
    // O movimento que encerra a proposta já tem a SUA linha (lead_reactivated ou
    // demand_closed): encerrar não emite atividade nem abre item de caixa.
    expect(emitMock).not.toHaveBeenCalled();
    expect(inseriu).toEqual([]);
  });

  it("não devolve true quando não havia proposta viva para encerrar", async () => {
    const client = {
      from() {
        const builder = {
          update: () => builder,
          eq: () => builder,
          select: async () => ({ data: [], error: null }),
        };
        return builder;
      },
    } as unknown as SupabaseClient;

    const encerrou = await encerraPropostaDeReativacao(client, {
      organizationId: ORG,
      leadId: LEAD_1,
      now: new Date("2026-01-02T00:00:00Z"),
    });

    expect(encerrou).toBe(false);
  });
});
