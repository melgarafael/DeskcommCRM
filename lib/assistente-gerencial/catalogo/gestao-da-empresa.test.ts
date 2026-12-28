// @vitest-environment node
import { randomUUID } from "node:crypto";
import { fail } from "@/lib/api/wrappers";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PATCH } from "@/app/api/v1/attendants/sectors/[id]/route";
import { custoDoAssistente } from "../custo";
import { consultarGestao } from "./gestao-da-empresa";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { seSetoresDesligado } from "@/lib/atendimento/setores-modulo";
import { isConfigured } from "@/lib/nuvemshop/config";
import type { ContextoPlano } from "./preparar-plano";
import { audit } from "@/lib/audit";
vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 2).toString("base64") } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/atendimento/setores-modulo", () => ({ seSetoresDesligado: vi.fn() }));
vi.mock("@/lib/nuvemshop/config", () => ({ isConfigured: vi.fn() }));
vi.mock("../custo", () => ({ custoDoAssistente: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
const c = { org: randomUUID(), usuario: randomUUID(), requestId: randomUUID() } as ContextoPlano;
const setor = randomUUID(),
  versao = "2026-12-10T08:00:00Z",
  op = randomUUID(),
  loja = "/app/integrations/nuvemshop";
const alterar = () =>
  PATCH(
    new NextRequest("http://localhost", {
      method: "PATCH",
      body: JSON.stringify({ description: "Atender clientes ativos" }),
    }),
    {
      params: Promise.resolve({ id: setor }),
      revisao: { empresa: c.org, usuario: c.usuario, versao, operacao: op },
    },
  );
function banco(data: unknown) {
  const q = {
    from: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(),
    throwOnError: vi.fn(),
  };
  q.maybeSingle.mockResolvedValue({ data, error: null });
  vi.mocked(createAdminClient).mockReturnValue(
    q as unknown as ReturnType<typeof createAdminClient>,
  );
  return q;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: c.usuario, idioma: "pt-BR" },
    org: { orgId: c.org, role: "admin" },
  } as Awaited<ReturnType<typeof requireRole>>);
});
it("confere versão no próprio UPDATE e só audita a mudança aplicada", async () => {
  const q = banco(null);
  expect((await alterar()).status).toBe(404);
  expect(q.eq.mock.calls).toEqual([
    ["organization_id", c.org],
    ["id", setor],
    ["updated_at", versao],
  ]);
  expect(audit).not.toHaveBeenCalled();
  q.maybeSingle.mockResolvedValue({
    data: { id: setor, name: "Retorno", description: "Atender clientes ativos" },
    error: null,
  });
  expect((await alterar()).ok).toBe(true);
  expect(audit).toHaveBeenCalledWith(
    expect.objectContaining({
      requestId: op,
      organizationId: c.org,
      actorUserId: c.usuario,
      resourceId: setor,
      action: "attendant.sector_updated",
    }),
  );
  expect(q.update.mock.calls[1]![0]).toEqual({
    description: "Atender clientes ativos",
    updated_at: expect.any(String),
  });
});
it("recusa mudança de organização, suporte somente leitura e módulo desligado antes de escrever", async () => {
  const q = banco(null);
  vi.mocked(requireRole).mockResolvedValueOnce({
    ok: true,
    org: { orgId: randomUUID() },
    user: { id: c.usuario },
  } as Awaited<ReturnType<typeof requireRole>>);
  expect((await alterar()).status).toBe(409);
  vi.mocked(requireSupportWrite).mockResolvedValueOnce(fail("forbidden", "Sem permissão", 403));
  expect((await alterar()).status).toBe(403);
  vi.mocked(seSetoresDesligado).mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect((await alterar()).status).toBe(404);
  expect(q.update).not.toHaveBeenCalled();
});
it("distingue instalação sem integração, vínculo ausente e estado relido após autorização pessoal", async () => {
  const q = banco(null),
    consulta = () => consultarGestao(c, { area: "loja_nuvemshop" }, [loja]);
  vi.mocked(isConfigured).mockReturnValue(false);
  expect(await consulta()).toMatchObject({ estado: "indisponivel_na_instalacao" });
  expect(q.from).not.toHaveBeenCalled();
  vi.mocked(isConfigured).mockReturnValue(true);
  q.maybeSingle.mockReturnThis();
  q.throwOnError
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ data: { status: "healthy", last_sync_at: versao } });
  expect(await consulta()).toMatchObject({ estado: "sem_conexao" });
  expect(await consulta()).toEqual({ tela: loja, estado: "healthy", ultima_sincronizacao: versao });
  expect(q.select).toHaveBeenCalledWith("status,last_sync_at");
  expect(q.eq).toHaveBeenCalledWith("organization_id", c.org);
});
it("não consulta uma tela oculta nem a integração de outra empresa", async () => {
  const q = banco(null);
  await expect(
    consultarGestao(c, { area: "contatos_novos", de: "2026-12-07", ate: "2026-12-07" }, []),
  ).rejects.toThrow(/permissão/);
  vi.mocked(requireRole).mockResolvedValueOnce({
    ok: false,
    response: fail("forbidden", "Sem permissão", 403),
  });
  await expect(consultarGestao(c, { area: "loja_nuvemshop" }, [loja])).rejects.toThrow(/permissão/);
  expect(requireRole).toHaveBeenCalledWith("admin", expect.anything());
  expect(q.from).not.toHaveBeenCalled();
});

const consumo = () => consultarGestao(c, { area: "consumo_assistente" }, ["/app/ai/providers"]);
it.each([
  [0, 0, null, null, "sem_chamadas"],
  [3, 3, null, null, "preco_indisponivel"],
  [4, 1, 12.5, 0.125, "preco_parcial"],
  [3, 0, 0, 0, "preco_completo"],
] as const)(
  "consulta %i chamadas com %i sem preço na janela do painel",
  async (chamadas, sem_preco, custo_cents, usd, estado) => {
    vi.mocked(custoDoAssistente).mockResolvedValue({ chamadas, sem_preco, custo_cents });
    await expect(consumo()).resolves.toMatchObject({
      periodo_dias: 30,
      chamadas,
      sem_preco,
      custo_conhecido_usd: usd,
      estado,
    });
    expect(requireRole).toHaveBeenCalledWith("manager", {
      resource: "ai_providers",
      requestId: c.requestId,
    });
    expect(custoDoAssistente).toHaveBeenCalledWith(c.org);
  },
);
it("preserva o bloqueio de Provedores por tela, papel, empresa e pessoa", async () => {
  await expect(consultarGestao(c, { area: "consumo_assistente" }, [])).rejects.toThrow("permissão");
  for (const auth of [
    { ok: false },
    { ok: true, org: { orgId: randomUUID() }, user: { id: c.usuario } },
    { ok: true, org: { orgId: c.org }, user: { id: randomUUID() } },
  ]) {
    vi.mocked(requireRole).mockResolvedValueOnce(auth as never);
    await expect(consumo()).rejects.toThrow("permissão");
  }
  expect(custoDoAssistente).not.toHaveBeenCalled();
});
it("falha de leitura não significa consumo zero", async () => {
  vi.mocked(custoDoAssistente).mockResolvedValue(null);
  await expect(consumo()).rejects.toThrow("Não foi possível consultar o custo.");
});
