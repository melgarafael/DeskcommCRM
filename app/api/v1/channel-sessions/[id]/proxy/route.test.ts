import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { audit } from "@/lib/audit";
import { fail } from "@/lib/api/wrappers";
import { getWahaClient } from "@/lib/waha/client";
import { GET, PATCH } from "./route";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/waha/client", () => ({ getWahaClient: vi.fn() }));

const org = "11111111-1111-4111-8111-111111111111";
const canal = "22222222-2222-4222-8222-222222222222";
const contexto = { params: Promise.resolve({ id: canal }) };
const req = (body: unknown) => new NextRequest(`http://localhost/api/v1/channel-sessions/${canal}/proxy`, {
  method: "PATCH",
  body: JSON.stringify(body),
});

let linha: Record<string, unknown>;
let settings: Record<string, unknown>;
let updates: Record<string, unknown>[];

/** Duas tabelas, o mesmo construtor encadeável — a rota lê `channel_sessions` e `organizations`. */
function banco() {
  return {
    from: (tabela: string) => {
      const filtros: Record<string, unknown> = {};
      const alvo = () => (tabela === "organizations" ? { settings } : linha);
      const builder = {
        select: () => builder,
        update: (patch: Record<string, unknown>) => {
          if (tabela === "channel_sessions") updates.push(patch);
          else settings = patch.settings as Record<string, unknown>;
          return builder;
        },
        eq: (k: string, v: unknown) => { filtros[k] = v; return builder; },
        is: (k: string, v: unknown) => { filtros[k] = v; return builder; },
        maybeSingle: async () => {
          const alvoAtual = alvo() as Record<string, unknown>;
          // A organização da linha importa: sem esta comparação o teste do canal
          // de OUTRA empresa passaria sem provar nada.
          const bate = Object.entries(filtros).every(([k, v]) => v === null || alvoAtual[k] === v);
          return { data: bate ? alvoAtual : null, error: null };
        },
      };
      return builder;
    },
  } as unknown as ReturnType<typeof createAdminClient>;
}

beforeEach(() => {
  vi.clearAllMocks();
  linha = {
    id: canal,
    organization_id: org,
    archived_at: null,
    metadata: { guardar_historico: true },
    waha_session_name: "owned",
    status: "WORKING",
  };
  settings = { prospecting: { provider: "scavio" } };
  updates = [];
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: org, idioma: "pt-BR" },
    org: { orgId: org, role: "admin" },
  } as Awaited<ReturnType<typeof requireRole>>);
  vi.mocked(createAdminClient).mockReturnValue(banco());
  vi.mocked(getWahaClient).mockReturnValue({ convergirConfigDaSessao: vi.fn(async () => true) } as unknown as ReturnType<typeof getWahaClient>);
});

describe("proxy de saída por número (#4916)", () => {
  it("exige admin: sem papel, nem lê nem grava", async () => {
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: fail("forbidden", "Acesso negado.", 403) });
    expect((await GET(req({}), contexto)).status).toBe(403);
    expect((await PATCH(req({ endereco: "http://198.51.100.10:3128" }), contexto)).status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("GET devolve o efetivo SEM a senha do proxy", async () => {
    linha.metadata = {
      proxy: { scheme: "socks5", servidor: "203.0.113.7:1080", usuario: "numero", senha: "segredo-do-numero" },
    };
    const res = await GET(req({}), contexto);
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.data.efetivo).toEqual({
      endereco: "socks5://203.0.113.7:1080",
      scheme: "socks5",
      servidor: "203.0.113.7:1080",
      usuario: "numero",
      tem_senha: true,
    });
    expect(JSON.stringify(corpo)).not.toContain("segredo-do-numero");
    expect(corpo.data.proprio).not.toHaveProperty("senha");
  });

  it("PATCH recusa proxy malformado com 422 em pt-BR e NÃO grava nem audita", async () => {
    const res = await PATCH(req({ endereco: "socks5://" }), contexto);
    expect(res.status).toBe(422);
    const corpo = await res.json();
    expect(corpo.error.message).toContain("Endereço de proxy inválido");
    expect(updates).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("canal WORKING NÃO é reconfigurado sem confirmação — grava e avisa", async () => {
    const res = await PATCH(req({ endereco: "http://198.51.100.10:3128" }), contexto);
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.data).toMatchObject({ aplicado: false, motivo: "working_sem_confirmacao", origem: "numero" });
    expect(updates).toHaveLength(1);
    expect(getWahaClient().convergirConfigDaSessao).not.toHaveBeenCalled();
  });

  it("com confirmação explícita, WORKING é reconfigurado", async () => {
    const res = await PATCH(req({ endereco: "http://198.51.100.10:3128", confirmar_reconexao: true }), contexto);
    expect(res.status).toBe(200);
    expect((await res.json()).data.aplicado).toBe(true);
    expect(getWahaClient().convergirConfigDaSessao).toHaveBeenCalledWith("owned", expect.objectContaining({ forcarProxy: true }));
  });

  it("canal de outra organização responde 404 e não grava", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: org, idioma: "pt-BR" },
      org: { orgId: canal, role: "admin" },
    } as Awaited<ReturnType<typeof requireRole>>);
    expect((await GET(req({}), contexto)).status).toBe(404);
    expect((await PATCH(req({ endereco: "http://198.51.100.10:3128" }), contexto)).status).toBe(404);
    expect(updates).toHaveLength(0);
  });
});