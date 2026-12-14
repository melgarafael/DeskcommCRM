// @vitest-environment node
/**
 * A LISTA DE EXECUÇÕES DA REGRA ORDENA PELO BATIMENTO (#5278).
 *
 * O defeito: desde o #5099 a espera de uma regra para o mesmo evento é UMA
 * linha — `created_at` é desde quando ela espera, `retry_at` é a próxima
 * rechecagem. A rota ordenava por `created_at` desc, então a espera LONGA e
 * ainda viva (rechecada há um minuto, criada há dias) afundava atrás de
 * execuções novas: na tela, uma regra que está viva e checando parecia morta.
 *
 * O que este arquivo prova:
 *
 *   1. ⭐ a espera com `created_at` ANTIGO e `last_seen_at` NOVO vem antes da
 *      execução recente — e o contrário é o que a ordem antiga devolvia, por
 *      isso a asserção também confere que a rota pediu `last_seen_at desc`;
 *   2. a base antiga (coluna nula em todas as linhas, migration ainda não
 *      aplicada) continua ordenando por `created_at` — `nullsFirst: false` e o
 *      segundo `order` são o fallback declarado, não um buraco;
 *   3. linha nula não sobe para o topo por causa do `desc` do Postgres.
 *
 * O dublê abaixo APLICA a ordem pedida como o Postgres aplicaria (NULLS LAST
 * incluído): sem isso o teste mediria o dublê, não a rota.
 *
 *     pnpm vitest run app/api/v1/automation-rules/\[id\]/runs
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));

import { resolveAuthDual } from "@/lib/api/auth-dual";

const ORG = "11111111-1111-4111-8111-111111111111";
const REGRA = "22222222-2222-4222-8222-222222222222";

type Linha = Record<string, unknown>;
type Ordem = { coluna: string; ascending: boolean; nullsFirst: boolean };

/**
 * Compara como o Postgres: NULL primeiro ou por último conforme `nullsFirst`,
 * e o resto por valor (as datas do teste são ISO em UTC, então texto compara
 * instante).
 */
function comparar(a: Linha, b: Linha, ordem: Ordem): number {
  const va = a[ordem.coluna];
  const vb = b[ordem.coluna];
  const aNulo = va === null || va === undefined;
  const bNulo = vb === null || vb === undefined;
  if (aNulo || bNulo) {
    if (aNulo && bNulo) return 0;
    // Quem é nulo vai para o lado que `nullsFirst` manda, independente do
    // `ascending` (é a regra do SQL: NULLS FIRST/LAST é ortogonal à direção).
    const nuloPrimeiro = ordem.nullsFirst;
    return aNulo ? (nuloPrimeiro ? -1 : 1) : nuloPrimeiro ? 1 : -1;
  }
  const cmp = String(va) < String(vb) ? -1 : String(va) > String(vb) ? 1 : 0;
  return ordem.ascending ? cmp : -cmp;
}

function bancoFalso(tabelas: Record<string, Linha[]>) {
  const ordens: Ordem[] = [];
  function consulta(tabela: string) {
    let limite: number | null = null;
    const filtros: Array<{ coluna: string; valor: unknown }> = [];
    const guardadas = () => tabelas[tabela] ?? [];
    const casadas = () =>
      guardadas().filter((l) => filtros.every((f) => l[f.coluna] === f.valor));
    async function executar() {
      const linhas = [...casadas()].sort((a, b) => {
        for (const ordem of ordens) {
          const cmp = comparar(a, b, ordem);
          if (cmp !== 0) return cmp;
        }
        return 0;
      });
      return { data: limite === null ? linhas : linhas.slice(0, limite), error: null };
    }
    const q = {
      select: () => q,
      eq: (coluna: string, valor: unknown) => {
        filtros.push({ coluna, valor });
        return q;
      },
      order: (coluna: string, opcoes?: { ascending?: boolean; nullsFirst?: boolean }) => {
        ordens.push({
          coluna,
          ascending: opcoes?.ascending ?? true,
          // O default do PostgREST/Postgres para `desc` é NULLS FIRST; a rota
          // pede `nullsFirst: false` de propósito, e é isso que o teste confere.
          nullsFirst: opcoes?.nullsFirst ?? (opcoes?.ascending ?? true ? false : true),
        });
        return q;
      },
      limit: (n: number) => {
        limite = n;
        return q;
      },
      then: (ok: (r: { data: Linha[]; error: null }) => unknown) => executar().then(ok),
    };
    return q;
  }
  return { cliente: { from: consulta }, ordens };
}

function linha(extra: Linha): Linha {
  return {
    organization_id: ORG,
    rule_id: REGRA,
    status: "adiado",
    actions_result: [],
    error: null,
    event_id: null,
    ...extra,
  };
}

function req() {
  return new NextRequest(`http://localhost/api/v1/automation-rules/${REGRA}/runs?limit=50`, {
    method: "GET",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/v1/automation-rules/[id]/runs — ordem pelo batimento (#5278)", () => {
  it("⭐ espera antiga e ainda viva vem ANTES da execução recente", async () => {
    const espera = linha({
      id: "run-espera",
      // A espera começou em novembro e foi rechecada agora: created_at ANTIGO,
      // last_seen_at NOVO — o caso que a ordem por created_at escondia.
      created_at: "2026-11-01T09:00:00.000Z",
      last_seen_at: "2026-11-30T20:55:00.000Z",
    });
    const execucao = linha({
      id: "run-execucao",
      status: "success",
      created_at: "2026-11-30T20:30:00.000Z",
      last_seen_at: "2026-11-30T20:30:00.000Z",
    });
    const { cliente, ordens } = bancoFalso({ automation_rule_runs: [execucao, espera] });
    vi.mocked(resolveAuthDual).mockResolvedValue({
      ok: true,
      supabase: cliente,
      organizationId: ORG,
      via: "session",
    } as never);

    const { GET } = await import("./route");
    const res = await GET(req(), { params: Promise.resolve({ id: REGRA }) });
    const corpo = (await res.json()) as { data: Linha[] };

    expect(res.status).toBe(200);
    // A PROVA: o batimento mais novo primeiro, mesmo com created_at mais velho.
    expect(corpo.data.map((l) => l.id)).toEqual(["run-espera", "run-execucao"]);
    // E a rota PEDIU essa ordem — não foi o dublê que escolheu.
    expect(ordens[0]).toEqual({ coluna: "last_seen_at", ascending: false, nullsFirst: false });
    // O segundo `order` é o fallback, e aqui o NULLS FIRST padrão do `desc` é
    // irrelevante: só desempata entre linhas do MESMO batimento (ou todas nulas).
    expect(ordens[1]).toEqual({ coluna: "created_at", ascending: false, nullsFirst: true });
  });

  it("base antiga, sem a coluna: todas nulas continuam ordenando por created_at", async () => {
    const maisNova = linha({
      id: "run-29",
      status: "success",
      created_at: "2026-11-29T10:00:00.000Z",
      last_seen_at: null,
    });
    const maisVelha = linha({
      id: "run-28",
      status: "success",
      created_at: "2026-11-28T10:00:00.000Z",
      last_seen_at: null,
    });
    const { cliente } = bancoFalso({ automation_rule_runs: [maisVelha, maisNova] });
    vi.mocked(resolveAuthDual).mockResolvedValue({
      ok: true,
      supabase: cliente,
      organizationId: ORG,
      via: "token",
    } as never);

    const { GET } = await import("./route");
    const res = await GET(req(), { params: Promise.resolve({ id: REGRA }) });
    const corpo = (await res.json()) as { data: Linha[] };

    expect(corpo.data.map((l) => l.id)).toEqual(["run-29", "run-28"]);
  });

  it("linha nula NÃO sobe para o topo (o desc do Postgres a poria em primeiro)", async () => {
    const nula = linha({
      id: "run-legado",
      status: "success",
      created_at: "2026-11-30T21:00:00.000Z",
      last_seen_at: null,
    });
    const comBatimento = linha({
      id: "run-batida",
      created_at: "2026-11-30T20:00:00.000Z",
      last_seen_at: "2026-11-30T20:00:00.000Z",
    });
    const { cliente } = bancoFalso({ automation_rule_runs: [nula, comBatimento] });
    vi.mocked(resolveAuthDual).mockResolvedValue({
      ok: true,
      supabase: cliente,
      organizationId: ORG,
      via: "session",
    } as never);

    const { GET } = await import("./route");
    const res = await GET(req(), { params: Promise.resolve({ id: REGRA }) });
    const corpo = (await res.json()) as { data: Linha[] };

    expect(corpo.data.map((l) => l.id)).toEqual(["run-batida", "run-legado"]);
  });
});
