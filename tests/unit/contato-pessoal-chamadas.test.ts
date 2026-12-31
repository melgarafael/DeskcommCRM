// @vitest-environment node
/**
 * AS TRÊS LEITURAS QUE ESCONDEM O PESSOAL FALAM A MESMA LÍNGUA (#6013).
 *
 * Histórico de chamadas (`GET /api/v1/calls`), histórico de voz
 * (`GET /api/v1/voice/calls/history`) e lista/contagem de negócios
 * (`listLeadsHandler`/`countLeadsHandler`, consertados no #6012) excluíam
 * contato pessoal com `contact_id not in (<pessoais>)`. Em SQL,
 * `NULL NOT IN (...)` avalia para NULL — então a linha SEM contato (chamada de
 * número que ainda não virou contato, negócio sem contato) sumia junto, a
 * partir do primeiro contato pessoal da organização.
 *
 * Com a migration 9765 o corte passou a ser o campo calculado
 * `contato_pessoal` (coalesce false na linha sem contato) aplicado como
 * `.eq("contato_pessoal", false)` direto na consulta — sem lista de ids na
 * URL, sem `.limit(500)`. O dublê abaixo aplica o eq sobre a chave
 * `contato_pessoal` de cada linha, com a mesma semântica do campo calculado:
 * linha sem contato carrega `contato_pessoal: false` e sobrevive; a pessoal
 * carrega `true` e cai. Um dublê que só guardasse a string ficaria verde com
 * o filtro ausente no lugar — por isso o eq filtra de verdade e os casos
 * abaixo provam a partição.
 *
 * ─── SABOTAGEM (prova no CI) ───────────────────────────────────────────────
 * - Voltar qualquer um dos três para não emitir `.eq("contato_pessoal", false)`:
 *   os casos "pessoal some" caem naquele lugar (a linha `contato_pessoal:
 *   true` passa pelo dublê).
 * - Deixar os três divergentes (um com o eq, outro sem): o caso de
 *   concordância cai mesmo com os três "verdes" isoladamente.
 * Linha para reverter: `app/api/v1/calls/route.ts`,
 * `app/api/v1/voice/calls/history/route.ts`, `app/api/v1/leads/_handler.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { createClient } from "@/lib/supabase/server";
import { countLeadsHandler, listLeadsHandler } from "@/app/api/v1/leads/_handler";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn(), orgAtivaDaApi: vi.fn() }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const ORG = "11111111-1111-4111-8111-111111111111";
const USUARIO = "99999999-9999-4999-8999-999999999999";
const PESSOAL = "33333333-3333-4333-8333-333333333333";
const PESSOAL_2 = "33333333-3333-4333-8333-333333333334";
const NORMAL = "44444444-4444-4444-8444-444444444444";

type Linha = Record<string, unknown>;
type FiltroEq = { tabela: string; coluna: string; valor: unknown };

/**
 * `from(tabela)` com o MÍNIMO que as três leituras usam, aplicando os filtros
 * como o PostgREST/Postgres aplicam. O corte de pessoal é o eq
 * `contato_pessoal = false` sobre o campo calculado: o dublê filtra pela
 * chave da linha, então a fixture tem que declarar `contato_pessoal` em cada
 * linha (a linha sem contato vem `false` pelo coalesce da migration).
 */
function bancoFalso(opcoes: { chamadas: Linha[]; leads: Linha[] }) {
  const filtrosEq: FiltroEq[] = [];

  function cadeia(tabela: string, dados: Linha[]) {
    let atuais = [...dados];
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (col: string, val: unknown) => {
        filtrosEq.push({ tabela, coluna: col, valor: val });
        atuais = atuais.filter((r) => r[col] === val);
        return q;
      },
      or: (expr: string) => {
        const motivo = expr.match(/^lost_reason\.is\.null,lost_reason\.neq\.(.+)$/)?.[1];
        if (!motivo) throw new Error(`Filtro inesperado: ${expr}`);
        atuais = atuais.filter((r) => r.lost_reason !== motivo);
        return q;
      },
      in: () => q,
      is: () => q,
      order: () => q,
      limit: (n: number) => {
        atuais = atuais.slice(0, n);
        return q;
      },
      range: () => q,
      then: (ok: (v: unknown) => unknown) =>
        Promise.resolve({ data: atuais, count: atuais.length, error: null }).then(ok),
    };
    return q;
  }

  return {
    cliente: {
      from(tabela: string) {
        return {
          // Devolve `data` e `count` juntos: a lista lê `data`, a contagem
          // (`head: true`) lê `count` — e a linha nula do PostgREST não existe
          // aqui porque o que se mede é QUAIS linhas passam pelos filtros.
          select: () =>
            cadeia(tabela, tabela === "voice_calls" ? opcoes.chamadas : opcoes.leads),
        };
      },
    } as never,
    filtrosEq: () => [...filtrosEq],
    filtrosPessoal: () => filtrosEq.filter((f) => f.coluna === "contato_pessoal"),
  };
}

/**
 * Fixture com a semântica do campo calculado 9765:
 * - linha sem contact_id → `contato_pessoal: false` (coalesce preserva);
 * - contact de pessoa marcada pessoal → `contato_pessoal: true`;
 * - contact normal → `contato_pessoal: false`.
 */
const CHAMADAS: Linha[] = [
  {
    id: "c-sem-contato",
    organization_id: ORG,
    provider: "sip",
    contact_id: null,
    contato_pessoal: false,
    direction: "inbound",
    peer_phone: "+5511900000013",
    status: "ended",
    end_reason: null,
    started_at: "2026-12-11T12:00:00.000Z",
  },
  {
    id: "c-de-pessoal",
    organization_id: ORG,
    provider: "sip",
    contact_id: PESSOAL,
    contato_pessoal: true,
    direction: "inbound",
    peer_phone: "+5511900000014",
    status: "ended",
    end_reason: null,
    started_at: "2026-12-11T12:01:00.000Z",
  },
  {
    id: "c-de-normal",
    organization_id: ORG,
    provider: "sip",
    contact_id: NORMAL,
    contato_pessoal: false,
    direction: "inbound",
    peer_phone: "+5511900000015",
    status: "ended",
    end_reason: null,
    started_at: "2026-12-11T12:02:00.000Z",
  },
];

const LEADS: Linha[] = [
  {
    id: "l-sem-contato",
    organization_id: ORG,
    contact_id: null,
    contato_pessoal: false,
    status: "open",
    created_at: "2026-12-11T12:00:00.000Z",
  },
  {
    id: "l-de-pessoal",
    organization_id: ORG,
    contact_id: PESSOAL,
    contato_pessoal: true,
    status: "open",
    created_at: "2026-12-11T12:01:00.000Z",
  },
  {
    id: "l-de-normal",
    organization_id: ORG,
    contact_id: NORMAL,
    contato_pessoal: false,
    status: "open",
    created_at: "2026-12-11T12:02:00.000Z",
  },
];

function ctx() {
  return {
    organization_id: ORG,
    actor: { type: "user", id: USUARIO },
    requestId: "req-6013",
  } as never;
}

async function lerChamadas(banco: ReturnType<typeof bancoFalso>): Promise<string[]> {
  vi.mocked(resolveAuthDual).mockResolvedValue({
    ok: true,
    supabase: banco.cliente,
    organizationId: ORG,
    user: { id: USUARIO, idioma: "pt-BR" },
    role: "manager",
  } as never);
  const { GET } = await import("@/app/api/v1/calls/route");
  const res = await GET(new Request("http://x/api/v1/calls") as never);
  expect(res.status).toBe(200);
  const corpo = (await res.json()) as { data: Array<{ id: string }> };
  return corpo.data.map((c) => c.id).sort();
}

async function lerHistorico(banco: ReturnType<typeof bancoFalso>): Promise<string[]> {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USUARIO, idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent" },
  } as never);
  vi.mocked(createClient).mockResolvedValue(banco.cliente as never);
  const { GET } = await import("@/app/api/v1/voice/calls/history/route");
  const res = await GET(new Request("http://x/api/v1/voice/calls/history") as never);
  expect(res.status).toBe(200);
  const corpo = (await res.json()) as { data: Array<{ id: string }> };
  return corpo.data.map((c) => c.id).sort();
}

async function lerNegocios(banco: ReturnType<typeof bancoFalso>) {
  const lista = await listLeadsHandler(banco.cliente, ctx(), {});
  const contagem = await countLeadsHandler(banco.cliente, ctx(), {});
  return { ids: lista.leads.map((l) => String(l.id)).sort(), total: contagem.total };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("com 1 contato pessoal, a chamada SEM contato continua no histórico", () => {
  it("GET /api/v1/calls: sem-contato e normal aparecem; o de pessoal não", async () => {
    const banco = bancoFalso({ chamadas: CHAMADAS, leads: LEADS });
    expect(await lerChamadas(banco)).toEqual(["c-de-normal", "c-sem-contato"]);
    expect(banco.filtrosPessoal()).toContainEqual({
      tabela: "voice_calls",
      coluna: "contato_pessoal",
      valor: false,
    });
  });

  it("GET /api/v1/voice/calls/history: o MESMO conjunto da rota de chamadas", async () => {
    const banco = bancoFalso({ chamadas: CHAMADAS, leads: LEADS });
    expect(await lerHistorico(banco)).toEqual(["c-de-normal", "c-sem-contato"]);
    expect(banco.filtrosPessoal()).toContainEqual({
      tabela: "voice_calls",
      coluna: "contato_pessoal",
      valor: false,
    });
  });

  it("negócios (#6012, agora pela régua única): mesma regra — pessoal some, sem-contato fica", async () => {
    const banco = bancoFalso({ chamadas: CHAMADAS, leads: LEADS });
    expect(await lerNegocios(banco)).toEqual({
      ids: ["l-de-normal", "l-sem-contato"],
      total: 2,
    });
    // lista e contagem emitam o mesmo corte. `countLeadsHandler` sem status
    // corre 4 contagens (total + open/won/lost) + 1 da lista = 5 eqs.
    const cortes = banco.filtrosPessoal();
    expect(cortes.filter((f) => f.tabela === "crm_leads")).toHaveLength(5);
    expect(cortes.every((f) => f.valor === false)).toBe(true);
  });

  it("as TRÊS leituras concordam no mesmo conjunto (pessoal fora, nulo dentro)", async () => {
    const chamadas = await lerChamadas(bancoFalso({ chamadas: CHAMADAS, leads: LEADS }));
    const historico = await lerHistorico(bancoFalso({ chamadas: CHAMADAS, leads: LEADS }));
    const negocios = await lerNegocios(bancoFalso({ chamadas: CHAMADAS, leads: LEADS }));
    // Mesma partição do fixture: {sem contato, normal} dentro; {pessoal} fora.
    expect(chamadas).toEqual(historico);
    expect(chamadas).toEqual(["c-de-normal", "c-sem-contato"]);
    expect(negocios.ids).toEqual(["l-de-normal", "l-sem-contato"]);
  });
});

describe("com VÁRIOS pessoais, todos somem e o sem-contato fica", () => {
  const chamadas = [
    ...CHAMADAS,
    {
      id: "c-de-pessoal-2",
      organization_id: ORG,
      provider: "sip",
      contact_id: PESSOAL_2,
      contato_pessoal: true,
      direction: "inbound",
      peer_phone: "+5511900000016",
      status: "ended",
      end_reason: null,
      started_at: "2026-12-11T12:03:00.000Z",
    },
  ];
  const leads = [
    ...LEADS,
    {
      id: "l-de-pessoal-2",
      organization_id: ORG,
      contact_id: PESSOAL_2,
      contato_pessoal: true,
      status: "open",
      created_at: "2026-12-11T12:03:00.000Z",
    },
  ];

  it("calls, histórico e negócios continuam concordando", async () => {
    expect(await lerChamadas(bancoFalso({ chamadas, leads }))).toEqual([
      "c-de-normal",
      "c-sem-contato",
    ]);
    expect(await lerHistorico(bancoFalso({ chamadas, leads }))).toEqual([
      "c-de-normal",
      "c-sem-contato",
    ]);
    expect(await lerNegocios(bancoFalso({ chamadas, leads }))).toEqual({
      ids: ["l-de-normal", "l-sem-contato"],
      total: 2,
    });
  });
});

describe("organização SEM contato pessoal: resultado idêntico ao de hoje", () => {
  // Mesmas linhas, mas nenhuma delas marcada pessoal no campo calculado.
  const chamadasSemPessoal = CHAMADAS.map((r) => ({ ...r, contato_pessoal: false }));
  const leadsSemPessoal = LEADS.map((r) => ({ ...r, contato_pessoal: false }));

  it("as três devolvem tudo e continuam emitindo o eq contato_pessoal=false", async () => {
    // Com o campo calculado o corte é sempre aplicado (é barato e empurra o
    // predicado para o banco); o que muda é que nenhuma linha é excluída
    // quando não há pessoal. A afirmação antiga de "não emitir filtro" não
    // existe mais no contrato.
    const bancoChamadas = bancoFalso({ chamadas: chamadasSemPessoal, leads: leadsSemPessoal });
    expect(await lerChamadas(bancoChamadas)).toEqual([
      "c-de-normal",
      "c-de-pessoal",
      "c-sem-contato",
    ]);
    expect(bancoChamadas.filtrosPessoal()).toEqual([
      { tabela: "voice_calls", coluna: "contato_pessoal", valor: false },
    ]);

    const bancoHistorico = bancoFalso({ chamadas: chamadasSemPessoal, leads: leadsSemPessoal });
    expect(await lerHistorico(bancoHistorico)).toEqual([
      "c-de-normal",
      "c-de-pessoal",
      "c-sem-contato",
    ]);
    expect(bancoHistorico.filtrosPessoal()).toEqual([
      { tabela: "voice_calls", coluna: "contato_pessoal", valor: false },
    ]);

    const bancoLeads = bancoFalso({ chamadas: chamadasSemPessoal, leads: leadsSemPessoal });
    expect(await lerNegocios(bancoLeads)).toEqual({
      ids: ["l-de-normal", "l-de-pessoal", "l-sem-contato"],
      total: 3,
    });
  });
});
