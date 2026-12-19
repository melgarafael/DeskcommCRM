/**
 * GET /api/v1/pipelines/exportar — o blueprint de FUNIS com as etapas (#1995).
 *
 * O que estes casos provam, e por que nesta forma:
 *
 * 1. O recorte é funil VIVO (`is_archived = false`) da organização ativa, na
 *    ordem do quadro — a asserção é nos FILTROS da consulta, não só no corpo:
 *    exportar arquivado recriaria no destino um quadro que a origem escondeu.
 * 2. O arquivo é o MESMO envelope (`formato`/`versao`), com `tipo: "funis"` e
 *    `funis-AAAA-MM-DD.json` — e o corpo que sai é lido de volta pelo leitor do
 *    import (round-trip de verdade, não só formato).
 * 3. As etapas vão DENTRO do funil, na ordem lida do banco.
 * 4. Organização sem funil responde 409 e não gera arquivo vazio; acima do
 *    teto também recusa, dizendo o limite.
 * 5. O audit registra quantidade — nunca nome de funil nem de etapa.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  guard: vi.fn(),
  audit: vi.fn(),
  from: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.guard }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: h.from }) }));

import { GET } from "@/app/api/v1/pipelines/exportar/route";
import { TETO_DE_ITENS_DO_BLUEPRINT } from "@/lib/templates/blueprint";
import { lerBlueprintDeFunis } from "@/lib/templates/blueprint-de-funis";

const ORG = "c7d40000-0000-4000-8000-000000000031";
const USER = "c7d40000-0000-4000-8000-000000000032";

type Linha = Record<string, unknown>;

function pedido(): NextRequest {
  return new NextRequest("http://localhost/api/v1/pipelines/exportar");
}

const PIPELINES = [
  { id: "p1", name: "Clínica", description: "Entrada", position: 1000 },
  { id: "p2", name: "Retorno", description: null, position: 2000 },
];

const STAGES = [
  {
    pipeline_id: "p1",
    name: "Novo",
    color: "#22c55e",
    is_won: false,
    is_lost: false,
    position: 1000,
  },
  {
    pipeline_id: "p1",
    name: "Ganho",
    color: null,
    is_won: true,
    is_lost: false,
    position: 2000,
  },
  {
    pipeline_id: "p2",
    name: "Aguardando",
    color: "#64748b",
    is_won: false,
    is_lost: false,
    position: 1000,
  },
];

function bancoComEtapas(funis: Linha[], etapas: Linha[]) {
  const result = Promise.resolve({
    data: funis.map((funil) => ({
      ...funil,
      etapas: etapas.filter((etapa) => etapa.pipeline_id === funil.id),
    })),
    error: null,
  });
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    then: result.then.bind(result),
  };
  h.from.mockReturnValue(query);
  return query;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.guard.mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt-BR" },
    org: { orgId: ORG, role: "manager" },
  });
  h.audit.mockResolvedValue(undefined);
});

describe("GET /pipelines/exportar", () => {
  it("lê só os funis vivos da organização ativa, na ordem do quadro", async () => {
    const db = bancoComEtapas(PIPELINES, STAGES);

    await GET(pedido());

    expect(h.from).toHaveBeenCalledWith("crm_pipelines");
    expect(db.select.mock.calls[0]![0]).toContain("etapas:crm_stages!crm_stages_pipeline_id_fkey(");
    expect(db.eq).toHaveBeenCalledWith("organization_id", ORG);
    expect(db.eq).toHaveBeenCalledWith("is_archived", false);
    expect(db.eq).toHaveBeenCalledWith("etapas.organization_id", ORG);
    expect(db.eq).toHaveBeenCalledWith("etapas.is_archived", false);
    expect(db.order.mock.calls).toEqual([
      ["position", { ascending: true }],
      ["id", { ascending: true }],
      ["position", { ascending: true, referencedTable: "etapas" }],
      ["id", { ascending: true, referencedTable: "etapas" }],
    ]);
    expect(db.limit).toHaveBeenCalledWith(TETO_DE_ITENS_DO_BLUEPRINT + 1);
    expect(db.limit).toHaveBeenCalledWith(TETO_DE_ITENS_DO_BLUEPRINT + 1, { referencedTable: "etapas" });
  });

  it("monta o mesmo envelope, com tipo `funis` e as etapas dentro do funil", async () => {
    bancoComEtapas(PIPELINES, STAGES);

    const res = await GET(pedido());
    expect(res.status).toBe(200);

    const corpo = await res.json();
    expect(corpo.formato).toBe("respostas-rapidas.blueprint");
    expect(corpo.versao).toBe(1);
    expect(corpo.tipo).toBe("funis");
    expect(typeof corpo.gerado_em).toBe("string");

    expect(corpo.itens.map((item: Linha) => item.nome)).toEqual(["Clínica", "Retorno"]);
    expect(Object.keys(corpo.itens[0]).sort()).toEqual(["descricao", "etapas", "nome"]);
    expect(corpo.itens[0].etapas.map((etapa: Linha) => etapa.nome)).toEqual(["Novo", "Ganho"]);
    expect(corpo.itens[1].etapas.map((etapa: Linha) => etapa.nome)).toEqual(["Aguardando"]);
    // Nada de id, slug nem posição numérica da origem.
    const texto = JSON.stringify(corpo);
    expect(texto).not.toContain("pipeline_id");
    expect(texto).not.toContain("\"position\"");
    expect(texto).not.toContain("\"id\"");
  });

  it("o arquivo que sai é lido de volta pelo import, com as etapas na mesma ordem", async () => {
    bancoComEtapas(PIPELINES, STAGES);

    const corpo = await (await GET(pedido())).json();
    const lido = lerBlueprintDeFunis(JSON.parse(JSON.stringify(corpo)));

    expect(lido.ok).toBe(true);
    if (!lido.ok) return;
    expect(lido.itens[0]!.etapas.map((etapa) => etapa.nome)).toEqual(["Novo", "Ganho"]);
    expect(lido.itens[0]!.etapas[1]).toMatchObject({ is_won: true, is_lost: false });
  });

  it("sai como download funis-AAAA-MM-DD.json, sem cache", async () => {
    bancoComEtapas(PIPELINES, STAGES);

    const res = await GET(pedido());

    expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="funis-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("organização sem funil responde 409 e não gera arquivo vazio", async () => {
    bancoComEtapas([], []);

    const res = await GET(pedido());

    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("state_conflict");
    expect(res.headers.get("Content-Disposition")).toBeNull();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("funil sem etapa ativa recusa: o import não criaria quadro morto", async () => {
    // `p2` não tem etapa na leitura (todas as dele estão arquivadas).
    bancoComEtapas(PIPELINES, [STAGES[0]!, STAGES[1]!]);

    const res = await GET(pedido());

    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/sem etapas ativas/);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("acima do teto recusa com 409 que diz o limite, sem audit de export", async () => {
    const funis = Array.from({ length: TETO_DE_ITENS_DO_BLUEPRINT + 1 }, (_, i) => ({
      id: `p${i}`,
      name: `Funil ${i}`,
      description: null,
      position: (i + 1) * 1000,
    }));
    bancoComEtapas(funis, []);

    const res = await GET(pedido());

    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toContain(String(TETO_DE_ITENS_DO_BLUEPRINT));
    expect(h.audit).not.toHaveBeenCalled();
  });

  it.each([
    [TETO_DE_ITENS_DO_BLUEPRINT, 200],
    [TETO_DE_ITENS_DO_BLUEPRINT + 1, 409],
  ])("checks the per-pipeline limit (%i stages, HTTP %i)", async (count, status) => {
    const stages = Array.from({ length: count }, (_, i) => ({
      ...STAGES[0]!, name: `Stage ${i + 1}`,
    }));
    bancoComEtapas([PIPELINES[0]!], stages);

    const res = await GET(pedido());

    expect(res.status).toBe(status);
    if (status === 409) expect(h.audit).not.toHaveBeenCalled();
  });

  it("keeps every stage when the organization has more than 1,000 across its pipelines", async () => {
    const pipelines = Array.from({ length: 6 }, (_, i) => ({
      ...PIPELINES[0]!, id: `p${i}`, name: `Pipeline ${i}`,
    }));
    const stages = pipelines.flatMap((pipeline) => Array.from({ length: 180 }, (_, i) => ({
      ...STAGES[0]!, pipeline_id: pipeline.id, position: i, name: `Stage ${i + 1}`,
    })));
    bancoComEtapas(pipelines, stages);
    const res = await GET(pedido());

    expect(res.status).toBe(200);
    const imported = lerBlueprintDeFunis(await res.json());
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    const expected = Array.from({ length: 180 }, (_, i) => `Stage ${i + 1}`);
    expect(imported.itens).toHaveLength(6);
    for (const pipeline of imported.itens) {
      expect(pipeline.etapas.map((stage) => stage.nome)).toEqual(expected);
    }
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ total: 6, etapas: 1080 }) }),
    );
  });

  it("o audit conta funis e etapas, sem guardar nomes", async () => {
    bancoComEtapas(PIPELINES, STAGES);

    await GET(pedido());

    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "pipeline.exported",
        organizationId: ORG,
        resourceType: "crm_pipeline",
        metadata: expect.objectContaining({ total: 2, etapas: 3 }),
      }),
    );
    const registrado = JSON.stringify(h.audit.mock.calls[0]?.[0]);
    expect(registrado).not.toContain("Clínica");
    expect(registrado).not.toContain("Aguardando");
  });

  it("propaga a recusa do requireRole sem tocar no banco", async () => {
    h.guard.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: { code: "forbidden_role" } }), {
        status: 403,
      }),
    });

    const res = await GET(pedido());

    expect(res.status).toBe(403);
    expect(h.from).not.toHaveBeenCalled();
  });
});
