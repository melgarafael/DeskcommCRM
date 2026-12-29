/**
 * A fonte de captação aponta para funil e etapa da própria organização, na criação e na
 * edição, e só a organização dona a altera ou remove. O cliente falso aplica os filtros.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cadeiasForaDaOrganizacao, criarClienteAdminFalso } from "@/tests/unit/helpers/cliente-admin-falso";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ORG, OUTRA, FONTE, FONTE_DA_OUTRA] = [id(1), id(2), id(3), id(4)];
const [FUNIL, FUNIL_B, FUNIL_DA_OUTRA] = [id(11), id(12), id(13)];
const [ETAPA, ETAPA_B, ETAPA_ARQUIVADA, ETAPA_DA_OUTRA] = [id(21), id(22), id(23), id(24)];

const h = vi.hoisted(() => ({ cliente: null as unknown }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: id(5), idioma: "pt-BR" }, org: { orgId: ORG, role: "manager" } }),
}));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.cliente }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.cliente }));

import { DELETE, PATCH } from "@/app/api/v1/webhook-sources/[id]/route";

let db: ReturnType<typeof criarClienteAdminFalso>;
const ctx = (fonte: string) => ({ params: Promise.resolve({ id: fonte }) });
const pedido = (metodo: string, corpo?: unknown) =>
  new NextRequest("http://localhost/x", { method: metodo, body: corpo ? JSON.stringify(corpo) : undefined });
const patch = (corpo: unknown, fonte = FONTE) => PATCH(pedido("PATCH", corpo), ctx(fonte));
const destino = () => {
  const f = db.linhas.webhook_sources!.find((l) => l.id === FONTE)!;
  return [f.default_pipeline_id, f.default_stage_id];
};

beforeEach(() => {
  const fonte = { secret_encrypted: null, meta_page_id: null, meta_page_token_encrypted: null, meta_lead_retrieval: false };
  db = criarClienteAdminFalso({
    orgDona: ORG,
    linhas: {
      webhook_sources: [
        { ...fonte, id: FONTE, organization_id: ORG, default_pipeline_id: FUNIL, default_stage_id: ETAPA },
        { ...fonte, id: FONTE_DA_OUTRA, organization_id: OUTRA, default_pipeline_id: FUNIL_DA_OUTRA, default_stage_id: ETAPA_DA_OUTRA },
      ],
      crm_pipelines: [
        { id: FUNIL, organization_id: ORG },
        { id: FUNIL_B, organization_id: ORG },
        { id: FUNIL_DA_OUTRA, organization_id: OUTRA },
      ],
      crm_stages: [
        { id: ETAPA, organization_id: ORG, pipeline_id: FUNIL, is_archived: false },
        { id: ETAPA_B, organization_id: ORG, pipeline_id: FUNIL_B, is_archived: false },
        { id: ETAPA_ARQUIVADA, organization_id: ORG, pipeline_id: FUNIL, is_archived: true },
        { id: ETAPA_DA_OUTRA, organization_id: OUTRA, pipeline_id: FUNIL_DA_OUTRA, is_archived: false },
      ],
    },
  });
  h.cliente = db.cliente;
});

describe("PATCH da fonte de captação", () => {
  it.each([
    ["funil e etapa de outra organização", { default_pipeline_id: FUNIL_DA_OUTRA, default_stage_id: ETAPA_DA_OUTRA }],
    ["só a etapa, de outra organização", { default_stage_id: ETAPA_DA_OUTRA }],
    ["só o funil, sem a etapa dele", { default_pipeline_id: FUNIL_B }],
    ["só a etapa, de outro funil", { default_stage_id: ETAPA_B }],
    ["etapa arquivada", { default_stage_id: ETAPA_ARQUIVADA }],
  ])("recusa %s, e nada é gravado", async (_caso, corpo) => {
    const res = await patch(corpo);
    expect(res.status).toBe(422);
    expect(destino()).toEqual([FUNIL, ETAPA]);
  });

  it("grava funil e etapa da organização, e o resto da fonte sem consultar o funil", async () => {
    expect((await patch({ default_pipeline_id: FUNIL_B, default_stage_id: ETAPA_B })).status).toBe(200);
    expect(destino()).toEqual([FUNIL_B, ETAPA_B]);

    db.cadeias.length = 0;
    expect((await patch({ name: "Landing" })).status).toBe(200);
    expect(db.cadeias.map((c) => c.tabela)).not.toContain("crm_pipelines");
  });
});

describe("DELETE da fonte de captação", () => {
  it("remove a da organização, com a organização em toda consulta", async () => {
    expect((await DELETE(pedido("DELETE"), ctx(FONTE))).status).toBe(204);
    expect(db.linhas.webhook_sources!.map((l) => l.id)).toEqual([FONTE_DA_OUTRA]);
    expect(cadeiasForaDaOrganizacao(db.cadeias, ORG)).toEqual([]);
  });

  it("a de outra organização é 404 e continua lá", async () => {
    expect((await DELETE(pedido("DELETE"), ctx(FONTE_DA_OUTRA))).status).toBe(404);
    expect(db.linhas.webhook_sources).toHaveLength(2);
  });
});
