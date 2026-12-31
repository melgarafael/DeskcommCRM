import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { hashEmail } from "@/lib/audit";
import { tabelasEmMemoria } from "@/tests/helpers/tabelas-em-memoria";

const h = vi.hoisted(() => ({ requireRole: vi.fn(), cliente: null as unknown }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.requireRole }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.cliente }));

import { GET } from "./route";

const ANA = "11111111-1111-4111-8111-111111111111";
const SO_NA_B = "22222222-2222-4222-8222-222222222222";
const SAIU = "33333333-3333-4333-8333-333333333333";
const DAS_DUAS = "44444444-4444-4444-8444-444444444444";
const DA_INSTALACAO = "55555555-5555-4555-8555-555555555555";
const EMAILS: Record<string, string> = { [ANA]: "ana@a.test", [SO_NA_B]: "b@b.test", [SAIU]: "saiu@a.test", [DAS_DUAS]: "duas@a.test", [DA_INSTALACAO]: "dono@a.test" };
const haDias = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const ler = (id: string) => GET(new NextRequest("http://localhost/x"), { params: Promise.resolve({ user_id: id }) });

const linha = (id: string, action: string, dias: number, de: { pessoa?: string; email?: string }) => ({
  id,
  action,
  created_at: haDias(dias),
  actor_ip: "203.0.113.9",
  actor_user_agent: "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36",
  actor_user_id: de.pessoa ?? null,
  "metadata->>email_hash": de.email ? hashEmail(de.email) : null,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.requireRole.mockResolvedValue({ ok: true, user: { id: "adm", idioma: "pt-BR" }, org: { orgId: "org-a" } });
  const { cliente } = tabelasEmMemoria({
    user_organizations: [
      { organization_id: "org-a", user_id: ANA, created_at: haDias(10), accepted_at: haDias(9), revoked_at: null },
      { organization_id: "org-b", user_id: SO_NA_B, created_at: haDias(90), accepted_at: haDias(90), revoked_at: null },
      { organization_id: "org-a", user_id: SAIU, created_at: haDias(90), accepted_at: haDias(90), revoked_at: haDias(1) },
      ...[DAS_DUAS, DA_INSTALACAO].map((user_id) => ({
        organization_id: "org-a", user_id, created_at: haDias(90), accepted_at: haDias(90), revoked_at: null,
      })),
      { organization_id: "org-b", user_id: DAS_DUAS, created_at: haDias(90), accepted_at: haDias(90), revoked_at: null },
    ],
    platform_admins: [{ user_id: DA_INSTALACAO, revoked_at: null }],
    api_audit_log: [
      linha("entrou", "auth.login_success", 1, { pessoa: ANA }),
      linha("errou", "auth.login_failed", 2, { email: EMAILS[ANA] }),
      linha("antes-de-entrar-na-empresa", "auth.login_success", 9.5, { pessoa: ANA }),
      linha("outra-acao", "contact.updated", 1, { pessoa: ANA }),
      linha("da-compartilhada", "auth.login_success", 1, { pessoa: DAS_DUAS }),
      linha("de-outra-pessoa", "auth.login_failed", 1, { email: EMAILS[SO_NA_B] }),
    ],
  });
  h.cliente = {
    ...cliente,
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: EMAILS[id] } }, error: null }) } },
  };
});

describe("últimos acessos de uma pessoa da equipe", () => {
  it("junta entradas e senhas erradas, da mais nova para a mais velha, só desde que ela entrou na empresa", async () => {
    const res = await ler(ANA);
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.map((a: { id: string }) => a.id)).toEqual(["entrou", "errou"]);
    expect(data[0]).toMatchObject({ ip: "203.0.113.9", browser: "Chrome · Windows" });
    expect(h.requireRole).toHaveBeenCalledWith("admin", expect.anything());
  });

  it.each([
    ["de outra empresa", SO_NA_B],
    ["que já saiu", SAIU],
    ["com id torto", "nao-e-uuid"],
  ])("pessoa %s: 404", async (_n, id) => {
    expect((await ler(id)).status).toBe(404);
  });

  it("quem não administra recebe a recusa do papel", async () => {
    h.requireRole.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await ler(ANA)).status).toBe(403);
  });

  it.each([
    ["com acesso ativo em outra empresa", DAS_DUAS],
    ["que administra a instalação", DA_INSTALACAO],
  ])("pessoa %s: recusa, sem acesso nem empresa na resposta", async (_n, id) => {
    const res = await ler(id);
    expect(res.status).toBe(403);
    const corpo = JSON.stringify(await res.json());
    expect(corpo).toContain("administrador da instalação");
    expect(corpo).not.toMatch(/203\.0\.113\.9|org-b/);
  });

  it("a própria pessoa vê os seus", async () => {
    h.requireRole.mockResolvedValue({ ok: true, user: { id: DAS_DUAS, idioma: "pt-BR" }, org: { orgId: "org-a" } });
    const res = await ler(DAS_DUAS);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toHaveLength(1);
  });

  it("falha ao ler o papel na instalação recusa", async () => {
    const cliente = h.cliente as { from: (t: string) => unknown };
    const caida = { in: () => caida, is: async () => ({ data: null, error: { message: "fora do ar" } }) };
    h.cliente = { ...cliente, from: (t: string) => (t === "platform_admins" ? { select: () => caida } : cliente.from(t)) };
    const res = await ler(ANA);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("203.0.113.9");
  });
});
