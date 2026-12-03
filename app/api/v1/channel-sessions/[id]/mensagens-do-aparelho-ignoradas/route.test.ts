import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { loadAuthUser } from "@/lib/auth/server";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { audit } from "@/lib/audit";
import { fail } from "@/lib/api/wrappers";
import { GET, PATCH } from "./route";

vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

const org = "11111111-1111-4111-8111-111111111111";
const outraOrg = "33333333-3333-4333-8333-333333333333";
const canal = "22222222-2222-4222-8222-222222222222";
const AVISO = "Acabamos de receber seu contato";
const filters: Record<string, unknown> = {};
const rpc = vi.fn();
const row = {
  id: canal,
  organization_id: org,
  archived_at: null,
  metadata: {
    mensagens_do_aparelho_ignoradas: [{ texto: AVISO, modo: "contem" }, { texto: "(a+)+$", modo: "regex" }],
    segredo_do_transporte: "nao-expor",
  },
};
const context = (id = canal) => ({ params: Promise.resolve({ id }) });
const url = `http://localhost/api/v1/channel-sessions/${canal}/mensagens-do-aparelho-ignoradas`;
const reqGet = () => new NextRequest(url);
const reqPatch = (body: unknown) => new NextRequest(url, { method: "PATCH", body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadAuthUser).mockResolvedValue(null);
  for (const k of Object.keys(filters)) delete filters[k];
  vi.mocked(requireRole).mockResolvedValue({ ok: true, user: { id: "u-1" }, org: { orgId: org, role: "admin" } } as Awaited<ReturnType<typeof requireRole>>);
  const query = {
    select: () => query,
    eq: (k: string, v: unknown) => ((filters[k] = v), query),
    is: (k: string, v: unknown) => ((filters[k] = v), query),
    maybeSingle: async () => ({
      data: Object.entries(filters).every(([k, v]) => row[k as keyof typeof row] === v) ? row : null,
      error: null,
    }),
  };
  rpc.mockResolvedValue({ data: 1, error: null });
  vi.mocked(createAdminClient).mockReturnValue({ from: () => query, rpc } as unknown as ReturnType<typeof createAdminClient>);
});

describe("mensagens do aparelho a ignorar — rota do canal", () => {
  it("exige admin para ler e para escrever, e não toca o banco se negado", async () => {
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: fail("forbidden", "Acesso negado.", 403) });
    expect((await GET(reqGet(), context())).status).toBe(403);
    expect((await PATCH(reqPatch({ ignorar: [] }), context())).status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith("admin", expect.objectContaining({ allowPlatformAdmin: true }));
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("suporte somente-leitura nega a mutação antes de service role, RPC e auditoria", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue({
      id: org,
      is_platform_admin: true,
      support: { organization_id: org, status: "active", access_mode: "support_readonly" },
    } as Awaited<ReturnType<typeof loadAuthUser>>);
    const response = await PATCH(reqPatch({ ignorar: [{ texto: AVISO }] }), context());
    expect(response.status).toBe(403);
    expect(requireRole).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("GET devolve só a lista (nada do resto do metadata), com a organização da sessão e canal ativo", async () => {
    const response = await GET(reqGet(), context());
    expect(response.status).toBe(200);
    const corpo = await response.json();
    // A regex perigosa gravada à mão é descartada na leitura, e o segredo do transporte nunca sai.
    expect(corpo.data).toEqual({ ignorar: [{ texto: AVISO, modo: "contem" }] });
    expect(JSON.stringify(corpo)).not.toContain("nao-expor");
    expect(filters).toEqual({ organization_id: org, id: canal, archived_at: null });
  });

  it("GET de canal de OUTRA organização é 404 (a organização é da sessão, nunca do path)", async () => {
    vi.mocked(requireRole).mockResolvedValue({ ok: true, user: { id: "u-2" }, org: { orgId: outraOrg, role: "admin" } } as Awaited<ReturnType<typeof requireRole>>);
    expect((await GET(reqGet(), context())).status).toBe(404);
  });

  it("canal com id inválido é 422 sem consultar", async () => {
    expect((await GET(reqGet(), context("nao-e-uuid"))).status).toBe(422);
    expect((await PATCH(reqPatch({ ignorar: [] }), context("nao-e-uuid"))).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("PATCH grava pela RPC com a organização da SESSÃO (ignora a do corpo), normaliza o modo e audita só contagens", async () => {
    const response = await PATCH(
      reqPatch({ ignorar: [{ texto: `  ${AVISO} ` }, { texto: "^olá.*obrigado$", modo: "regex" }], organization_id: outraOrg }),
      context(),
    );
    // `organization_id` no corpo é chave desconhecida do schema estrito: recusa, não ignora em silêncio.
    expect(response.status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();

    const certo = await PATCH(
      reqPatch({ ignorar: [{ texto: `  ${AVISO} ` }, { texto: "^olá.*obrigado$", modo: "regex" }] }),
      context(),
    );
    expect(certo.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("fn_configurar_mensagens_do_aparelho_ignoradas", {
      p_org: org,
      p_canal: canal,
      p_lista: [
        { texto: AVISO, modo: "contem" },
        { texto: "^olá.*obrigado$", modo: "regex" },
      ],
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.device_messages_ignored_updated",
        organizationId: org,
        resourceId: canal,
        metadata: { entries_count: 2, regex_count: 1 },
      }),
    );
    // Contagens, nunca o texto: o padrão pode carregar nome de cliente ou de campanha.
    expect(JSON.stringify(vi.mocked(audit).mock.calls)).not.toContain(AVISO);
  });

  it("PATCH recusa regex que travaria a ingestão, com o motivo, sem gravar nem auditar", async () => {
    const response = await PATCH(reqPatch({ ignorar: [{ texto: "(a+)+$", modo: "regex" }] }), context());
    expect(response.status).toBe(422);
    expect((await response.json()).error.message).toMatch(/pode travar/);
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("PATCH recusa mais de 20 entradas e entrada repetida", async () => {
    const muitas = Array.from({ length: 21 }, (_, i) => ({ texto: `trecho ${i}` }));
    expect((await PATCH(reqPatch({ ignorar: muitas }), context())).status).toBe(422);
    expect((await PATCH(reqPatch({ ignorar: [{ texto: "igual" }, { texto: "IGUAL" }] }), context())).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("lista vazia é válida: desliga e grava []", async () => {
    const response = await PATCH(reqPatch({ ignorar: [] }), context());
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("fn_configurar_mensagens_do_aparelho_ignoradas", { p_org: org, p_canal: canal, p_lista: [] });
  });

  it("RPC sem linha afetada é 404; falha da RPC é 500 que pede o banco atualizado", async () => {
    rpc.mockResolvedValueOnce({ data: 0, error: null });
    expect((await PATCH(reqPatch({ ignorar: [] }), context())).status).toBe(404);
    rpc.mockResolvedValueOnce({ data: null, error: { message: "function does not exist" } });
    const falha = await PATCH(reqPatch({ ignorar: [] }), context());
    expect(falha.status).toBe(500);
    expect((await falha.json()).error.message).toMatch(/banco está atualizado/);
    expect(audit).not.toHaveBeenCalled();
  });
});
