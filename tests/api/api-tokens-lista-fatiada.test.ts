import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { bancoFalso, type Linha } from "../helpers/postgrest-de-tokens";

let tokens: Linha[] = [];

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: "org-a" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => bancoFalso({ api_tokens: tokens }).cliente,
}));

import { GET } from "@/app/api/v1/settings/api-tokens/route";
import { buildEphemeralPrefix } from "@/lib/ai/runtime/mcp_token";

const token = (id: string, campos: Linha = {}): Linha => ({
  id,
  organization_id: "org-a",
  name: "Zapier",
  prefix: "dsk_4f8a21c7",
  created_at: "2026-12-30T00:00:00Z",
  ...campos,
});

async function listar(): Promise<string[]> {
  const resposta = await GET(new NextRequest("http://localhost/api/v1/settings/api-tokens"));
  expect(resposta.status).toBe(200);
  return ((await resposta.json()) as { data: Array<{ id: string }> }).data.map((t) => t.id);
}

beforeEach(() => {
  tokens = [];
});

describe("GET de tokens", () => {
  it("inclui registros além da primeira fatia de mil", async () => {
    tokens = Array.from({ length: 1001 }, (_, i) => token(`id-${String(i).padStart(4, "0")}`));
    const ids = await listar();
    expect(ids).toHaveLength(1001);
    expect(ids[1000]).toBe("id-1000");
  });

  it("deixa de fora os temporários do agente, com o prefixo que o servidor gera (#7415)", async () => {
    tokens = [
      token("da-pessoa"),
      ...Array.from({ length: 2936 }, (_, i) =>
        token(`run-${i}`, { name: `agent-run:${i}`, prefix: buildEphemeralPrefix("9f3c1a2b-0000-4000-8000-000000000000") }),
      ),
    ];
    expect(await listar()).toEqual(["da-pessoa"]);
  });

  it("o token de pessoa com nome e escopos de temporário continua na lista", async () => {
    tokens = [token("imitador", { name: "agent-run:x", scopes: ["actor:ai_agent", "agent_run:x"] })];
    expect(await listar()).toEqual(["imitador"]);
  });
});
