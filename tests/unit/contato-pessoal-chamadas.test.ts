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
 * O dublê abaixo aplica a expressão com a semântica REAL do Postgres (o `not`
 * puro descarta o nulo; o `contact_id.is.null OR not in (...)` o mantém) — um
 * dublê que só guardasse a string ficaria verde com o defeito no lugar.
 *
 * ─── SABOTAGEM (prova no CI) ───────────────────────────────────────────────
 * - Voltar qualquer um dos três para `query.not("contact_id", "in", …)`: os
 *   casos "sem contato continua" e "as três concordam" caem naquele lugar.
 * - Deixar os três divergentes (um com `or`, outro sem): o caso de concordância
 *   cai mesmo com os três "verdes" isoladamente.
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

/**
 * `from(tabela)` com o MÍNIMO que as três leituras usam, aplicando os filtros
 * como o PostgREST/Postgres aplicam — inclusive a parte que interessa aqui:
 * `contact_id not in (...)` com `contact_id` nulo NÃO casa.
 */
function bancoFalso(opcoes: { chamadas: Linha[]; leads: Linha[]; pessoais: string[] }) {
  let chamadasOr: string[] = [];
  let chamadasNot: string[] = [];

  function cadeia(tabela: string, dados: Linha[]) {
    let atuais = [...dados];
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (col: string, val: unknown) => {
        atuais = atuais.filter((r) => r[col] === val);
        return q;
      },
      in: () => q,
      is: () => q,
      order: () => q,
      limit: (n: number) => {
        atuais = atuais.slice(0, n);
        return q;
      },
      not: (col: string, op: string, valor: string) => {
        chamadasNot.push(`${tabela}.${col} ${op} ${valor}`);
        if (col === "contact_id" && op === "in") {
          const ids = new Set(valor.replace(/[()]/g, "").split(",").filter(Boolean));
          // SQL: NULL NOT IN (...) = NULL → a linha sai.
          atuais = atuais.filter((r) => r.contact_id != null && !ids.has(String(r.contact_id)));
        }
        return q;
      },
      or: (expr: string) => {
        chamadasOr.push(`${tabela}:${expr}`);
        const semContato = expr.includes("contact_id.is.null");
        const m = expr.match(/contact_id\.not\.in\.\(([^)]*)\)/);
        if (m) {
          const ids = new Set((m[1] ?? "").split(",").filter(Boolean));
          atuais = atuais.filter(
            (r) => !ids.has(String(r.contact_id)) && (r.contact_id != null || semContato),
          );
        }
        return q;
      },
      then: (ok: (v: unknown) => unknown) =>
        Promise.resolve({ data: atuais, count: atuais.length, error: null }).then(ok),
    };
    return q;
  }

  return {
    cliente: {
      from(tabela: string) {
        if (tabela === "contacts") {
          return {
            select: () => {
              const q: Record<string, unknown> = {
                eq: () => q,
                limit: async () => ({
                  data: opcoes.pessoais.map((id) => ({ id })),
                  error: null,
                }),
              };
              return q;
            },
          };
        }
        return {
          select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
            const q = cadeia(tabela, tabela === "voice_calls" ? opcoes.chamadas : opcoes.leads);
            if (opts?.head) {
              // A contagem do PostgREST: `data: null` e `count` exato.
              const base = q.then as (ok: (v: unknown) => unknown) => unknown;
              q.then = (ok) =>
                base((r: { data: Linha[] | null; count: number }) =>
                  ok({ data: null, count: r.count, error: null }),
                );
            }
            return q;
          },
        };
      },
    } as never,
    chamadasOr: () => chamadasOr,
    chamadasNot: () => chamadasNot,
    limparFiltros: () => {
      chamadasOr = [];
      chamadasNot = [];
    },
  };
}

const CHAMADAS: Linha[] = [
  {
    id: "c-sem-contato",
    organization_id: ORG,
    provider: "sip",
    contact_id: null,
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
    status: "open",
    created_at: "2026-12-11T12:00:00.000Z",
  },
  {
    id: "l-de-pessoal",
    organization_id: ORG,
    contact_id: PESSOAL,
    status: "open",
    created_at: "2026-12-11T12:01:00.000Z",
  },
  {
    id: "l-de-normal",
    organization_id: ORG,
    contact_id: NORMAL,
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
    const banco = bancoFalso({ chamadas: CHAMADAS, leads: LEADS, pessoais: [PESSOAL] });
    expect(await lerChamadas(banco)).toEqual(["c-de-normal", "c-sem-contato"]);
  });

  it("GET /api/v1/voice/calls/history: o MESMO conjunto da rota de chamadas", async () => {
    const banco = bancoFalso({ chamadas: CHAMADAS, leads: LEADS, pessoais: [PESSOAL] });
    expect(await lerHistorico(banco)).toEqual(["c-de-normal", "c-sem-contato"]);
  });

  it("negócios (#6012, agora pela régua única): mesma regra — pessoal some, sem-contato fica", async () => {
    const banco = bancoFalso({ chamadas: CHAMADAS, leads: LEADS, pessoais: [PESSOAL] });
    expect(await lerNegocios(banco)).toEqual({
      ids: ["l-de-normal", "l-sem-contato"],
      total: 2,
    });
  });

  it("as TRÊS leituras concordam no mesmo conjunto (pessoal fora, nulo dentro)", async () => {
    const pessoais = [PESSOAL];
    const chamadas = await lerChamadas(bancoFalso({ chamadas: CHAMADAS, leads: LEADS, pessoais }));
    const historico = await lerHistorico(
      bancoFalso({ chamadas: CHAMADAS, leads: LEADS, pessoais }),
    );
    const negocios = await lerNegocios(bancoFalso({ chamadas: CHAMADAS, leads: LEADS, pessoais }));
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
      status: "open",
      created_at: "2026-12-11T12:03:00.000Z",
    },
  ];

  it("calls, histórico e negócios continuam concordando", async () => {
    const pessoais = [PESSOAL, PESSOAL_2];
    expect(await lerChamadas(bancoFalso({ chamadas, leads, pessoais }))).toEqual([
      "c-de-normal",
      "c-sem-contato",
    ]);
    expect(await lerHistorico(bancoFalso({ chamadas, leads, pessoais }))).toEqual([
      "c-de-normal",
      "c-sem-contato",
    ]);
    expect(await lerNegocios(bancoFalso({ chamadas, leads, pessoais }))).toEqual({
      ids: ["l-de-normal", "l-sem-contato"],
      total: 2,
    });
  });
});

describe("organização SEM contato pessoal: resultado idêntico ao de hoje", () => {
  it("as três devolvem tudo, e nenhuma delas emite filtro de pessoal", async () => {
    const bancoChamadas = bancoFalso({ chamadas: CHAMADAS, leads: LEADS, pessoais: [] });
    expect(await lerChamadas(bancoChamadas)).toEqual([
      "c-de-normal",
      "c-de-pessoal",
      "c-sem-contato",
    ]);
    expect(bancoChamadas.chamadasNot()).toEqual([]);
    expect(bancoChamadas.chamadasOr().filter((e) => e.includes("contact_id"))).toEqual([]);

    const bancoHistorico = bancoFalso({ chamadas: CHAMADAS, leads: LEADS, pessoais: [] });
    expect(await lerHistorico(bancoHistorico)).toEqual([
      "c-de-normal",
      "c-de-pessoal",
      "c-sem-contato",
    ]);

    const bancoLeads = bancoFalso({ chamadas: CHAMADAS, leads: LEADS, pessoais: [] });
    expect(await lerNegocios(bancoLeads)).toEqual({
      ids: ["l-de-normal", "l-de-pessoal", "l-sem-contato"],
      total: 3,
    });
  });
});
