/**
 * `crm_list_stages` devolve `fluxos` — os fluxos de follow-up que entrar na
 * etapa arma, na mesma forma do REST (`[{ id, name, sem_agente }]`), calculados
 * pelas MESMAS funções de `lib/followup/fluxos-da-etapa.ts`.
 *
 * Três casos (issue #6436):
 *  - fluxo ativo na etapa aparece;
 *  - fluxo em rascunho NÃO aparece (o motor não o arma);
 *  - quando a leitura dos fluxos falha, o campo fica AUSENTE (não vazio), para
 *    quem chama distinguir "nenhum fluxo" de "não carregou".
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));

import { crmListStages } from "@/lib/mcp/tools/operacao";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalog";
import {
  ORG_ID,
  PIPE,
  funil,
  grafoDeFluxo,
  makeDb,
  type Registro,
} from "@/tests/helpers/stages-db-double";

const ETAPA_COM_FLUXO = "e2000000-0000-4000-8000-000000000002";
const ETAPA_SEM_FLUXO = "e1000000-0000-4000-8000-000000000001";
const FLUXO_ATIVO = "f0000000-0000-4000-8000-000000000001";
const FLUXO_RASCUNHO = "f0000000-0000-4000-8000-000000000002";
const VERSAO_ATIVA = "a0000000-0000-4000-8000-000000000001";

function ctx(db: Registro) {
  return {
    supabase: db.client,
    organizationId: ORG_ID,
    requestId: "req-6436",
  } as never;
}

function dbComFluxos(): Registro {
  return makeDb({
    stages: funil().map((e) => {
      if (e.id === "e2") return { ...e, id: ETAPA_COM_FLUXO };
      if (e.id === "e1") return { ...e, id: ETAPA_SEM_FLUXO };
      return e;
    }),
    pointers: [
      {
        id: FLUXO_ATIVO,
        organization_id: ORG_ID,
        name: "Retomada da proposta",
        status: "active",
        active_version_id: VERSAO_ATIVA,
        trigger_config: {
          kind: "stage_change",
          params: { stage_id: ETAPA_COM_FLUXO },
        },
        surface: null,
      },
      {
        id: FLUXO_RASCUNHO,
        organization_id: ORG_ID,
        name: "Fluxo ainda em rascunho",
        status: "draft",
        active_version_id: null,
        trigger_config: {
          kind: "stage_change",
          params: { stage_id: ETAPA_COM_FLUXO },
        },
        surface: null,
      },
    ],
    flowVersions: [
      {
        id: VERSAO_ATIVA,
        organization_id: ORG_ID,
        graph: grafoDeFluxo({ gatilho: true, pedeIA: false }),
      },
    ],
  });
}

interface EtapaComFluxos {
  id: string;
  fluxos?: Array<{ id: string; name: string; sem_agente: boolean }>;
}

async function listar(db: Registro): Promise<EtapaComFluxos[]> {
  const saida = (await crmListStages.handler(
    { pipeline_id: PIPE },
    ctx(db),
  )) as { etapas: EtapaComFluxos[] };
  return saida.etapas;
}

describe("#6436 — crm_list_stages devolve os fluxos de follow-up por etapa", () => {
  it("fluxo ativo aparece na etapa e fluxo em rascunho fica de fora", async () => {
    const etapas = await listar(dbComFluxos());

    const comFluxo = etapas.find((e) => e.id === ETAPA_COM_FLUXO);
    expect(comFluxo?.fluxos).toEqual([
      { id: FLUXO_ATIVO, name: "Retomada da proposta", sem_agente: false },
    ]);
    expect(comFluxo?.fluxos?.map((f) => f.id)).not.toContain(FLUXO_RASCUNHO);

    // Etapa sem fluxo devolve lista vazia — distinta do campo ausente da falha.
    const semFluxo = etapas.find((e) => e.id === ETAPA_SEM_FLUXO);
    expect(semFluxo?.fluxos).toEqual([]);
  });

  it("quando a leitura dos fluxos falha, o campo fica AUSENTE em todas as etapas", async () => {
    // Controle: com a leitura funcionando, o campo existe (senão "ausente"
    // passaria também numa implementação que nunca anexa nada).
    const comLeitura = await listar(dbComFluxos());
    expect(
      comLeitura.find((e) => e.id === ETAPA_COM_FLUXO)?.fluxos,
    ).toHaveLength(1);

    const db = makeDb({
      stages: funil(),
      readError: (tabela) =>
        tabela === "followup_flow_pointers"
          ? { code: "XX000", message: "falha simulada na leitura dos fluxos" }
          : null,
    });

    const etapas = await listar(db);

    expect(etapas.length).toBeGreaterThan(0);
    for (const etapa of etapas) {
      expect(Object.prototype.hasOwnProperty.call(etapa, "fluxos")).toBe(false);
    }
  });

  it("mantém a ferramenta como leitura com escopo mcp:read e anuncia os fluxos", () => {
    expect(crmListStages.category).toBe("read");
    expect(crmListStages.requiresScope).toBe("mcp:read");
    expect(crmListStages.description).toContain("fluxos");
    expect(crmListStages.description).toContain("sem_agente");
    expect(crmListStages.description).toContain("ausente se a leitura falhou");

    const noCatalogo = TOOL_CATALOG.find((t) => t.name === "crm_list_stages");
    expect(noCatalogo?.explicacao).toContain("fluxos de follow-up");
  });
});
