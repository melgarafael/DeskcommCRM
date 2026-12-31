import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";

import { AgentInboxList } from "@/app/app/ai/inbox/_components/AgentInboxList";
import { agruparAvisosPorNegocio, type AvisoDaCentral } from "@/lib/ai/inbox-agrupamento";
import { resolverDestinosDosAvisos } from "@/lib/ai/inbox-destino";
import { resolverNegocioDosAvisos } from "@/lib/ai/inbox-negocio";
import { venceReativacoes } from "@/lib/leads/reactivation";
import { useAgentInbox, useResolveAllInboxItems, useUpdateInboxItem, type AgentInboxItem } from "@/hooks/ai/useAgentInbox";

/**
 * O aviso de negócio parado, do PRODUTOR à TELA (issue #5238, ponto de LGPD).
 *
 * O caminho é o de produção, não uma simulação de cada ponta: o produtor grava
 * em `agent_inbox_items` (banco em memória), a leitura autenticada resolve o
 * negócio e a tela renderiza. Trocar `crm_leads.title` pelo rótulo anônimo é o
 * que a cascata de anonimização faz — e é o que prova que o nome não sobrevive
 * dentro do aviso.
 */

vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/hooks/ai/useAgentInbox", () => ({
  useAgentInbox: vi.fn(),
  useUpdateInboxItem: vi.fn(),
  useResolveAllInboxItems: vi.fn(),
  useDispararAcoesParadas: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useLocaleDeData: () => undefined }));

const ORG_A = "00000000-0000-4000-8000-0000000000a1";
const ORG_B = "00000000-0000-4000-8000-0000000000b1";
const FUNIL = "00000000-0000-4000-8000-0000000000f1";
const LEAD_ALPHA = "00000000-0000-4000-8000-0000000000c1";
const LEAD_BETA = "00000000-0000-4000-8000-0000000000c2";
const PROP_A = "00000000-0000-4000-8000-0000000000d1";
const PROP_B = "00000000-0000-4000-8000-0000000000d2";
const ROTULO_ANONIMO = "Cliente Anonimizado #a1b2c3d4";

interface Negocio {
  id: string;
  organization_id: string;
  title: string;
  pipeline_id: string;
  etapa: string | null;
}

interface Proposta {
  id: string;
  lead_id: string;
  organization_id: string;
  expires_at: string;
  crm_leads: { contact_id: string | null } | null;
}

type LinhaDeAviso = Record<string, unknown> & {
  id: string;
  kind: string;
  title: string;
  ref_kind: string | null;
  ref_id: string | null;
  negocios: unknown;
  negocio_id?: string | null;
};

interface Estado {
  negocios: Negocio[];
  propostas: Proposta[];
  avisos: LinhaDeAviso[];
  aberto: LinhaDeAviso | null;
  /** Toda consulta de `crm_leads` feita pela leitura — prova o escopo da RLS. */
  consultas: Array<{ tabela: string; org?: string; ids?: string[] }>;
}

function banco(): Estado {
  return { negocios: [], propostas: [], avisos: [], aberto: null, consultas: [] };
}

function negocio(id: string, title: string, etapa: string | null = "Em negociação", org = ORG_A): Negocio {
  return { id, organization_id: org, title, pipeline_id: FUNIL, etapa };
}

function proposta(id: string, leadId: string): Proposta {
  return { id, lead_id: leadId, organization_id: ORG_A, expires_at: "2026-01-01T00:00:00Z", crm_leads: { contact_id: null } };
}

/** O produtor do aviso (`venceReativacoes`) — só ele escreve. */
function adminDeTeste(estado: Estado): SupabaseClient {
  return {
    from(tabela: string) {
      if (tabela === "crm_lead_reactivations") {
        return {
          // O `select` embutido `crm_leads(...)` devolve o negócio junto da
          // proposta: é o join que o PostgREST faz no banco.
          select: () => ({
            eq: () => ({
              eq: () => ({
                lt: async () => ({
                  data: estado.propostas.map((p) => ({
                    ...p,
                    crm_leads: {
                      contact_id: null,
                      status: "open",
                      title: estado.negocios.find((n) => n.id === p.lead_id)?.title ?? null,
                    },
                  })),
                  error: null,
                }),
              }),
            }),
          }),
          update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
        };
      }
      if (tabela === "agent_inbox_items") {
        return {
          select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: estado.aberto, error: null }) }) }) }) }),
          insert: (payload: Record<string, unknown>) => {
            const linha = {
              id: `aviso-${estado.avisos.length + 1}`,
              status: "open",
              created_at: "2026-01-02T00:00:00Z",
              ...payload,
            } as unknown as LinhaDeAviso;
            estado.avisos.push(linha);
            estado.aberto = linha;
            return { select: () => ({ maybeSingle: async () => ({ data: { id: linha.id }, error: null }) }) };
          },
          update: (payload: Record<string, unknown>) => ({
            eq: async () => {
              if (estado.aberto) Object.assign(estado.aberto, payload);
              return { error: null };
            },
          }),
        };
      }
      if (tabela === "organizations") {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { locale: "pt-BR" }, error: null }) }) }) };
      }
      // A versão anterior do produtor lia o NOME do negócio aqui; a nova não
      // lê. O dublê serve às duas para que o RED meça a tela, não o mock.
      if (tabela === "crm_leads") {
        return {
          select: () => ({
            eq: (_coluna: string, org: string) => ({
              in: async (_col: string, ids: string[]) => ({
                data: estado.negocios
                  .filter((n) => n.organization_id === org && ids.includes(n.id))
                  .map((n) => ({ id: n.id, title: n.title, crm_stages: n.etapa ? { name: n.etapa } : null })),
                error: null,
              }),
            }),
          }),
        };
      }
      throw new Error(`tabela inesperada no admin: ${tabela}`);
    },
  } as unknown as SupabaseClient;
}

/** A leitura da Central: client autenticado, RLS decidindo o que existe. */
function leitorDeTeste(estado: Estado): SupabaseClient {
  return {
    from(tabela: string) {
      const consulta: { tabela: string; org?: string; ids?: string[] } = { tabela };
      estado.consultas.push(consulta);
      const cadeia = (linhas: () => unknown[]) => {
        const c: Record<string, unknown> = {
          select: () => c,
          eq: (coluna: string, valor: string) => {
            if (coluna === "organization_id") consulta.org = valor;
            return c;
          },
          in: (_coluna: string, ids: string[]) => {
            consulta.ids = ids;
            return c;
          },
          is: () => c,
          order: () => c,
          then: (resolve: (dados: unknown) => unknown) =>
            Promise.resolve({ data: linhas(), error: null }).then(resolve),
        };
        return c;
      };
      if (tabela === "crm_leads") {
        return cadeia(() => {
          const org = consulta.org;
          const ids = consulta.ids ?? [];
          return estado.negocios
            .filter((n) => (!org || n.organization_id === org) && ids.includes(n.id))
            .map((n) => ({ id: n.id, pipeline_id: n.pipeline_id, title: n.title, crm_stages: n.etapa ? { name: n.etapa } : null }));
        });
      }
      if (tabela === "crm_pipelines") {
        return cadeia(() => (consulta.ids ?? []).filter((id) => id === FUNIL).map((id) => ({ id })));
      }
      throw new Error(`tabela inesperada na leitura: ${tabela}`);
    },
  } as unknown as SupabaseClient;
}

/** Grava o aviso pelo PRODUTOR de verdade e devolve a linha gravada. */
async function gravaAviso(estado: Estado): Promise<LinhaDeAviso> {
  const res = await venceReativacoes(adminDeTeste(estado), ORG_A, new Date("2026-01-02T00:00:00Z"));
  expect(res.vencidas).toBeGreaterThan(0);
  const gravado = estado.avisos.at(-1);
  if (!gravado) throw new Error("o produtor não gravou aviso");
  return gravado;
}

/** A leitura da rota: resolve destino, negócio e agrupamento para a tela. */
async function leCentral(estado: Estado, avisos: LinhaDeAviso[]) {
  const comDestino = await resolverDestinosDosAvisos(leitorDeTeste(estado), ORG_A, "agent", avisos);
  return resolverNegocioDosAvisos(leitorDeTeste(estado), ORG_A, comDestino);
}

function mostra(estado: Estado, item: LinhaDeAviso & { destination: AgentInboxItem["destination"] }) {
  vi.mocked(useAgentInbox).mockReturnValue({
    data: { items: [item as unknown as AgentInboxItem], open_count: 1 },
    isLoading: false,
    podeConsultar: true,
  } as ReturnType<typeof useAgentInbox>);
  return render(<AgentInboxList canResolve />);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useUpdateInboxItem).mockReturnValue({ mutate: vi.fn(), isPending: false } as unknown as ReturnType<typeof useUpdateInboxItem>);
  vi.mocked(useResolveAllInboxItems).mockReturnValue({ mutate: vi.fn(), isPending: false } as unknown as ReturnType<typeof useResolveAllInboxItems>);
});

describe("Central: aviso de negócio parado não guarda nome (#5238 — LGPD)", () => {
  it("o aviso gravado tem só o id, e a Central nomeia o negócio ao vivo", async () => {
    const estado = banco();
    estado.negocios = [negocio(LEAD_ALPHA, "Empresa Alpha")];
    estado.propostas = [proposta(PROP_A, LEAD_ALPHA)];

    const gravado = await gravaAviso(estado);
    // (1) NADA de nome no que fica gravado — nem título, nem jsonb.
    expect(JSON.stringify(gravado)).not.toContain("Empresa Alpha");
    expect(gravado.negocios).toEqual([{ id: LEAD_ALPHA }]);

    const [item] = await leCentral(estado, estado.avisos);
    // (2) E a tela continua dizendo QUAL negócio esfriou, agora lido ao vivo.
    const view = mostra(estado, item!);
    expect(screen.getByText("Decida sobre «Empresa Alpha» na etapa «Em negociação» — a sugestão de retomar venceu")).toBeVisible();
    const link = screen.getByRole("link", { name: "Abrir negócio" });
    expect(link).toHaveAttribute("href", `/app/pipelines/${FUNIL}?lead=${LEAD_ALPHA}`);
    view.unmount();
  });

  it("depois da anonimização do titular, o nome original não aparece em lugar nenhum", async () => {
    const estado = banco();
    estado.negocios = [negocio(LEAD_ALPHA, "Empresa Alpha")];
    estado.propostas = [proposta(PROP_A, LEAD_ALPHA)];

    const gravado = await gravaAviso(estado);
    // O aviso nasce enquanto o titular ainda tem nome.
    const [antes] = await leCentral(estado, estado.avisos);
    const viewAntes = mostra(estado, antes!);
    expect(screen.getByText(/Empresa Alpha/)).toBeVisible();
    viewAntes.unmount();

    // É o passo 5 da cascata (`fn_lgpd_cascade_redact_contact`): o título do
    // negócio vira o rótulo. `agent_inbox_items` não é alcançado por ela.
    estado.negocios[0]!.title = ROTULO_ANONIMO;

    const [depois] = await leCentral(estado, estado.avisos);
    const viewDepois = mostra(estado, depois!);
    // O texto que a tela mostra, transcrito na falha: é o vazamento medido.
    expect(screen.queryByText(/Empresa Alpha/)?.textContent ?? null).toBeNull();
    expect(screen.getByText(`Decida sobre «${ROTULO_ANONIMO}» na etapa «Em negociação» — a sugestão de retomar venceu`)).toBeVisible();
    // O que estava gravado continua igual: a cascata não precisou tocar no aviso.
    expect(JSON.stringify(gravado)).not.toContain("Empresa Alpha");
    viewDepois.unmount();
  });

  it("renomear o negócio muda o que a Central mostra sem reescrever o aviso", async () => {
    const estado = banco();
    estado.negocios = [negocio(LEAD_ALPHA, "Empresa Alpha")];
    estado.propostas = [proposta(PROP_A, LEAD_ALPHA)];

    const gravado = await gravaAviso(estado);
    const antes = JSON.stringify(gravado);

    estado.negocios[0]!.title = "Alpha Empreendimentos";
    estado.negocios[0]!.etapa = "Negociação";

    const [item] = await leCentral(estado, estado.avisos);
    const view = mostra(estado, item!);
    expect(screen.getByText("Decida sobre «Alpha Empreendimentos» na etapa «Negociação» — a sugestão de retomar venceu")).toBeVisible();
    expect(JSON.stringify(estado.avisos.at(-1))).toBe(antes);
    view.unmount();
  });

  it("aviso com vários negócios lista cada um com nome ao vivo e link próprio", async () => {
    const estado = banco();
    estado.negocios = [negocio(LEAD_ALPHA, "Empresa Alpha"), negocio(LEAD_BETA, "Empresa Beta", "Proposta enviada")];
    estado.propostas = [proposta(PROP_A, LEAD_ALPHA), proposta(PROP_B, LEAD_BETA)];

    const gravado = await gravaAviso(estado);
    expect(gravado.negocios).toEqual([{ id: LEAD_ALPHA }, { id: LEAD_BETA }]);
    expect(JSON.stringify(gravado)).not.toContain("Empresa");

    const [item] = await leCentral(estado, estado.avisos);
    const view = mostra(estado, item!);
    const lista = screen.getByTestId("aviso-negocios");
    expect(lista).toHaveTextContent("Empresa Alpha");
    expect(lista).toHaveTextContent("Empresa Beta");
    expect(lista.children).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Empresa Alpha" })).toHaveAttribute("href", `/app/pipelines/${FUNIL}?lead=${LEAD_ALPHA}`);
    expect(screen.getByRole("link", { name: "Empresa Beta" })).toHaveAttribute("href", `/app/pipelines/${FUNIL}?lead=${LEAD_BETA}`);
    view.unmount();
  });

  it("org A não resolve o nome do negócio de outra organização (RLS)", async () => {
    const estado = banco();
    estado.negocios = [negocio(LEAD_ALPHA, "Empresa Alpha", "Em negociação", ORG_B)];
    estado.propostas = [proposta(PROP_A, LEAD_ALPHA)];

    await gravaAviso(estado);
    const [item] = await leCentral(estado, estado.avisos);
    // A leitura foi escopada pela organização de quem lê...
    expect(estado.consultas.filter((q) => q.tabela === "crm_leads").every((q) => q.org === ORG_A)).toBe(true);
    // ...e o negócio alheio não volta: sem nome, sem link.
    const view = mostra(estado, item!);
    expect(screen.queryByText(/Empresa Alpha/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Abrir negócio" })).toBeNull();
    expect(item!.title).toBe("Decida sobre um negócio parado — a sugestão de retomar venceu");
    view.unmount();
  });

  it("o agrupamento do #5499 continua: um negócio entra no grupo, o agrupado fica solto", async () => {
    const estado = banco();
    estado.negocios = [negocio(LEAD_ALPHA, "Empresa Alpha"), negocio(LEAD_BETA, "Empresa Beta")];
    estado.propostas = [proposta(PROP_A, LEAD_ALPHA)];

    const deUmNegocio = await gravaAviso(estado);
    // Outra origem do MESMO negócio (o aviso de etapa, por exemplo).
    const outraOrigem = { ...deUmNegocio, id: "aviso-outro", kind: "other" };
    // E o aviso agrupado, que não pertence a negócio nenhum.
    const agrupado: LinhaDeAviso = {
      id: "aviso-agrupado",
      kind: "reactivation_expired",
      severity: "warn",
      status: "open",
      created_at: "2026-01-02T00:00:00Z",
      title: "Decida sobre 2 negócios parados — a sugestão de retomar venceu",
      body: "A sugestão de retomar venceu.",
      ref_kind: "organization",
      ref_id: ORG_A,
      negocios: [{ id: LEAD_ALPHA }, { id: LEAD_BETA }],
    };

    const resolvidos = await resolverNegocioDosAvisos(leitorDeTeste(estado), ORG_A, [deUmNegocio, outraOrigem, agrupado]);
    expect(resolvidos.map((i) => i.negocio_id)).toEqual([LEAD_ALPHA, LEAD_ALPHA, null]);

    const itens = agruparAvisosPorNegocio(resolvidos as unknown as AvisoDaCentral[]);
    // Uma linha de grupo (com as DUAS origens do negócio) e o agrupado solto.
    expect(itens).toHaveLength(2);
    expect(itens[0]?.grupo).toMatchObject({ lead_id: LEAD_ALPHA, total: 2 });
    expect(itens[1]?.grupo).toBeUndefined();
    expect(itens[1]?.id).toBe("aviso-agrupado");
  });

  it("linha antiga, gravada com o nome no jsonb e no título, não exibe o nome guardado", async () => {
    const estado = banco();
    estado.negocios = [negocio(LEAD_ALPHA, ROTULO_ANONIMO)];
    const legado: LinhaDeAviso = {
      id: "aviso-legado",
      kind: "reactivation_expired",
      severity: "warn",
      status: "open",
      created_at: "2026-01-01T00:00:00Z",
      title: "Decida sobre «Empresa Alpha» na etapa «Em negociação» — a sugestão de retomar venceu",
      body: "A sugestão de retomar venceu.",
      ref_kind: "lead",
      ref_id: LEAD_ALPHA,
      negocios: [{ id: LEAD_ALPHA, nome: "Empresa Alpha", etapa: "Em negociação" }],
    };

    const [item] = await leCentral(estado, [legado]);
    const view = mostra(estado, item!);
    // DECIDIDO: a linha antiga é sanitizada na leitura — o nome guardado não
    // volta ao browser, e o que aparece é o nome VIVO (aqui, o rótulo anônimo).
    expect(screen.queryByText(/Empresa Alpha/)).toBeNull();
    expect(screen.getByText(`Decida sobre «${ROTULO_ANONIMO}» na etapa «Em negociação» — a sugestão de retomar venceu`)).toBeVisible();
    expect(JSON.stringify(item)).not.toContain("Empresa Alpha");
    view.unmount();
  });
});
