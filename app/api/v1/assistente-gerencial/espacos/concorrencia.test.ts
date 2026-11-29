import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { PUT } from "./[id]/route";

const m = vi.hoisted(() => ({ from: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: async () => ({ ok: true, org: { orgId: "empresa" }, user: { id: "gestor" } }) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/assistente-gerencial/studio/modulo", () => ({ assistenteHabilitado: async () => true }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: m.from }) }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));

it.each([true, false])("só confirma e audita a gravação que encontrou a versão esperada (%s)", async (encontrou) => {
  const id = "cccccccc-1111-4000-8000-000000000001";
  const versao = "2026-11-01T10:00:00.000001+00:00";
  const q = { update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
    maybeSingle: async () => ({ data: encontrou ? { id } : null, error: null }) };
  m.from.mockReturnValue(q);
  m.audit.mockClear();
  const req = new NextRequest("http://localhost/api/v1/assistente-gerencial/espacos/" + id, {
    method: "PUT", body: JSON.stringify({ name: "Teste", graph: { nodes: [], edges: [] },
      viewport: { x: 0, y: 0, zoom: 1 }, connection_style: "angular", versao_esperada: versao }),
  });
  const resposta = await PUT(req, { params: Promise.resolve({ id }) });
  expect(q.eq.mock.calls).toEqual([["organization_id", "empresa"], ["id", id], ["updated_at", versao]]);
  expect(resposta.status).toBe(encontrou ? 200 : 409);
  expect(m.audit).toHaveBeenCalledTimes(encontrou ? 1 : 0);
});
