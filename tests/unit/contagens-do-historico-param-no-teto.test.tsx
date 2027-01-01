/**
 * #4451 — o ZERO tem de continuar zero: a pasta vazia NÃO pode mostrar 1.
 *
 * ─── O que estava errado ───────────────────────────────────────────────────
 *
 * As abas de histórico ("Fechadas" e "Arquivadas") contavam com `count:
 * 'planned'` — a estimativa do planejador do Postgres. Ela custa barato, mas o
 * planejador NUNCA estima menos de UMA linha: medido com `EXPLAIN`, tabela com
 * zero linhas que casam responde `rows=1`. Consequência medida na tela: pasta
 * vazia mostrava "1 (aprox.)", e uma instalação nova nascia com as duas abas
 * assim. Na main o badge SOME quando a contagem é zero, e é isso que tem de
 * continuar valendo.
 *
 * ─── A régua de agora ──────────────────────────────────────────────────────
 *
 * `select("id").limit(100)`, sem `count`: conta-se as LINHAS que voltaram.
 * Custo limitado por construção (cem ids), número EXATO enquanto ele é pequeno
 * — o caso de toda pasta recém-criada — e "99+" quando o teto é atingido, que é
 * honesto em vez de prometer um total que ninguém contou.
 *
 * ─── Desde #4325 (causa 1) ─────────────────────────────────────────────────
 *
 * As pastas saem da MESMA passada que as seis abas (`fn_inbox_contagens`), e o
 * teto vai como `p_teto`. O dublê passou a responder essa chamada imitando a
 * regra da função; a regra em si — `least(n, teto - 1)` com `n >= teto` virando
 * `truncada` — é provada em banco de verdade, com 120 linhas fechadas, por
 * `tests/invariants/contagens-em-uma-passada.test.ts`. O que este arquivo mede
 * continua sendo o que só ele mede: a TELA não desenha número onde a resposta
 * diz zero.
 *
 * ─── Por que o dublê devolve LINHAS ────────────────────────────────────────
 *
 * O dublê antigo respondia o número pronto, e por isso NUNCA chegava no caso do
 * defeito: com `count` pedido, ele devolvia `1` para qualquer tabela. Aqui o
 * dublê devolve linhas de verdade e, quando alguém pede `count`, imita o
 * planejador (nunca menos de uma linha). É isso que faz o caso da pasta vazia
 * ficar VERMELHO se o `count: 'planned'` voltar — ver a sabotagem no PR.
 */
import type { NextRequest } from "next/server";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/conversations/counts/route";
import {
  InboxFilters,
  type InboxFiltersValue,
} from "@/components/inbox/InboxFilters";
import type { ActiveOrg } from "@/lib/auth/types";

const ORG = "00000000-0000-4000-8000-0000000000aa";

type ConsultaRegistrada = {
  tabela: string;
  count?: string;
  head?: boolean;
  /** O `limit` pedido na consulta — o teto das pastas de histórico. */
  limite?: number;
  filtros: Array<[tipo: string, coluna: string, valor: unknown]>;
};

const h = vi.hoisted(() => ({
  consultas: [] as ConsultaRegistrada[],
  /**
   * Quantas linhas o banco falso tem em cada pasta de histórico. `0` é o caso
   * da instalação nova — e o que o planejador transformava em "1".
   */
  linhas: { closed: 0, archived: 0 } as { closed: number; archived: number },
  /** Uma fila na organização: é ela que faz o seletor (e a contagem por fila) existir. */
  setor: "11111111-1111-4111-8111-111111111111",
  /** As chamadas à passada única (#4325, causa 1), com os argumentos. */
  rpc: [] as Array<{ nome: string; argumentos: Record<string, unknown> }>,
}));

/**
 * A resposta do banco falso.
 *
 * ⚠️ A parte que importa: quando a consulta pede `count`, este dublê imita o
 * PLANEJADOR — e o planejador do Postgres nunca estima menos de uma linha. Sem
 * essa imitação, um retorno ao `count: 'planned'` passaria verde aqui e só
 * apareceria na tela de quem tem a pasta vazia.
 */
function responder(tabela: string, registro: ConsultaRegistrada) {
  if (tabela === "attendant_sectors") {
    return { data: [{ id: h.setor }], error: null, count: null };
  }
  if (tabela !== "conversations") return { data: [], error: null, count: null };

  const status = registro.filtros.find(([tipo, coluna]) => tipo === "eq" && coluna === "status");
  const chave = status ? String(status[2]) : "";
  const total = chave in h.linhas ? h.linhas[chave as "closed" | "archived"] : 0;

  if (registro.count != null) {
    // `planned` = estimativa do planejador, piso de 1 linha. `exact` = o número
    // certo (as abas acionáveis usam este caminho, e o dublê é fiel a ele).
    const numero = registro.count === "planned" ? Math.max(1, total) : Math.max(chave ? total : 1, 0);
    return { data: [], error: null, count: numero };
  }

  const linhas = Array.from({ length: total }, (_, i) => ({ id: `${chave || "linha"}-${i}` }));
  const limite = registro.limite ?? linhas.length;
  return { data: linhas.slice(0, limite), error: null, count: null };
}

vi.mock("@/hooks/inbox/useMinhasNaoLidas", () => ({
  useMinhasNaoLidas: () => ({ data: 0 }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }),
    },
    from(tabela: string) {
      const registro: ConsultaRegistrada = { tabela, filtros: [] };
      h.consultas.push(registro);
      const consulta: Record<string, unknown> = {
        select(_colunas: string, opcoes?: { count?: string; head?: boolean }) {
          registro.count = opcoes?.count;
          registro.head = opcoes?.head;
          return consulta;
        },
        eq(coluna: string, valor: unknown) {
          registro.filtros.push(["eq", coluna, valor]);
          return consulta;
        },
        not(coluna: string, _op: string, valor: unknown) {
          registro.filtros.push(["not", coluna, valor]);
          return consulta;
        },
        in(coluna: string, valor: unknown) {
          registro.filtros.push(["in", coluna, valor]);
          return consulta;
        },
        is(coluna: string, valor: unknown) {
          registro.filtros.push(["is", coluna, valor]);
          return consulta;
        },
        gt(coluna: string, valor: unknown) {
          registro.filtros.push(["gt", coluna, valor]);
          return consulta;
        },
        or(valor: string) {
          registro.filtros.push(["or", "or", valor]);
          return consulta;
        },
        filter(coluna: string, _op: string, valor: unknown) {
          registro.filtros.push(["filter", coluna, valor]);
          return consulta;
        },
        limit(n: number) {
          registro.limite = n;
          return consulta;
        },
        then(resolver: (v: unknown) => unknown, rejeitar?: (e: unknown) => unknown) {
          return Promise.resolve(responder(tabela, registro)).then(resolver, rejeitar);
        },
      };
      return consulta;
    },
    /**
     * #4325, causa 1 — as pastas de histórico passaram a vir da passada única.
     *
     * O dublê imita a REGRA da função (`least(n, teto - 1)` e `n >= teto`), que é
     * a mesma de `placarDasLinhas` e está provada em banco de verdade, com 120
     * linhas, por `tests/invariants/contagens-em-uma-passada.test.ts`. O que este
     * arquivo continua medindo é o caminho resposta → tela.
     */
    rpc(nome: string, argumentos: Record<string, unknown>) {
      h.rpc.push({ nome, argumentos });
      const teto = Number(argumentos.p_teto ?? 100);
      return Promise.resolve({
        data: {
          fila: 0,
          automatico: 0,
          mine: 0,
          all: 0,
          closed: Math.min(h.linhas.closed, teto - 1),
          closed_truncada: h.linhas.closed >= teto,
          archived: Math.min(h.linhas.archived, teto - 1),
          archived_truncada: h.linhas.archived >= teto,
          pessoal: 0,
          por_fila: { [h.setor]: 0 },
        },
        error: null,
      });
    },
  }),
}));

vi.mock("@/lib/auth/server", () => ({ loadAuthUser: async () => ({ idioma: "pt-BR" }) }));
vi.mock("@/lib/auth/require-role", () => ({
  orgAtivaDaApi: async () => ({ ok: true, org: { orgId: ORG } }),
}));

// ─── Os dublês que a TELA usa (mesmos do teste do badge) ───────────────────
let contagensDaTela: Record<string, unknown> | undefined;
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    activeOrg: {
      orgId: ORG,
      name: "Org",
      role: "manager",
      visibility_mode: "all",
    } satisfies ActiveOrg,
  }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [] }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/inbox/useConversationCounts", () => ({
  useConversationCounts: () => ({ data: contagensDaTela }),
}));

const pedido = (query = ""): NextRequest =>
  ({
    nextUrl: new URL(`http://localhost/api/v1/conversations/counts${query}`),
  }) as unknown as NextRequest;

/** A resposta da rota, exatamente como o cliente HTTP a recebe. */
async function contar() {
  const res = await GET(pedido());
  const corpo = (await res.json()) as { data: Record<string, unknown> };
  return corpo.data;
}

const VALUE: InboxFiltersValue = { tab: "all", search: "", onlyUnread: false };

/** O texto do gatilho da aba, como o operador lê. */
const aba = (nome: RegExp) => screen.getByRole("tab", { name: nome }).textContent ?? "";

/** Monta a barra de abas com um corpo de resposta REAL (o que a rota devolveu). */
function montarCom(contagens: Record<string, unknown>) {
  contagensDaTela = contagens;
  return render(<InboxFilters value={VALUE} onChange={() => {}} />);
}

beforeEach(() => {
  h.consultas.length = 0;
  h.rpc.length = 0;
  h.linhas = { closed: 0, archived: 0 };
  contagensDaTela = undefined;
});

afterEach(cleanup);

describe("#4451 — a rota conta LINHAS, não estima", () => {
  it("pasta VAZIA responde ZERO nas duas abas — o planejador dizia 1", async () => {
    const corpo = await contar();
    // O defeito do #4451 é este número: com `count: 'planned'` o planejador
    // devolve 1 para uma tabela sem linha que case, e a pasta vazia estampava
    // "1 (aprox.)". Zero é a única resposta honesta para uma pasta vazia.
    expect(corpo.closed).toBe(0);
    expect(corpo.archived).toBe(0);
    expect(corpo.truncadas).toEqual([]);
  });

  it("A TELA não desenha badge nenhum na pasta vazia (o zero continua zero)", async () => {
    // O caminho inteiro: dublê devolve LINHAS → rota → tela. Com o `count:
    // 'planned'` de volta, a rota responderia 1, a aba mostraria "1" e este caso
    // fica VERMELHO — é a sabotagem que o PR registra.
    const corpo = await contar();
    montarCom(corpo);
    await screen.findByRole("tab", { name: /Fechadas/ });
    const fechadas = aba(/Fechadas/);
    expect(fechadas).toContain("Fechadas");
    expect(fechadas, `a pasta vazia desenhou número: "${fechadas}"`).not.toMatch(/\d/);
    expect(aba(/Arquivadas/)).not.toMatch(/\d/);
    // Nem sufixo de aproximação, nem "+" de teto: não há número para marcar.
    expect(fechadas).not.toContain("aprox.");
    expect(fechadas).not.toContain("+");
  });

  it("cem linhas viram 99+ — o número para no teto em vez de prometer um total", async () => {
    h.linhas.closed = 100;
    const corpo = await contar();
    expect(corpo.closed).toBe(99);
    expect(corpo.truncadas).toEqual(["closed"]);
    montarCom(corpo);
    expect(await screen.findByText("99+")).toBeTruthy();
    expect(aba(/Fechadas/)).toContain("99+");
  });

  it("noventa e nove linhas viram 99 EXATO — sem `+`, porque o total foi contado", async () => {
    h.linhas.closed = 99;
    const corpo = await contar();
    expect(corpo.closed).toBe(99);
    expect(corpo.truncadas).toEqual([]);
    montarCom(corpo);
    expect(await screen.findByText("99")).toBeTruthy();
    expect(aba(/Fechadas/)).not.toContain("+");
  });

  it("três linhas viram 3 — pasta pequena mostra o número exato", async () => {
    h.linhas.closed = 3;
    h.linhas.archived = 0;
    const corpo = await contar();
    expect(corpo.closed).toBe(3);
    expect(corpo.archived).toBe(0);
    expect(corpo.truncadas).toEqual([]);
    montarCom(corpo);
    expect(await screen.findByText("3")).toBeTruthy();
    expect(aba(/Arquivadas/)).not.toMatch(/\d/);
  });

  it("no teto, o badge EXPLICA o corte — não é um `+` solto", async () => {
    h.linhas.archived = 250;
    montarCom(await contar());
    expect(await screen.findByText("99+")).toBeTruthy();
    const explicacoes = screen.getAllByTitle(/histórico inteiro/);
    expect(explicacoes).toHaveLength(1);
    expect(explicacoes[0]?.textContent).toBe("99+");
  });
});

describe("#4451 — o teto das pastas e a passada única (#4325)", () => {
  it("as duas pastas saem de UMA chamada, com o teto de cem", async () => {
    await contar();
    expect(h.rpc).toHaveLength(1);
    expect(h.rpc[0]?.argumentos.p_teto).toBe(100);
    // Nenhuma leitura de `conversations`: as seis abas e as duas pastas vêm da
    // mesma varredura, e o teto vai como parâmetro.
    expect(h.consultas.filter((c) => c.tabela === "conversations")).toEqual([]);
  });

  it("MEDIÇÃO: nenhuma consulta pede `count` — nem `exact`, nem `planned`", async () => {
    await contar();
    const modos = h.consultas.map((c) => c.count).filter((m) => m != null);
    // `planned` era o defeito (#4451): o planejador nunca estima menos de uma
    // linha e a pasta vazia mostrava "1 (aprox.)". `exact` era o custo do #4325:
    // seis varreduras por requisição. Não sobrou nenhum dos dois.
    expect(modos).toEqual([]);
  });

  it("a contagem por FILA vem na mesma resposta, e o seletor não paga consulta", async () => {
    const corpo = await contar();
    expect(corpo.por_fila).toEqual({ [h.setor]: 0 });
    expect(h.consultas.filter((c) => c.tabela === "attendant_sectors")).toHaveLength(1);
    expect(h.consultas.filter((c) => c.tabela === "conversations")).toEqual([]);
  });

  it("a resposta DIZ quais pastas pararam no teto — a tela não adivinha", async () => {
    h.linhas = { closed: 100, archived: 99 };
    const corpo = await contar();
    expect(corpo.truncadas).toEqual(["closed"]);
    expect(corpo.closed).toBe(99);
    expect(corpo.archived).toBe(99);
  });
});
