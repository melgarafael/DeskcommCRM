import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { buscarNegociosParaProposta } from "@/lib/propostas/buscar-negocios";
import { sePropostasDesligadas } from "@/lib/propostas/porta";

import { GET } from "./route";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/propostas/buscar-negocios", () => ({ buscarNegociosParaProposta: vi.fn() }));
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => "sessao") }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));

const pedir = (query: string) => GET(new NextRequest(`http://localhost/api/v1/proposals/negocios${query}`));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "u", idioma: "pt-BR" },
    org: { orgId: "org-a" },
  } as never);
  vi.mocked(sePropostasDesligadas).mockResolvedValue(null);
});

describe("GET /api/v1/proposals/negocios", () => {
  it("busca na organização da sessão, ignorando a que vier na URL", async () => {
    vi.mocked(buscarNegociosParaProposta).mockResolvedValue([]);
    const res = await pedir("?q=%20maria%20&organization_id=org-b");
    expect(res.status).toBe(200);
    expect(vi.mocked(buscarNegociosParaProposta).mock.calls[0]!.slice(1)).toEqual(["org-a", "maria"]);
  });

  it("sem papel, não consulta", async () => {
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) } as never);
    expect((await pedir("")).status).toBe(403);
    expect(buscarNegociosParaProposta).not.toHaveBeenCalled();
  });

  it("propostas desligadas: 404, sem consultar", async () => {
    vi.mocked(sePropostasDesligadas).mockResolvedValue(new Response(null, { status: 404 }) as never);
    expect((await pedir("")).status).toBe(404);
    expect(buscarNegociosParaProposta).not.toHaveBeenCalled();
  });

  it("falha do banco vira 500, não lista vazia", async () => {
    vi.mocked(buscarNegociosParaProposta).mockRejectedValue({ message: "boom" });
    expect((await pedir("?q=x")).status).toBe(500);
  });
});
