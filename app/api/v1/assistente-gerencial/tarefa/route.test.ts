// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, it, expect, vi } from "vitest";
import { POST } from "./route";
import { consultarVinculos } from "@/lib/assistente-gerencial/vinculos-da-tarefa";
vi.mock("@/lib/assistente-gerencial/vinculos-da-tarefa", () => ({ consultarVinculos: vi.fn() }));
import { POST as nativa } from "@/app/api/v1/tasks/route";
import { requireRole } from "@/lib/auth/require-role";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
vi.mock("@/app/api/v1/tasks/route", () => ({ POST: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({ assistenteHabilitado: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
function req(headers: Record<string, string> = {}, campos = {}) {
  return new NextRequest("http://localhost/api/v1/assistente-gerencial/tarefa", {
    method: "POST",
    headers: {
      "x-assistente-empresa": "empresa",
      "x-assistente-usuario": "gestor",
      "Idempotency-Key": "11111111-1111-4111-8111-111111111111",
      ...headers,
    },
    body: JSON.stringify({ title: "Retornar", ...campos }),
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
const contact_id = "22222222-2222-4222-8222-222222222222";
const lead_id = "33333333-3333-4333-8333-333333333333";
const vinculo = { contact_id, lead_id, contato: "Ana", negocio: "Proposta" };
it("bloqueia um ID que não corresponde ao cadastro revisto", async () => {
  expect((await POST(req({}, { contact_id: lead_id, lead_id, vinculo }))).status).toBe(422);
  expect(nativa).not.toHaveBeenCalled();
});
it.each([{ erro: "restrito" }, { opcoes: [{ ...vinculo, contato: "Outro nome" }] }])(
  "bloqueia vínculo alterado ou inacessível depois da revisão",
  async (resultado) => {
    vi.mocked(consultarVinculos).mockResolvedValue(resultado);
    expect((await POST(req({}, { contact_id, lead_id, vinculo }))).status).toBe(409);
    expect(nativa).not.toHaveBeenCalled();
  },
);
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

it("preserva o retorno da criação sem confundir aceite com releitura", async () => {
  const data = { task: { id: lead_id } };
  vi.mocked(nativa).mockResolvedValueOnce(Response.json({ data }, { status: 201 }));
  const resposta = await POST(req());
  expect(resposta.status).toBe(201);
  expect(await resposta.json()).toEqual({ data, meta: { resultado: { estado: "aceito" } } });
});
