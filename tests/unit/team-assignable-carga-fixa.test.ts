/**
 * GET /api/v1/team/assignable — os destinos de transferência não podem custar
 * uma ida ao GoTrue por pessoa (#4326, item 3).
 *
 * O defeito medido: a rota já sabia QUEM é da equipe numa consulta a
 * `user_organizations`, mas resolvia o nome de cada membro com
 * `auth.admin.getUserById` — uma chamada HTTP ao endpoint admin do GoTrue por
 * pessoa. Com 20 pessoas na equipe, abrir o seletor de responsável (funil e
 * Inbox) custava 20 chamadas; com 50, 50. O nome já está no banco, e a fatia 3
 * da #4326 criou `fn_nomes_dos_membros(p_org, p_ids)` justamente para resolvê-lo
 * numa consulta só (lib/users/nome-do-atendente.ts).
 *
 * Este teste mede a CONTAGEM, não a opinião: o dublê conta cada
 * `getUserById` e cada `rpc`, e a rota REAL é chamada com o `requireRole`
 * mockado. O dublê da função SQL reproduz a regra dela (só quem tem vínculo com
 * a `p_org` ganha linha), então o mapa de nomes continua sendo medido.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";

const servico = vi.hoisted(() => ({ ligado: true, admin: vi.fn() }));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: servico.admin }));
vi.mock("@/lib/audit", () => ({ isServiceRoleConfigured: () => servico.ligado }));

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";

function usuario(): AuthUser {
  return {
    id: USER_ID,
    email: "gestor@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR",
    organizations: [{ organization_id: ORG_ID, organization_name: "Org", role: "manager" }],
  } as AuthUser;
}

interface Membros {
  user_id: string;
  role: string;
  nome: string | null;
}

/**
 * Admin client de mentira. `from("user_organizations")` devolve o roster;
 * `rpc("fn_nomes_dos_membros")` devolve SÓ quem está no roster pedido — a mesma
 * regra de vínculo da função real; `auth.admin.getUserById` conta as idas ao
 * GoTrue e responde o nome, para o RED falhar pela CONTAGEM e não por um nome
 * faltando.
 */
function adminFake(membros: Membros[]) {
  const chamadasGetUser: string[] = [];
  const chamadasRpc: Array<{ funcao: string; args: Record<string, unknown> }> = [];

  const cadeia = {
    select: () => cadeia,
    eq: () => cadeia,
    is: () => cadeia,
    not: () => cadeia,
    neq: () => cadeia,
    order: () => Promise.resolve({
      data: membros.map(({ user_id, role }) => ({ user_id, role })),
      error: null,
    }),
  };

  return {
    chamadasGetUser,
    chamadasRpc,
    client: {
      from: (tabela: string) => {
        if (tabela !== "user_organizations") throw new Error(`tabela inesperada: ${tabela}`);
        return { select: () => cadeia };
      },
      rpc: async (funcao: string, args: Record<string, unknown>) => {
        chamadasRpc.push({ funcao, args });
        if (funcao !== "fn_nomes_dos_membros") {
          return { data: null, error: { message: `rpc inesperado: ${funcao}` } };
        }
        const ids = (args.p_ids ?? []) as string[];
        const linhas = membros
          .filter((m) => ids.includes(m.user_id))
          .map((m) => ({ user_id: m.user_id, full_name: m.nome, email: `${m.user_id}@exemplo.com` }));
        return { data: linhas, error: null };
      },
      auth: {
        admin: {
          getUserById: async (id: string) => {
            chamadasGetUser.push(id);
            const m = membros.find((x) => x.user_id === id);
            return { data: { user: m ? { id, email: `${id}@exemplo.com`, user_metadata: { full_name: m.nome } } : null }, error: null };
          },
        },
      },
    },
  };
}

function permitido(): void {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: usuario(),
    org: { orgId: ORG_ID, name: "Org", role: "manager" },
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  servico.ligado = true;
});

describe("GET /api/v1/team/assignable — carga fixa por usuário", () => {
  it("os nomes saem numa consulta só: ZERO idas ao GoTrue, uma RPC por requisição", async () => {
    permitido();
    const { client, chamadasGetUser, chamadasRpc } = adminFake([
      { user_id: "aaaaaaaa-0000-4000-8000-000000000001", role: "agent", nome: "Ana" },
      { user_id: "aaaaaaaa-0000-4000-8000-000000000002", role: "agent", nome: "Bruno" },
      { user_id: "aaaaaaaa-0000-4000-8000-000000000003", role: "manager", nome: "Carla" },
    ]);
    servico.admin.mockReturnValue(client);

    const { GET } = await import("@/app/api/v1/team/assignable/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/team/assignable"));
    expect(res.status).toBe(200);

    const corpo = (await res.json()) as { data: Array<Record<string, unknown>> };
    expect(corpo.data.map((m) => m.full_name)).toEqual(["Ana", "Bruno", "Carla"]);

    expect(
      chamadasGetUser,
      `a rota pediu ${chamadasGetUser.length} nomes ao GoTrue (uma chamada por pessoa); ` +
        "deveria ser 0, com UMA consulta a fn_nomes_dos_membros",
    ).toHaveLength(0);

    expect(
      chamadasRpc,
      `a rota fez ${chamadasRpc.length} consultas a fn_nomes_dos_membros; deveria ser 1`,
    ).toHaveLength(1);
    expect(chamadasRpc[0]?.funcao).toBe("fn_nomes_dos_membros");
    expect(chamadasRpc[0]?.args).toMatchObject({
      p_org: ORG_ID,
      p_ids: [
        "aaaaaaaa-0000-4000-8000-000000000001",
        "aaaaaaaa-0000-4000-8000-000000000002",
        "aaaaaaaa-0000-4000-8000-000000000003",
      ],
    });
  });

  it("com 50 membros a conta continua sendo 0 HTTP e 1 RPC (antes: 50 idas ao GoTrue)", async () => {
    permitido();
    const membros: Membros[] = Array.from({ length: 50 }, (_, i) => ({
      user_id: `bbbbbbbb-0000-4000-8000-${String(i).padStart(12, "0")}`,
      role: "agent",
      nome: `Pessoa ${i + 1}`,
    }));
    const { client, chamadasGetUser, chamadasRpc } = adminFake(membros);
    servico.admin.mockReturnValue(client);

    const { GET } = await import("@/app/api/v1/team/assignable/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/team/assignable"));
    expect(res.status).toBe(200);

    const corpo = (await res.json()) as { data: Array<Record<string, unknown>> };
    expect(corpo.data).toHaveLength(50);
    expect(corpo.data[49]?.full_name).toBe("Pessoa 50");
    expect(
      chamadasGetUser,
      `50 membros custaram ${chamadasGetUser.length} chamadas a /admin/users/{id}; deveria ser 0`,
    ).toHaveLength(0);
    expect(chamadasRpc).toHaveLength(1);
  });

  it("nome ausente continua nulo, sem inventar rótulo (a ausência é a resposta)", async () => {
    permitido();
    const { client, chamadasGetUser } = adminFake([
      { user_id: "cccccccc-0000-4000-8000-000000000001", role: "agent", nome: "Ana" },
      { user_id: "cccccccc-0000-4000-8000-000000000002", role: "agent", nome: null },
    ]);
    servico.admin.mockReturnValue(client);

    const { GET } = await import("@/app/api/v1/team/assignable/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/team/assignable"));

    const corpo = (await res.json()) as { data: Array<Record<string, unknown>> };
    expect(corpo.data.map((m) => m.full_name)).toEqual(["Ana", null]);
    expect(chamadasGetUser).toHaveLength(0);
  });

  it("degradação sem service role continua declarada: nomes nulos, nenhuma consulta", async () => {
    permitido();
    servico.ligado = false;
    const sessao = adminFake([{ user_id: "dddddddd-0000-4000-8000-000000000001", role: "agent", nome: "Ana" }]);
    vi.mocked(createClient).mockResolvedValue(sessao.client as never);

    const { GET } = await import("@/app/api/v1/team/assignable/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/team/assignable"));

    const corpo = (await res.json()) as { data: Array<Record<string, unknown>> };
    expect(corpo.data).toEqual([{ user_id: "dddddddd-0000-4000-8000-000000000001", role: "agent", full_name: null }]);
    expect(sessao.chamadasGetUser).toHaveLength(0);
    expect(sessao.chamadasRpc).toHaveLength(0);
  });
});
