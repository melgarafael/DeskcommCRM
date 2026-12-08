/**
 * VÁRIAS CAMPANHAS NO MESMO NÚMERO — #4830, saída 2.
 *
 * ## O pedido
 *
 * Quem usa um número de disparo para dois nichos (um de manhã, outro à tarde)
 * pausa uma campanha e retoma a outra à mão a cada troca. A saída 1 (#4847)
 * deu à campanha uma janela própria; esta fatia tira a recusa ABSOLUTA de
 * segunda campanha no mesmo número: com janelas que não se cruzam, as duas
 * convivem — a que chega entra pausada pela janela e o tick a acorda na vez
 * dela, dividindo o mesmo teto diário do número.
 *
 * ## O que a issue MANTÉM de recusa
 *
 * A trava continua onde ela nasceu (#3102/#3896: ritmo e aquecimento do
 * número): sem janela de um dos lados, ou com janelas que se cruzam no mesmo
 * dia e hora, a segunda campanha é recusada com `prospecting_channel_busy` e o
 * nome de quem ocupa — o mesmo 409, a mesma tela.
 *
 * ## Onde cada prova mora
 *
 * - a RÉGUA é função pura (`decidirCampanhasNoMesmoNumero`, `janelasSeCruzam`):
 *   medida sem banco e sem dublê;
 * - a CONSULTA que alimenta a régua (`decidirEntradaNoCanal`) é medida pelo SQL
 *   que ela emite e pelo que devolve: organização, número, a própria campanha
 *   fora, arquivada fora e a espera-da-janela dentro;
 * - o EFEITO no `start` é medido rodando `activateCampaign` de verdade contra um
 *   cliente `pg` falso: a segunda campanha fica `paused` com
 *   `pausada_pela_janela=true` (não `running`), e a recusa não grava nada.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CampaignConfig } from "@/lib/prospecting/schema";

vi.mock("@/app/api/v1/contacts/_handler", () => ({ createContactHandler: vi.fn() }));
vi.mock("@/app/api/v1/leads/_handler", () => ({ createLeadHandler: vi.fn() }));
vi.mock("@/lib/atendimento/origem", () => ({
  beginServiceAtOrigin: vi.fn(),
  assertServiceBoundarySupabase: vi.fn(),
}));
vi.mock("@/lib/agent-engine/agent/router-config", () => ({ loadActiveRouter: async () => null }));
vi.mock("@/lib/agent-engine/agent/agent-config", () => ({
  loadPublishedAgentConfig: async () => ({ agentId: AGENTE }),
}));

const { activateCampaign } = await import("@/lib/prospecting/store");
const {
  MOTIVO_DA_ESPERA_PELO_NUMERO,
  MOTIVO_DA_PAUSA_PELA_JANELA,
  decidirCampanhasNoMesmoNumero,
  decidirEntradaNoCanal,
  janelasSeCruzam,
} = await import("@/lib/prospecting/janela-da-campanha");
const { ProspectingError } = await import("@/lib/prospecting/provider");

const ORG = "48300000-0000-4000-8000-000000000001";
const OUTRA_ORG = "48300000-0000-4000-8000-000000000099";
const CANAL = "48300000-0000-4000-8000-00000000000a";
const CAMPANHA = "48300000-0000-4000-8000-000000000010";
const VIZINHA = "48300000-0000-4000-8000-000000000011";
const AGENTE = "48300000-0000-4000-8000-000000000020";
const PIPE = "48300000-0000-4000-8000-000000000030";
const ETAPA = "48300000-0000-4000-8000-000000000040";
const ETAPA_QUALIFICADA = "48300000-0000-4000-8000-000000000041";

type JanelaDeTeste = NonNullable<CampaignConfig["janela"]>;

/** O que os testes leem do erro do domínio sem depender do tipo da classe. */
type ErroDeProspeccao = { status: number; codigo: string; detalhes: unknown };

/** Segunda-feira: `getDay` = 1. */
const SEGUNDA = 1;

const MANHA: JanelaDeTeste = { dias: [SEGUNDA], inicio: 8, fim: 12 };
const TARDE: JanelaDeTeste = { dias: [SEGUNDA], inicio: 12, fim: 18 };
const MADRUGADA: JanelaDeTeste = { dias: [SEGUNDA], inicio: 0, fim: 6 };
const SOBREPOSTA: JanelaDeTeste = { dias: [SEGUNDA], inicio: 10, fim: 14 };

function config(janela?: JanelaDeTeste): CampaignConfig {
  return {
    agent_id: AGENTE,
    channel_session_id: CANAL,
    pipeline_id: PIPE,
    stage_id: ETAPA,
    qualified_stage_id: ETAPA_QUALIFICADA,
    instruction: "Apresente o serviço com calma.",
    qualification: "Tem interesse e orçamento.",
    legal_basis_ref: "legítimo interesse",
    daily_limit: 10,
    interval_minutes: 15,
    ofertas: ["site"],
    funnel_entry: "on_start",
    exit_offer: "first_message",
    fonte_da_abordagem: "estrategia",
    ...(janela === undefined ? {} : { janela }),
  };
}

type LinhaOcupante = {
  organization_id: string;
  id: string;
  name: string;
  status: "running" | "paused";
  pausada_pela_janela: boolean;
  config: Record<string, unknown> | null;
};

/** A campanha que já está no número, na forma em que o banco a devolve. */
const ocupante = (
  id: string,
  name: string,
  janela: JanelaDeTeste | null,
  extra: Partial<LinhaOcupante> = {},
): LinhaOcupante => ({
  organization_id: ORG,
  id,
  name,
  status: "running",
  pausada_pela_janela: false,
  config: { channel_session_id: CANAL, ...(janela ? { janela } : {}) },
  ...extra,
});

/**
 * Cliente `pg` falso. A consulta de concorrência é respondida de VERDADE: ele
 * filtra por organização, por número, tira a própria campanha, tira arquivada e
 * inclui a espera-da-janela — é assim que o teste de outra organização mede o
 * que mede. O resto é o mínimo para `activateCampaign` atravessar validação,
 * fila e UPDATE.
 */
function banco(linhas: LinhaOcupante[] = []) {
  const updates: { sql: string; params: unknown[] }[] = [];
  const consultas: { sql: string; params: unknown[] }[] = [];
  const responder = (sql: string, params: unknown[]): unknown[] => {
    if (sql.includes("pg_try_advisory_lock")) return [{ locked: true }];
    if (sql.includes("pg_advisory_unlock")) return [];
    if (sql.includes("from ai_agents a join ai_agent_versions"))
      return [{ tool_ids: ["crm_move_lead_stage"], pipeline_ids: [PIPE] }];
    if (sql.includes("from channel_sessions")) return [{ provider: "waha", status: "WORKING" }];
    if (sql.includes("from crm_stages")) return [{ id: ETAPA }, { id: ETAPA_QUALIFICADA }];
    if (sql.includes("from organizations")) return [{ timezone: "America/Sao_Paulo" }];
    if (sql.startsWith("select id,name,status,config from prospecting_campaigns")) {
      consultas.push({ sql, params });
      const [org, canal, propria] = params as string[];
      return linhas.filter(
        (l) =>
          l.organization_id === org &&
          (l.config?.channel_session_id ?? null) === canal &&
          l.id !== propria &&
          l.config?.arquivada_em === undefined &&
          (l.status === "running" || (l.status === "paused" && l.pausada_pela_janela)),
      );
    }
    if (sql.startsWith("select * from prospecting_campaigns"))
      return [
        {
          id: CAMPANHA,
          name: "Clínicas da tarde",
          status: "draft",
          search_status: "succeeded",
          config: null,
        },
      ];
    return [];
  };
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith("update prospecting_campaigns")) updates.push({ sql, params });
      const rows = responder(sql, params);
      return { rows, rowCount: rows.length };
    },
    release: () => {},
  };
  return {
    client: client as unknown as pg.PoolClient,
    pool: { connect: async () => client } as unknown as pg.Pool,
    updates,
    consultas,
  };
}

beforeEach(() => {
  // Segunda-feira, 15h em São Paulo (18h UTC): dentro da TARDE, fora da MANHÃ e
  // da MADRUGADA. Relógio fixo porque o motivo gravado no cartão depende de a
  // janela estar aberta AGORA.
  vi.useFakeTimers({ now: new Date("2026-12-07T18:00:00.000Z") });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a régua da sobreposição (#4830, saída 2)", () => {
  it("janelas encostadas NÃO se cruzam: uma termina 12h, a outra começa 12h", () => {
    expect(janelasSeCruzam(MANHA, TARDE)).toBe(false);
  });

  it("horas que se sobrepõem no mesmo dia se cruzam (10h às 14h encosta nas duas)", () => {
    expect(janelasSeCruzam(MANHA, SOBREPOSTA)).toBe(true);
    expect(janelasSeCruzam(TARDE, SOBREPOSTA)).toBe(true);
  });

  it("dias diferentes não se cruzam, mesmo com as mesmas horas", () => {
    expect(
      janelasSeCruzam({ dias: [SEGUNDA], inicio: 8, fim: 12 }, { dias: [2], inicio: 8, fim: 12 }),
    ).toBe(false);
  });

  it("sem janela é 'roda sempre': cruza com qualquer outra, inclusive com outra sem janela", () => {
    expect(janelasSeCruzam(null, MANHA)).toBe(true);
    expect(janelasSeCruzam(MANHA, null)).toBe(true);
    expect(janelasSeCruzam(null, null)).toBe(true);
  });

  it("o horário próprio do dia entra na conta (#5716), não só `inicio`/`fim`", () => {
    const sabado = 6;
    const comHorarioProprio: JanelaDeTeste = {
      dias: [sabado],
      inicio: 8,
      fim: 12,
      horario_por_dia: { "6": { inicio: 8, fim: 14 } },
    };
    expect(janelasSeCruzam(comHorarioProprio, { dias: [sabado], inicio: 14, fim: 18 })).toBe(false);
    expect(janelasSeCruzam(comHorarioProprio, { dias: [sabado], inicio: 13, fim: 18 })).toBe(true);
  });
});

describe("quem entra, quem espera e quem é recusado (#4830, saída 2)", () => {
  it("número sem ninguém: livre", () => {
    expect(decidirCampanhasNoMesmoNumero(TARDE, [])).toEqual({ estado: "livre", ocupante: null });
  });

  it("(a) janelas que não se cruzam: a que chega AGUARDA a vez dela, com o nome de quem ocupa", () => {
    expect(
      decidirCampanhasNoMesmoNumero(TARDE, [{ id: VIZINHA, name: "Manhã", janela: MANHA }]),
    ).toEqual({ estado: "aguarda_a_janela", ocupante: { id: VIZINHA, name: "Manhã" } });
  });

  it("(b) janelas que se cruzam: recusa, com o nome de quem ocupa", () => {
    expect(
      decidirCampanhasNoMesmoNumero(SOBREPOSTA, [{ id: VIZINHA, name: "Manhã", janela: MANHA }]),
    ).toEqual({ estado: "ocupado", ocupante: { id: VIZINHA, name: "Manhã" } });
  });

  it("(b) a campanha que entra sem janela é recusada por uma que roda o dia inteiro", () => {
    expect(
      decidirCampanhasNoMesmoNumero(null, [{ id: VIZINHA, name: "Manhã", janela: MANHA }]),
    ).toEqual({ estado: "ocupado", ocupante: { id: VIZINHA, name: "Manhã" } });
  });

  it("(b) e a que roda o dia inteiro recusa uma entrante com janela", () => {
    expect(
      decidirCampanhasNoMesmoNumero(TARDE, [{ id: VIZINHA, name: "Sempre", janela: null }]),
    ).toEqual({ estado: "ocupado", ocupante: { id: VIZINHA, name: "Sempre" } });
  });

  it("com várias no número, UMA sobreposta já recusa — e é ela que vai no nome", () => {
    expect(
      decidirCampanhasNoMesmoNumero(TARDE, [
        { id: VIZINHA, name: "Manhã", janela: MANHA },
        { id: "outra", name: "Meio-dia", janela: SOBREPOSTA },
      ]),
    ).toEqual({ estado: "ocupado", ocupante: { id: "outra", name: "Meio-dia" } });
  });

  it("com várias no número e nenhuma sobreposta, todas convivem", () => {
    expect(
      decidirCampanhasNoMesmoNumero(TARDE, [
        { id: VIZINHA, name: "Manhã", janela: MANHA },
        { id: "outra", name: "Madrugada", janela: MADRUGADA },
      ]),
    ).toEqual({ estado: "aguarda_a_janela", ocupante: { id: VIZINHA, name: "Manhã" } });
  });
});

describe("a consulta que alimenta a régua (#4830, saída 2)", () => {
  it("olha só o número DESTA organização, fora a própria campanha, e inclui quem espera a janela", async () => {
    const { client, consultas } = banco();
    await decidirEntradaNoCanal(client, ORG, CAMPANHA, CANAL, TARDE);
    expect(consultas).toHaveLength(1);
    const { sql, params } = consultas[0]!;
    expect(sql).toMatch(/organization_id=\$1/);
    expect(sql).toMatch(/channel_session_id=\$2/);
    expect(sql).toMatch(/id<>\$3/);
    // A que o tick vai acordar sozinha também disputa a vez.
    expect(sql).toMatch(/pausada_pela_janela/);
    // Arquivada saiu da lista: o tick não a retoma.
    expect(sql).toMatch(/arquivada_em/);
    expect(params).toEqual([ORG, CANAL, CAMPANHA]);
  });

  it("(d) campanha de OUTRA organização não ocupa este número nem tem o nome lido", async () => {
    const { client, consultas } = banco([
      ocupante(VIZINHA, "Clínica da vizinha", MANHA, { organization_id: OUTRA_ORG }),
    ]);
    const decisao = await decidirEntradaNoCanal(client, ORG, CAMPANHA, CANAL, TARDE);
    expect(consultas).toHaveLength(1);
    expect(consultas[0]!.params[0]).toBe(ORG);
    // A vizinha é `running` com janela sobreposta: se ela vazasse para a régua,
    // a decisão seria `ocupado` e o nome dela iria junto na resposta.
    expect(decisao).toEqual({ estado: "livre", ocupante: null });
    expect(JSON.stringify(decisao)).not.toContain("vizinha");
  });

  it("(d) a campanha DESTA organização, no mesmo número, ocupa — e a de outra org não some a dela", async () => {
    const { client } = banco([
      ocupante(VIZINHA, "Clínica da vizinha", MANHA, { organization_id: OUTRA_ORG }),
      ocupante("da-casa", "Clínica da casa", SOBREPOSTA),
    ]);
    expect(await decidirEntradaNoCanal(client, ORG, CAMPANHA, CANAL, TARDE)).toEqual({
      estado: "ocupado",
      ocupante: { id: "da-casa", name: "Clínica da casa" },
    });
  });

  it("campanha sem número não consulta nada", async () => {
    const { client, consultas } = banco();
    expect(await decidirEntradaNoCanal(client, ORG, CAMPANHA, null, null)).toEqual({
      estado: "livre",
      ocupante: null,
    });
    expect(consultas).toHaveLength(0);
  });
});

describe("start com o número compartilhado (#4830, saída 2)", () => {
  it("(a) com janelas que não se cruzam, a segunda campanha INICIA e espera a vez dela", async () => {
    const { pool, updates } = banco([ocupante(VIZINHA, "Clínicas da manhã", MANHA)]);
    await expect(
      activateCampaign(pool, {} as SupabaseClient, ORG, CAMPANHA, config(TARDE)),
    ).resolves.toEqual({
      started: true,
      aguardando_janela: true,
      motivo: MOTIVO_DA_ESPERA_PELO_NUMERO,
    });

    const doQuadro = updates.find((u) => u.sql.includes("status="));
    expect(doQuadro).toBeDefined();
    expect(doQuadro!.sql).toMatch(/status='paused'/);
    expect(doQuadro!.sql).toMatch(/pausada_pela_janela=true/);
    expect(doQuadro!.sql).not.toMatch(/status='running'/);
    // A janela dela já está aberta e o número é da outra: o cartão diz isso.
    expect(doQuadro!.params[4]).toBe(MOTIVO_DA_ESPERA_PELO_NUMERO);
    // A configuração e o número continuam gravados: a campanha está pronta.
    expect(doQuadro!.params[2]).toMatchObject({ channel_session_id: CANAL, janela: TARDE });
    expect(doQuadro!.params[3]).toBe(CANAL);
  });

  it("(a) fora da janela dela, o cartão diz que é o horário — não que o número está ocupado", async () => {
    const { pool, updates } = banco([ocupante(VIZINHA, "Clínicas da manhã", MANHA)]);
    await activateCampaign(pool, {} as SupabaseClient, ORG, CAMPANHA, config(MADRUGADA));
    const doQuadro = updates.find((u) => u.sql.includes("status="));
    expect(doQuadro!.params[4]).toBe(MOTIVO_DA_PAUSA_PELA_JANELA);
  });

  it("(a) a da manhã já pausada pela janela e a da tarde no horário dela: entra andando, sem dizer que o número está em uso", async () => {
    const { pool, updates } = banco([
      ocupante(VIZINHA, "Clínicas da manhã", MANHA, {
        status: "paused",
        pausada_pela_janela: true,
      }),
    ]);
    await expect(
      activateCampaign(pool, {} as SupabaseClient, ORG, CAMPANHA, config(TARDE)),
    ).resolves.toEqual({ started: true });
    const doQuadro = updates.find((u) => u.sql.includes("status="));
    expect(doQuadro!.sql).toMatch(/status='running'/);
    expect(doQuadro!.params).not.toContain(MOTIVO_DA_ESPERA_PELO_NUMERO);
  });

  it("(a) a da manhã pausada e a da tarde FORA do horário dela: espera, com o motivo do horário", async () => {
    const { pool, updates } = banco([
      ocupante(VIZINHA, "Clínicas da manhã", MANHA, {
        status: "paused",
        pausada_pela_janela: true,
      }),
    ]);
    await expect(
      activateCampaign(pool, {} as SupabaseClient, ORG, CAMPANHA, config(MADRUGADA)),
    ).resolves.toEqual({
      started: true,
      aguardando_janela: true,
      motivo: MOTIVO_DA_PAUSA_PELA_JANELA,
    });
    const doQuadro = updates.find((u) => u.sql.includes("status="));
    expect(doQuadro!.sql).toMatch(/status='paused'/);
    expect(doQuadro!.params[4]).toBe(MOTIVO_DA_PAUSA_PELA_JANELA);
  });

  it("(a) a campanha que espera também disputa a vez: duas com a MESMA janela não entram", async () => {
    const { pool } = banco([
      ocupante(VIZINHA, "Clínicas da manhã", MANHA, {
        status: "paused",
        pausada_pela_janela: true,
      }),
    ]);
    await expect(
      activateCampaign(pool, {} as SupabaseClient, ORG, CAMPANHA, config(MANHA)),
    ).rejects.toMatchObject({ status: 409, codigo: "prospecting_channel_busy" });
  });

  it("(b) com janelas que se cruzam, a recusa de sempre continua — e nada é gravado", async () => {
    const { pool, updates } = banco([ocupante(VIZINHA, "Clínicas da manhã", MANHA)]);
    const erro = (await activateCampaign(
      pool,
      {} as SupabaseClient,
      ORG,
      CAMPANHA,
      config(SOBREPOSTA),
    ).catch((e: unknown) => e)) as ErroDeProspeccao;
    expect(erro).toBeInstanceOf(ProspectingError);
    expect(erro.status).toBe(409);
    expect(erro.codigo).toBe("prospecting_channel_busy");
    expect(erro.detalhes).toEqual({
      campaign_id: VIZINHA,
      campaign_name: "Clínicas da manhã",
    });
    expect(updates).toHaveLength(0);
  });

  it("(b) número com campanha SEM janela (roda sempre) continua recusando", async () => {
    const { pool } = banco([ocupante(VIZINHA, "Sempre", null)]);
    await expect(
      activateCampaign(pool, {} as SupabaseClient, ORG, CAMPANHA, config(TARDE)),
    ).rejects.toMatchObject({ status: 409, codigo: "prospecting_channel_busy" });
  });

  it("(b) campanha que entra SEM janela não divide número com quem já roda", async () => {
    const { pool } = banco([ocupante(VIZINHA, "Manhã", MANHA)]);
    await expect(
      activateCampaign(pool, {} as SupabaseClient, ORG, CAMPANHA, config()),
    ).rejects.toMatchObject({ status: 409, codigo: "prospecting_channel_busy" });
  });

  it("número livre: o caminho de sempre continua devolvendo exatamente `{ started: true }`", async () => {
    const { pool, updates } = banco([]);
    await expect(
      activateCampaign(pool, {} as SupabaseClient, ORG, CAMPANHA, config(TARDE)),
    ).resolves.toEqual({ started: true });
    const doQuadro = updates.find((u) => u.sql.includes("status="));
    expect(doQuadro!.sql).toMatch(/status='running'/);
  });
});
