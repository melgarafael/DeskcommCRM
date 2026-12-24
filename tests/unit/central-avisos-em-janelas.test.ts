/**
 * A Central examina os avisos em janelas: a policy de leitura decide aviso por aviso, então
 * o tamanho de cada consulta é o custo dela. Tabela em memória que APLICA os predicados e
 * anota quantos avisos cada consulta da sessão examinou.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as resolverTodos } from "@/app/api/v1/ai/inbox/resolve-all/route";
import { GET } from "@/app/api/v1/ai/inbox/route";
import { AVISOS_POR_JANELA } from "@/lib/ai/avisos-em-janelas";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

interface Aviso { id: string; organization_id: string; status: string; severity: string; created_at: string; visivel: boolean }
let tabela: Aviso[];
let examinados: number[];

function cliente(sessao: boolean) {
  return {
    from(nome: string) {
      const filtros: Array<(a: Aviso) => boolean> = [];
      let recorte: [number, number] = [0, Infinity];
      let patch: Partial<Aviso> | null = null;
      const filtrar = (f: (a: Aviso) => boolean) => { filtros.push(f); return cadeia; };
      const cadeia = {
        select: () => cadeia,
        or: () => cadeia,
        order: () => cadeia,
        update: (p: Partial<Aviso>) => { patch = p; return cadeia; },
        eq: (c: keyof Aviso, v: unknown) => filtrar((a) => a[c] === v),
        in: (c: keyof Aviso, v: unknown[]) => filtrar((a) => v.includes(a[c])),
        lt: (c: keyof Aviso, v: string) => filtrar((a) => a[c] < v),
        gte: (c: keyof Aviso, v: string) => filtrar((a) => a[c] >= v),
        limit: (n: number) => { recorte = [0, n]; return cadeia; },
        range: (i: number, f: number) => { recorte = [i, f + 1]; return cadeia; },
        then: (resolve: (r: unknown) => unknown) => {
          if (nome !== "agent_inbox_items") return Promise.resolve({ data: [], error: null }).then(resolve);
          const candidatos = tabela
            .filter((a) => filtros.every((f) => f(a)))
            .sort((a, b) => b.created_at.localeCompare(a.created_at));
          if (sessao) examinados.push(candidatos.length);
          const linhas = candidatos.filter((a) => !sessao || a.visivel).slice(...recorte);
          if (patch) for (const l of linhas) Object.assign(l, patch);
          return Promise.resolve({
            data: linhas.map((a) => ({ ...a, kind: "other", title: a.id, body: null, ref_kind: null, ref_id: null, negocios: null })),
            error: null,
          }).then(resolve);
        },
      };
      return cadeia;
    },
  };
}

/** `n` avisos, do mais novo (0) para o mais velho; `visiveis` são as posições à vista. */
function semear(n: number, visiveis: number[], status = "open") {
  tabela = Array.from({ length: n }, (_, i) => ({
    id: `a${i}`, organization_id: "org", status, severity: "warn", visivel: visiveis.includes(i),
    created_at: new Date(Date.UTC(2026, 10, 1) - i * 1000).toISOString(),
  }));
}
async function central(qs: string) {
  const { data } = await (await GET(new NextRequest(`http://localhost/api/v1/ai/inbox${qs}`))).json();
  return { ...data, items: (data.items as { id: string }[]).map((i) => i.id) };
}

beforeEach(() => {
  examinados = [];
  vi.mocked(requireRole).mockResolvedValue({
    ok: true, org: { orgId: "org", role: "agent", name: "Org" }, user: { id: "ana", idioma: "pt-BR" },
  } as Awaited<ReturnType<typeof requireRole>>);
  vi.mocked(createAdminClient).mockReturnValue(cliente(false) as unknown as ReturnType<typeof createAdminClient>);
  vi.mocked(createClient).mockResolvedValue(cliente(true) as unknown as Awaited<ReturnType<typeof createClient>>);
});

const J = AVISOS_POR_JANELA;

describe("Central em janelas", () => {
  it.each(["open", "resolved"])("%s: nenhuma consulta examina mais que uma janela", async (status) => {
    semear(J * 10, [3, J + 1], status);
    const r = await central(`?status=${status}`);
    expect(r.items).toEqual(["a3"]);
    expect(r.mais_antigos).toBe(true);
    expect(Math.max(...examinados)).toBe(J);
  });

  it("alcance maior chega aos mais antigos, sem repetir nem pular aviso na emenda", async () => {
    semear(J * 2 + 5, [J - 1, J, J * 2 - 1, J * 2, J * 2 + 4], "resolved");
    const r = await central("?status=resolved&alcance=4");
    expect(r.items).toEqual([J - 1, J, J * 2 - 1, J * 2, J * 2 + 4].map((n) => `a${n}`));
    expect(r.mais_antigos).toBe(false);
    expect(Math.max(...examinados)).toBe(J);
  });

  it("a contagem de abertos é exata até o fim da fila, e um piso além da janela", async () => {
    semear(J - 1, [0, 1, 2]);
    expect(await central("")).toMatchObject({ open_count: 3, open_count_parcial: false, mais_antigos: false });
    semear(J * 3, [0, 1, 2, J]);
    expect(await central("")).toMatchObject({ open_count: 3, open_count_parcial: true, mais_antigos: true });
  });

  it("lista cheia não oferece os mais antigos: resolver os de cima os traz", async () => {
    semear(J * 2, Array.from({ length: J }, (_, i) => i));
    expect(await central("")).toMatchObject({ open_count: J, open_count_parcial: true, mais_antigos: false });
  });

  it("resolver todos alcança os antigos que a pessoa vê, janela a janela, e só eles", async () => {
    semear(J * 4, [1, J * 2, J * 4 - 1]);
    expect((await (await resolverTodos()).json()).data).toEqual({ resolved_count: 3 });
    expect(tabela.filter((a) => a.status === "resolved").map((a) => a.id)).toEqual(["a1", `a${J * 2}`, `a${J * 4 - 1}`]);
    expect(Math.max(...examinados)).toBe(J);
  });
});
