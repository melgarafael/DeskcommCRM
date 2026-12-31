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
const EMAILS: Record<string, string> = { [ANA]: "ana@a.test", [SO_NA_B]: "b@b.test", [SAIU]: "saiu@a.test" };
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
    ],
    api_audit_log: [
      linha("entrou", "auth.login_success", 1, { pessoa: ANA }),
      linha("errou", "auth.login_failed", 2, { email: EMAILS[ANA] }),
      linha("antes-de-entrar-na-empresa", "auth.login_success", 9.5, { pessoa: ANA }),
      linha("outra-acao", "contact.updated", 1, { pessoa: ANA }),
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
});
