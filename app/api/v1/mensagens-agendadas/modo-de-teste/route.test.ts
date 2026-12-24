import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

import { agendadaSeraBarradaPeloModoDeTeste } from "@/lib/agendamento-mensagem/modo-de-teste";
import { GET } from "./route";

const h = vi.hoisted(() => ({ conversa: null as unknown, admin: vi.fn(() => ({})) }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: "u1" }, org: { orgId: "org-1" } }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.admin }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const q = { from: () => q, select: () => q, eq: () => q, maybeSingle: async () => ({ data: h.conversa, error: null }) };
    return q;
  },
}));
vi.mock("@/lib/agendamento-mensagem/modo-de-teste", () => ({ agendadaSeraBarradaPeloModoDeTeste: vi.fn() }));

const ID = "3f1c9b7e-0000-4000-8000-000000000001";
const chamar = (id = ID) =>
  GET(new NextRequest(`http://localhost/api/v1/mensagens-agendadas/modo-de-teste?conversation_id=${id}`));

beforeEach(() => {
  vi.clearAllMocks();
  h.conversa = { id: ID, contact_id: "c1", channel_session_id: "s1" };
  vi.mocked(agendadaSeraBarradaPeloModoDeTeste).mockResolvedValue(true);
});

it("responde só o booleano, para a conversa que a sessão enxerga", async () => {
  const res = await chamar();
  expect(res.status).toBe(200);
  expect((await res.json()).data).toEqual({ sera_barrada: true });
  expect(vi.mocked(agendadaSeraBarradaPeloModoDeTeste).mock.calls[0]![1]).toEqual({
    organizationId: "org-1", conversationId: ID, contactId: "c1", channelSessionId: "s1",
  });
});

it("conversa que a sessão não enxerga: 404, sem usar o acesso do servidor", async () => {
  h.conversa = null;
  expect((await chamar()).status).toBe(404);
  expect(h.admin).not.toHaveBeenCalled();
});

it("id inválido: 422", async () => {
  expect((await chamar("x")).status).toBe(422);
});

it("leitura que falhou: 500, nunca 'não será barrada'", async () => {
  vi.mocked(agendadaSeraBarradaPeloModoDeTeste).mockRejectedValue(new Error("sem banco"));
  expect((await chamar()).status).toBe(500);
});
