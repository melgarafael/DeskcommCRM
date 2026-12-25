// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, it, expect, vi } from "vitest";
import { POST } from "./route";
import { POST as nativa } from "@/app/api/v1/tasks/route";
import { requireRole } from "@/lib/auth/require-role";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
vi.mock("@/app/api/v1/tasks/route", () => ({ POST: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({ assistenteHabilitado: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
function req(headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/v1/assistente-gerencial/tarefa", {
    method: "POST",
    headers: {
      "x-assistente-empresa": "empresa",
      "x-assistente-usuario": "gestor",
      "Idempotency-Key": "11111111-1111-4111-8111-111111111111",
      ...headers,
    },
    body: JSON.stringify({ title: "Retornar" }),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: "empresa" },
    user: { id: "gestor" },
  } as never);
  vi.mocked(assistenteHabilitado).mockResolvedValue(true);
});
it.each([
  ["x-assistente-empresa", "outra", 409],
  ["x-assistente-usuario", "outro", 409],
  ["Idempotency-Key", "", 422],
  ["Authorization", "Bearer exemplo", 409],
] as const)("recusa %s antes de gravar", async (k, v, status) => {
  expect((await POST(req({ [k]: v }))).status).toBe(status);
  expect(nativa).not.toHaveBeenCalled();
});
it("confere novamente a ativação ao salvar", async () => {
  vi.mocked(assistenteHabilitado).mockResolvedValue(false);
  expect((await POST(req())).status).toBe(404);
  expect(nativa).not.toHaveBeenCalled();
});
it("delega a mesma confirmação à rota nativa, inclusive a chave de repetição", async () => {
  const r = req();
  vi.mocked(nativa).mockResolvedValue(new Response(null, { status: 201 }));
  expect((await POST(r)).status).toBe(201);
  expect(nativa).toHaveBeenCalledExactlyOnceWith(r);
});
