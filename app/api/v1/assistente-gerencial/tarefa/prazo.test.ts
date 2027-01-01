// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PATCH } from "./route";
import { createClient } from "@/lib/supabase/server";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({ assistenteHabilitado: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

const acesso = { ok: true, org: { orgId: "empresa" }, user: { id: "gestor" } };
const id = "33333333-3333-4333-8333-333333333333";
const versao = "2026-12-13T17:21:30.123456+00:00",
  anterior = "2040-01-14T18:00:00+00:00",
  novo = "2040-01-15T19:00:00.000Z";
function confirmar(campos = {}, headers = {}) {
  return PATCH(
    new NextRequest("http://localhost/api/v1/assistente-gerencial/tarefa", {
      method: "PATCH",
      headers: { "x-assistente-empresa": "empresa", "x-assistente-usuario": "gestor", ...headers },
      body: JSON.stringify({ id, anterior, versao, novo, ...campos }),
    }),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue(acesso as never);
  vi.mocked(assistenteHabilitado).mockResolvedValue(true);
});
it.each([
  { novo: "2000-01-01T00:00:00Z" },
  { novo: "2040-01-14T18:00:00Z" },
  { novo: "amanhã" },
  { versao: null },
  { id: "abc" },
  { status: "done" },
  { assigned_to: "outra" },
])("recusa edição inválida ou fora do prazo: %j", async (campos) => {
  expect((await confirmar(campos)).status).toBe(422);
  expect(createClient).not.toHaveBeenCalled();
});
it("recusa token, sessão divergente, suporte de leitura, módulo desligado e perda de permissão", async () => {
  expect((await confirmar({}, { "x-assistente-empresa": "outra" })).status).toBe(409);
  expect((await confirmar({}, { authorization: "Bearer teste" })).status).toBe(409);
  vi.mocked(requireSupportWrite).mockResolvedValueOnce(
    new Response(null, { status: 403 }) as never,
  );
  expect((await confirmar()).status).toBe(403);
  vi.mocked(assistenteHabilitado).mockResolvedValueOnce(false);
  expect((await confirmar()).status).toBe(404);
  vi.mocked(requireRole)
    .mockResolvedValueOnce(acesso as never)
    .mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) } as never);
  expect((await confirmar()).status).toBe(403);
  expect(createClient).not.toHaveBeenCalled();
});
it.each([false, true])(
  "confere a versão na própria escrita nativa e audita só a mudança efetiva (conflito %s)",
  async (conflito) => {
    const leitura = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { status: "pending", due_date: anterior } }),
    };
    const escrita = {
      update: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      single: vi
        .fn()
        .mockResolvedValue(
          conflito
            ? { error: { code: "PGRST116" } }
            : { data: { id, due_date: novo, updated_at: "v2", description: "privado" } },
        ),
    };
    vi.mocked(createClient).mockResolvedValue({
      from: vi.fn().mockReturnValueOnce(leitura).mockReturnValueOnce(escrita),
    } as never);
    const resposta = await confirmar();
    expect(escrita.update).toHaveBeenCalledExactlyOnceWith({ due_date: novo });
    expect(escrita.eq.mock.calls).toEqual([
      ["id", id],
      ["organization_id", "empresa"],
      ["assigned_to", "gestor"],
      ["updated_at", versao],
      ["due_date", anterior],
    ]);
    expect(escrita.is.mock.calls).toEqual([
      ["recurrence", null],
      ["recurrence_source_id", null],
    ]);
    expect(escrita.in).toHaveBeenCalledWith("status", ["pending", "in_progress"]);
    if (conflito) {
      expect(resposta.status).toBe(409);
      expect(audit).not.toHaveBeenCalled();
    } else {
      expect((await resposta.json()).data).toEqual({ id, versao: "v2" });
      expect(audit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          action: "crm_task.updated",
          organizationId: "empresa",
          actorUserId: "gestor",
          metadata: { campos: ["due_date"], prazo_anterior: anterior, prazo_novo: novo },
        }),
      );
    }
  },
);
