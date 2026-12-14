import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createClient } from "@/lib/supabase/server";

import { PUT } from "./route";

/**
 * PUT /api/v1/cold-call/roteiros — a lista inteira de roteiros do funil, sem tabela.
 *
 * O que este teste guarda: a lista é recusada inteira quando o padrão não existe nela ou há id
 * repetido (a tela não pode salvar um estado que a sessão não sabe ler); o que já estava em
 * `settings` sobrevive; e `cold_call.roteiro` é o texto do padrão, para o editor antigo e o
 * `PATCH` continuarem vendo o mesmo roteiro.
 */

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const ORG = "22222222-2222-4222-8222-222222222222";

type Linha = Record<string, unknown>;

function banco(settings: Linha | null) {
  let gravado: Linha | null = null;
  // Os filtros do update, na ordem: a rota filtra a org da sessão além do id do funil, e é esse
  // filtro que nenhum outro caso enxergava.
  const filtrosDoUpdate: Array<[string, unknown]> = [];
  const from = (tabela: string) => {
    if (tabela !== "crm_pipelines") throw new Error(`tabela inesperada: ${tabela}`);
    const funil = { id: "funil", organization_id: ORG, is_archived: false, name: "Cold Call", settings };
    return {
      select: () => ({
        eq: () => ({
          eq: () => Promise.resolve({ data: settings ? [funil] : [], error: null }),
        }),
      }),
      update: (dados: { settings: Linha }) => {
        gravado = dados.settings;
        const eq = (coluna: string, valor: unknown) => {
          filtrosDoUpdate.push([coluna, valor]);
          return filtrosDoUpdate.length >= 2 ? Promise.resolve({ error: null }) : { eq };
        };
        return { eq };
      },
    };
  };
  return { from, gravado: () => gravado, filtrosDoUpdate };
}

const roteiro = (id: string, texto = `# ${id}\n- fala`) => ({ id, nome: id, texto });

async function enviar(corpo: unknown) {
  const resposta = await PUT(
    new NextRequest("http://localhost/api/v1/cold-call/roteiros", {
      method: "PUT",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json" },
    }),
  );
  return { status: resposta.status, corpo: (await resposta.json()) as { data?: Linha; error?: { code: string } } };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(moduloLigado).mockResolvedValue(true);
  vi.mocked(requireRole).mockResolvedValue({ ok: true, org: { orgId: ORG }, user: { id: "u", idioma: "pt-BR" } } as never);
});

describe("a lista inválida não é gravada", () => {
  const casos: Array<{ nome: string; corpo: unknown }> = [
    { nome: "lista vazia", corpo: { roteiros: [], roteiro_padrao_id: "a" } },
    { nome: "id repetido", corpo: { roteiros: [roteiro("a"), roteiro("a")], roteiro_padrao_id: "a" } },
    { nome: "padrão fora da lista", corpo: { roteiros: [roteiro("a")], roteiro_padrao_id: "b" } },
    { nome: "id com formato inválido", corpo: { roteiros: [{ id: "A MAIÚSCULA", nome: "x", texto: "y" }], roteiro_padrao_id: "A MAIÚSCULA" } },
    { nome: "texto vazio", corpo: { roteiros: [{ id: "a", nome: "x", texto: " " }], roteiro_padrao_id: "a" } },
  ];

  for (const { nome, corpo } of casos) {
    it(`${nome}: 422, e nada é gravado`, async () => {
      const db = banco({ cold_call: { ativo: true, roteiro: "velho" } });
      vi.mocked(createClient).mockResolvedValue(db as never);
      const r = await enviar(corpo);
      expect(r.status).toBe(422);
      expect(r.corpo.error?.code).toBe("unprocessable_entity");
      expect(db.gravado()).toBeNull();
      expect(audit).not.toHaveBeenCalled();
    });
  }
});

describe("sem funil de cold call", () => {
  it("responde 404", async () => {
    vi.mocked(createClient).mockResolvedValue(banco(null) as never);
    const r = await enviar({ roteiros: [roteiro("a")], roteiro_padrao_id: "a" });
    expect(r.status).toBe(404);
  });
});

describe("a lista válida", () => {
  it("preserva o resto do funil e do módulo, espelha o padrão e audita", async () => {
    const db = banco({
      cold_call: { ativo: true, roteiro: "velho", gravacao: { ativa: false } },
      lost_reasons: ["Número errado"],
    });
    vi.mocked(createClient).mockResolvedValue(db as never);

    const r = await enviar({
      roteiros: [roteiro("abertura", "# Abertura"), roteiro("retomada", "# Retomada")],
      roteiro_padrao_id: "retomada",
    });

    expect(r.status).toBe(200);
    expect(r.corpo.data).toMatchObject({ roteiro: "# Retomada", roteiro_padrao_id: "retomada" });
    expect(db.gravado()).toMatchObject({
      lost_reasons: ["Número errado"],
      cold_call: {
        ativo: true,
        roteiro: "# Retomada",
        roteiro_padrao_id: "retomada",
        gravacao: { ativa: false },
        roteiros: [
          { id: "abertura", texto: "# Abertura" },
          { id: "retomada", texto: "# Retomada" },
        ],
      },
    });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "cold_call.scripts_updated", resourceId: "funil" }));
    expect(db.filtrosDoUpdate).toEqual([
      ["id", "funil"],
      ["organization_id", ORG],
    ]);
  });

  it("organization_id no corpo é ignorado: o update filtra a org da sessão", async () => {
    const db = banco({ cold_call: { ativo: true, roteiro: "velho" } });
    vi.mocked(createClient).mockResolvedValue(db as never);

    const r = await enviar({
      roteiros: [roteiro("a")],
      roteiro_padrao_id: "a",
      organization_id: "33333333-3333-4333-8333-333333333333",
    });

    expect(r.status).toBe(200);
    expect(db.filtrosDoUpdate).toEqual([
      ["id", "funil"],
      ["organization_id", ORG],
    ]);
    expect(db.gravado()).not.toHaveProperty("organization_id");
  });
});

describe("o módulo desligado", () => {
  it("responde 404 e não lê o funil", async () => {
    vi.mocked(moduloLigado).mockResolvedValue(false);
    const db = banco({ cold_call: { ativo: true, roteiro: "velho" } });
    vi.mocked(createClient).mockResolvedValue(db as never);
    const r = await enviar({ roteiros: [roteiro("a")], roteiro_padrao_id: "a" });
    expect(r.status).toBe(404);
    expect(db.gravado()).toBeNull();
  });
});
