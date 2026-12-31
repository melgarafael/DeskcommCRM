/**
 * Fila de IA › Follow-ups em páginas numeradas (`page`): a rota devolve total e
 * páginas, ordena a fila INTEIRA (não só a página) e o filtro "Em andamento"
 * (`status=live`) junta o enrollment que ainda anda e a promessa agendada.
 *
 * O banco falso aplica de verdade os filtros que a rota usa (eq/in/is/range e
 * a contagem exata) — um mock que ignorasse filtros provaria só a costura.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));

import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { TETO_DE_CHAVES_POR_FONTE } from "@/lib/followup/fila-paginada";
import { GET } from "@/app/api/v1/ai/followups/queue/route";

type Linha = Record<string, unknown>;

function projetar(l: Linha, select: string): Linha {
  const colunas = select.split(/,(?![^(]*\))/).map((c) => c.trim().split(/[:(]/)[0]!.trim());
  return Object.fromEntries(colunas.filter((c) => c in l).map((c) => [c, l[c]]));
}

function bancoFalso(tabelas: Record<string, Linha[]>) {
  return {
    from(tabela: string) {
      let select = "*";
      let contar = false;
      let faixa: [number, number] | null = null;
      let limite: number | null = null;
      const filtros: Array<(l: Linha) => boolean> = [];
      const ordens: Array<{ coluna: string; ascendente: boolean; nullsFirst: boolean }> = [];
      const b = {
        select(s: string, opts?: { count?: string }) {
          select = s;
          contar = opts?.count === "exact";
          return b;
        },
        eq(col: string, v: unknown) {
          filtros.push((l) => !(col in l) || l[col] === v);
          return b;
        },
        in(col: string, vs: unknown[]) {
          filtros.push((l) => vs.includes(l[col]));
          return b;
        },
        is(col: string, v: unknown) {
          filtros.push((l) => !(col in l) || l[col] === v);
          return b;
        },
        order(col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) {
          ordens.push({
            coluna: col,
            ascendente: opts?.ascending !== false,
            nullsFirst: opts?.nullsFirst === true,
          });
          return b;
        },
        or() {
          return b;
        },
        gt() {
          return b;
        },
        limit(n: number) {
          limite = n;
          return b;
        },
        range(de: number, ate: number) {
          faixa = [de, ate];
          return b;
        },
        then(res: (v: { data: Linha[]; error: null; count: number | null }) => unknown) {
          const todas = (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
          // Ordena como o PostgREST: cada `.order()` desempata o anterior e
          // `nullsFirst: false` põe o nulo no fim NAS DUAS direções — é o que a
          // janela por fonte (`pagina × tamanho`) assume ao ler só o começo.
          const nulo = (v: unknown) => v === null || v === undefined;
          const ordenadas =
            ordens.length === 0
              ? todas
              : [...todas].sort((x, y) => {
                  for (const { coluna, ascendente, nullsFirst } of ordens) {
                    const vx = x[coluna];
                    const vy = y[coluna];
                    if (nulo(vx) || nulo(vy)) {
                      if (nulo(vx) && nulo(vy)) continue;
                      return nulo(vx) === nullsFirst ? -1 : 1;
                    }
                    const r = String(vx).localeCompare(String(vy));
                    if (r !== 0) return ascendente ? r : -r;
                  }
                  return 0;
                });
          let saida = ordenadas;
          if (faixa) saida = saida.slice(faixa[0], faixa[1] + 1);
          else saida = saida.slice(0, 1000);
          if (limite !== null) saida = saida.slice(0, limite);
          return Promise.resolve({
            data: saida.map((l) => projetar(l, select)),
            error: null,
            count: contar ? todas.length : null,
          }).then(res);
        },
      };
      return b;
    },
  };
}

const contato = { id: "c1", name: "Ana", display_name: null, phone_number: null };

function enrollment(
  id: string,
  status: string,
  hora: number | null,
  pointer: string | null = "f1",
) {
  return {
    id,
    organization_id: "o1",
    pointer_id: pointer,
    contact_id: "c1",
    status,
    current_node_id: "n1",
    next_eval_at: hora === null ? null : new Date(Date.UTC(2026, 11, 10, hora)).toISOString(),
    outcome: null,
    updated_at: "2026-12-01T00:00:00Z",
    agent_id: null,
    contacts: contato,
    followup_flow_pointers:
      pointer === "f1" ? { name: "Boas-vindas" } : pointer === "f2" ? { name: "Atraso" } : null,
    ai_agents: null,
  };
}

function promessa(id: string, hora: number, enabled: boolean, cancelled_at: string | null = null) {
  return {
    id,
    organization_id: "o1",
    kind: "at",
    job_kind: "followup_turn",
    contact_id: "c1",
    next_run_at: new Date(Date.UTC(2026, 11, 10, hora)).toISOString(),
    enabled,
    cancelled_at,
    last_error: null,
    payload: { reason: "combinou de voltar" },
    contacts: contato,
  };
}

const TABELAS = {
  followup_enrollments: [
    enrollment("e1", "active", 5),
    enrollment("e2", "cancelled", null),
    enrollment("e3", "waiting_reply", 1, "f2"),
    enrollment("e4", "completed", null),
    enrollment("e5", "dormente", 9),
  ],
  cron_jobs: [promessa("p1", 3, true), promessa("p2", 2, false, "2026-12-01T00:00:00Z")],
  followup_flow_pointers: [
    { id: "f1", organization_id: "o1", name: "Boas-vindas" },
    { id: "f2", organization_id: "o1", name: "Atraso" },
  ],
};

type Corpo = {
  data: Array<{ id: string; status: string }>;
  meta: {
    total: number;
    page: number;
    page_size: number;
    total_pages: number;
    has_more: boolean;
    ordem_parcial?: boolean;
  };
};

async function chamar(qs: string): Promise<{ status: number; corpo: Corpo }> {
  const res = await GET(new NextRequest(`http://localhost/api/v1/ai/followups/queue?${qs}`));
  return { status: res.status, corpo: (await res.json()) as Corpo };
}

beforeEach(() => {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { idioma: "pt-BR" },
    org: { orgId: "o1" },
  } as unknown as Awaited<ReturnType<typeof requireRole>>);
  vi.mocked(createClient).mockResolvedValue(
    bancoFalso(TABELAS) as unknown as Awaited<ReturnType<typeof createClient>>,
  );
});

describe("GET /api/v1/ai/followups/queue?page= — páginas numeradas", () => {
  it("devolve total e páginas, e a segunda página continua de onde a primeira parou", async () => {
    const p1 = await chamar("page=1&limit=3");
    const p2 = await chamar("page=2&limit=3");
    expect(p1.status).toBe(200);
    expect(p1.corpo.meta).toMatchObject({
      total: 7,
      page: 1,
      page_size: 3,
      total_pages: 3,
      has_more: true,
    });
    // próximo disparo ascendente; sem data no fim
    expect(p1.corpo.data.map((r) => r.id)).toEqual(["e3", "p2", "p1"]);
    expect(p2.corpo.data.map((r) => r.id)).toEqual(["e1", "e5", "e2"]);
    // Pela data a ordem é exata mesmo lendo só página × tamanho de cada fonte:
    // o aviso de ordem parcial não pode ligar aqui (a tela abre nesta ordem).
    expect(p1.corpo.meta.ordem_parcial).toBeUndefined();
  });

  it("Em andamento (live): enrollment que ainda anda + promessa agendada; cancelado e concluído ficam de fora", async () => {
    const { corpo } = await chamar("page=1&status=live");
    expect(corpo.data.map((r) => r.id)).toEqual(["e3", "p1", "e1", "e5"]);
    expect(corpo.meta.total).toBe(4);
  });

  it("alcança a página depois de 5000 registros de uma fonte", async () => {
    const linhas = Array.from({ length: 5020 }, (_, i) =>
      enrollment(`e${String(i).padStart(5, "0")}`, "active", 1),
    );
    vi.mocked(createClient).mockResolvedValue(
      bancoFalso({ followup_enrollments: linhas }) as unknown as Awaited<
        ReturnType<typeof createClient>
      >,
    );
    const { corpo } = await chamar("page=251&limit=20");
    expect(corpo.meta.total).toBe(5020);
    expect(corpo.data).toHaveLength(20);
    expect(corpo.data[0]?.id).toBe("e05000");
  });

  it("a janela por fonte lê o COMEÇO da ordem do banco, não a ordem de inserção", async () => {
    // Inserção em ordem inversa da data: se a rota confiasse na ordem de
    // chegada (ou se a janela `pagina × tamanho` estivesse errada), a página 2
    // sairia com as linhas erradas.
    const linhas = Array.from({ length: 10 }, (_, i) => enrollment(`e${i}`, "active", 10 - i));
    vi.mocked(createClient).mockResolvedValue(
      bancoFalso({ followup_enrollments: linhas }) as unknown as Awaited<
        ReturnType<typeof createClient>
      >,
    );
    // Ordem por data asc: e9(1), e8(2), …, e0(10). Página 2, tamanho 3 → e6, e5, e4.
    const { corpo } = await chamar("page=2&limit=3");
    expect(corpo.data.map((r) => r.id)).toEqual(["e6", "e5", "e4"]);
  });

  it("acima do teto de leitura, a ordem vem marcada como parcial em vez de derrubar a requisição", async () => {
    const linhas = Array.from({ length: TETO_DE_CHAVES_POR_FONTE + 1 }, (_, i) =>
      enrollment(`e${String(i).padStart(6, "0")}`, "active", 1),
    );
    vi.mocked(createClient).mockResolvedValue(
      bancoFalso({ followup_enrollments: linhas }) as unknown as Awaited<
        ReturnType<typeof createClient>
      >,
    );
    const { corpo } = await chamar("page=1&order_by=status&limit=20");
    // O total continua sendo a fila inteira; o que muda é a ordem, que cobre o
    // recorte lido — e é exatamente isso que a tela precisa avisar.
    expect(corpo.meta.total).toBe(TETO_DE_CHAVES_POR_FONTE + 1);
    expect(corpo.meta.ordem_parcial).toBe(true);
    expect(corpo.data).toHaveLength(20);
  });

  it("busca nomes de mais de mil fluxos em lotes para ordenar", async () => {
    const fluxos = Array.from({ length: 1001 }, (_, i) => ({
      id: `f${i}`,
      organization_id: "o1",
      name: i === 1000 ? "A primeiro" : `Z ${i}`,
    }));
    const linhas = fluxos.map((f, i) => enrollment(`e${i}`, "active", 1, f.id));
    vi.mocked(createClient).mockResolvedValue(
      bancoFalso({
        followup_enrollments: linhas,
        followup_flow_pointers: fluxos,
      }) as unknown as Awaited<ReturnType<typeof createClient>>,
    );
    const { corpo } = await chamar("page=1&order_by=flow");
    expect(corpo.data[0]?.id).toBe("e1000");
  });

  it("ordena a fila inteira por status, na ordem de quem opera", async () => {
    const { corpo } = await chamar("page=1&order_by=status");
    expect(corpo.data.map((r) => r.status)).toEqual([
      "active",
      "waiting_reply",
      "agendada",
      "dormente",
      "completed",
      "cancelled",
      "cancelada",
    ]);
  });

  it("ordena por fluxo Z→A com a promessa (sem fluxo) no fim", async () => {
    const { corpo } = await chamar("page=1&order_by=flow&order_dir=desc&status=live");
    expect(corpo.data.map((r) => r.id)).toEqual(["e1", "e5", "e3", "p1"]);
  });

  it("página além do fim devolve a última", async () => {
    const { corpo } = await chamar("page=99&limit=3");
    expect(corpo.meta.page).toBe(3);
    expect(corpo.data.map((r) => r.id)).toEqual(["e4"]);
  });

  it.each([
    ["page=0", "page inválido."],
    ["page=abc", "page inválido."],
    ["page=1&order_by=nome", "order_by inválido."],
    ["page=1&order_dir=cima", "order_dir inválido."],
    ["order_by=status", "order_by e order_dir exigem page."],
    ["page=1&cursor=eyJuZXh0X2ZpcmVfYXQiOm51bGwsImlkIjoieCJ9", "Use page ou cursor, não os dois."],
  ])("recusa %s com 400", async (qs, mensagem) => {
    const res = await GET(new NextRequest(`http://localhost/api/v1/ai/followups/queue?${qs}`));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(mensagem);
  });
});
