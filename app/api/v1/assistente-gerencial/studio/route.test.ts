import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { GET } from "./route";
import { idsDeContatosPessoais } from "@/lib/inbox/contatos-pessoais";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/studio/modulo";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/inbox/contatos-pessoais", () => ({
  idsDeContatosPessoais: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/assistente-gerencial/studio/modulo", () => ({
  assistenteHabilitado: vi.fn().mockResolvedValue(true),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
function req(query: string) {
  return new NextRequest(`http://localhost/api/v1/assistente-gerencial/studio?${query}`);
}

describe("GET Studio visual", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      org: { orgId: ORG },
      user: { id: "user" },
    } as never);
    vi.mocked(idsDeContatosPessoais).mockResolvedValue([]);
    vi.mocked(assistenteHabilitado).mockResolvedValue(true);
  });

  it("recusa acesso sem papel antes de abrir o banco", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: new Response(null, { status: 403 }),
    } as never);
    expect((await GET(req("tipo=oportunidades&periodo=30"))).status).toBe(403);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("não expõe a API quando o módulo Studio não está instalado", async () => {
    vi.mocked(assistenteHabilitado).mockResolvedValue(false);
    expect((await GET(req("tipo=oportunidades&periodo=30"))).status).toBe(404);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("recusa filtro e período desconhecidos", async () => {
    expect((await GET(req("tipo=oportunidades&periodo=365&status=open"))).status).toBe(422);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("limita a lista e filtra a organização autenticada no servidor", async () => {
    const filtros: Array<[string, unknown]> = [];
    const consulta = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn(function (this: unknown, campo: string, valor: unknown) {
        filtros.push([campo, valor]);
        return this;
      }),
      gte: vi.fn().mockReturnThis(),
      lt: vi.fn().mockReturnThis(),
      not: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      then(resolve: (value: unknown) => void) {
        resolve({
          data: [
            {
              id: "um",
              title: "Negócio",
              status: "open",
              stage_id: "etapa",
              updated_at: "2026-10-01",
            },
          ],
          error: null,
        });
      },
    };
    vi.mocked(createClient).mockResolvedValue({ from: vi.fn(() => consulta) } as never);
    const resposta = await GET(
      req(
        `tipo=oportunidades&periodo=30&status=open&etapa_id=${ORG}&responsavel_id=${ORG}&sem_atualizacao_dias=7`,
      ),
    );
    expect(resposta.status).toBe(200);
    expect(filtros).toContainEqual(["organization_id", ORG]);
    expect(filtros).toContainEqual(["status", "open"]);
    expect(filtros).toContainEqual(["stage_id", ORG]);
    expect(filtros).toContainEqual(["owner_user_id", ORG]);
    expect(consulta.lt).toHaveBeenCalledWith("updated_at", expect.any(String));
    expect(consulta.limit).toHaveBeenCalledWith(8);
  });

  it("exclui contatos pessoais da consulta de oportunidades", async () => {
    const contato = "33333333-3333-4333-8333-333333333333";
    vi.mocked(idsDeContatosPessoais).mockResolvedValue([contato]);
    const consulta = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      not: vi.fn().mockReturnThis(),
      then(resolve: (value: unknown) => void) {
        resolve({ data: [], error: null });
      },
    };
    vi.mocked(createClient).mockResolvedValue({ from: vi.fn(() => consulta) } as never);
    expect((await GET(req("tipo=oportunidades&periodo=30"))).status).toBe(200);
    expect(consulta.not).toHaveBeenCalledWith("contact_id", "in", `(${contato})`);
  });
});
