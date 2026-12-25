/**
 * O TOKEN NÃO ALCANÇA CONTATO PESSOAL PELO ENDEREÇO (`lib/api/recurso-pessoal.ts`).
 *
 * Contato pessoal é lido só pela pessoa que o marcou, e token não é pessoa. A tabela de recursos é
 * escrita aqui à mão, e não importada: tirar um recurso da guarda deixa este arquivo vermelho.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";

import { criarClienteAdminFalso } from "../../tests/unit/helpers/cliente-admin-falso";
import { resolveAuthDual } from "./auth-dual";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({ session: true })) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/mcp/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/mcp/auth")>("@/lib/mcp/auth");
  return { ...actual, validateBearerToken: vi.fn() };
});
const { validateBearerToken } = await import("@/lib/mcp/auth");

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const COMUM = "11111111-1111-4111-8111-111111111111";
const PESSOAL = "22222222-2222-4222-8222-22222222222a";
const INEXISTENTE = "33333333-3333-4333-8333-333333333333";
const DA_OUTRA_ORG = "44444444-4444-4444-8444-444444444444";

const RECURSOS: ReadonlyArray<[recurso: string, tabela: string, coluna: string]> = [
  ["contacts", "contacts", "is_personal"],
  ["leads", "crm_leads", "contato_pessoal"],
  ["proposals", "crm_proposals", "contato_pessoal"],
  ["tasks", "crm_tasks", "contato_pessoal"],
  ["demandas", "demandas", "contato_pessoal"],
  ["ai/followups/enrollments", "followup_enrollments", "contato_pessoal"],
  ["ai/followups/promises", "cron_jobs", "contato_pessoal"],
  ["people", "people", "contato_pessoal"],
];

const linhas = Object.fromEntries(
  RECURSOS.map(([, tabela, coluna]) => [
    tabela,
    [
      { id: COMUM, organization_id: ORG, [coluna]: false },
      { id: PESSOAL, organization_id: ORG, [coluna]: true },
      { id: DA_OUTRA_ORG, organization_id: OUTRA_ORG, [coluna]: false },
    ],
  ]),
);

function pedir(
  caminho: string,
  { metodo = "GET", token = true, leituraSemPessoal }: { metodo?: string; token?: boolean; leituraSemPessoal?: boolean } = {},
) {
  const req = new NextRequest(`http://localhost${caminho}`, {
    method: metodo,
    headers: token ? { authorization: "Bearer dsk_abc" } : {},
  });
  return resolveAuthDual(req, {
    requestId: "req-1",
    resource: "x",
    role: "agent",
    scope: "mcp:write",
    ...(leituraSemPessoal !== undefined ? { leituraSemPessoal } : {}),
  });
}

async function recusa(r: Awaited<ReturnType<typeof pedir>>) {
  if (r.ok) throw new Error("o pedido passou");
  return { status: r.response.status, corpo: await r.response.json() };
}

let falso: ReturnType<typeof criarClienteAdminFalso>;

beforeEach(() => {
  vi.clearAllMocks();
  falso = criarClienteAdminFalso({ orgDona: ORG, linhas });
  vi.mocked(createAdminClient).mockReturnValue(falso.cliente as never);
  vi.mocked(validateBearerToken).mockResolvedValue({
    organizationId: ORG,
    scopes: ["mcp:read", "mcp:write"],
    role: "admin",
    apiTokenId: "tok-1",
    actor: { type: "api_token", id: "tok-1" },
  } as never);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "u1", idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent" },
  } as never);
});

describe.each(RECURSOS)("token em /api/v1/%s/<id>", (recurso) => {
  it.each(["GET", "HEAD", "POST", "PATCH", "DELETE"])("%s: comum passa, pessoal é 404", async (metodo) => {
    for (const sub of ["", "/timeline", "/a/b"]) {
      expect((await pedir(`/api/v1/${recurso}/${COMUM}${sub}`, { metodo })).ok).toBe(true);
      expect((await recusa(await pedir(`/api/v1/${recurso}/${PESSOAL}${sub}`, { metodo }))).status).toBe(404);
    }
  });

  it("pessoal, inexistente e de outra organização respondem a mesma coisa", async () => {
    const pessoal = await recusa(await pedir(`/api/v1/${recurso}/${PESSOAL}`));
    expect(pessoal.corpo.error.code).toBe("not_found");
    expect(await recusa(await pedir(`/api/v1/${recurso}/${INEXISTENTE}`))).toEqual(pessoal);
    expect(await recusa(await pedir(`/api/v1/${recurso}/${DA_OUTRA_ORG}`))).toEqual(pessoal);
  });

  it("toda grafia de uuid que o Postgres aceita é reconhecida", async () => {
    for (const grafia of [
      PESSOAL.toUpperCase(),
      PESSOAL.replace(/-/g, ""),
      `%7B${PESSOAL}%7D`,
      `%32${PESSOAL.slice(1)}`,
    ]) {
      expect((await recusa(await pedir(`/api/v1/${recurso}/${grafia}`))).status, grafia).toBe(404);
    }
  });

  it("id que não é uuid segue para a rota, sem consulta", async () => {
    expect((await pedir(`/api/v1/${recurso}/bulk`, { metodo: "POST" })).ok).toBe(true);
    expect((await pedir(`/api/v1/${recurso}`)).ok).toBe(true);
    expect(falso.cadeias).toEqual([]);
  });

  it("leitura que falha recusa com 500", async () => {
    const comErro: Record<string, unknown> = {};
    for (const m of ["from", "select", "eq"]) comErro[m] = () => comErro;
    comErro.maybeSingle = async () => ({ data: null, error: { message: "queda" } });
    vi.mocked(createAdminClient).mockReturnValue(comErro as never);
    const r = await recusa(await pedir(`/api/v1/${recurso}/${COMUM}`));
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.corpo)).not.toContain("queda");
  });

  it("a sessão não consulta a guarda", async () => {
    const r = await pedir(`/api/v1/${recurso}/${PESSOAL}`, { token: false });
    expect(r.ok).toBe(true);
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});

describe("a exceção de /personal", () => {
  it.each(["POST", "DELETE"])("%s enxerga a ficha pessoal: a regra é da rota", async (metodo) => {
    expect((await pedir(`/api/v1/contacts/${PESSOAL}/personal`, { metodo })).ok).toBe(true);
  });

  it("vale só para o endereço exato, e só em contatos", async () => {
    for (const caminho of [
      `/api/v1/contacts/${PESSOAL}/personal/x`,
      `/api/v1/contacts/${PESSOAL}/person`,
      `/api/v1/leads/${PESSOAL}/personal`,
    ]) {
      expect((await recusa(await pedir(caminho, { metodo: "POST" }))).status, caminho).toBe(404);
    }
  });
});

describe("o cliente entregue ao token", () => {
  const recorteEntregue = () => vi.mocked(createAdminClient).mock.lastCall?.[0]?.semPessoal;

  it.each(["GET", "HEAD"])("%s lê sem contato pessoal", async (metodo) => {
    await pedir("/api/v1/leads/at-risk", { metodo });
    expect(recorteEntregue()).toBe(true);
  });

  it("escrita lê tudo por padrão: importação precisa achar a ficha que já existe", async () => {
    await pedir("/api/v1/contacts/import", { metodo: "POST" });
    expect(recorteEntregue()).toBe(false);
  });

  it("escrita que recebe id no corpo pede o recorte", async () => {
    await pedir("/api/v1/leads/bulk", { metodo: "POST", leituraSemPessoal: true });
    expect(recorteEntregue()).toBe(true);
  });

  it.each([
    ["leads/bulk", "POST"],
    ["proposals", "POST"],
    ["tasks", "POST"],
    ["tasks/[id]", "PATCH"],
    ["leads/[id]/contatos-relacionados", "POST"],
    ["contacts/[id]/person", "PATCH"],
  ])("/api/v1/%s %s, que recebe id no corpo, pede o recorte", (rota, metodo) => {
    const fonte = readFileSync(join(process.cwd(), "app/api/v1", rota, "route.ts"), "utf8");
    const chamada = fonte.split(`export async function ${metodo}(`)[1]!.split("resolveAuthDual(")[1]!.split("});")[0];
    expect(chamada).toContain("leituraSemPessoal: true");
  });
});
