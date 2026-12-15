/**
 * A rodada do fechamento do gasto (gap G6) — a decisão da rota.
 *
 * A varredura e a plataforma têm prova própria em
 * `lib/plataformas-de-anuncio/meta/fecho-do-gasto.test.ts`; aqui se mede
 * o que a ROTA decide fazer com ela:
 *   1. o portão é o Bearer `INTERNAL_CRON_SECRET`, fail-closed;
 *   2. rodada que GRVOU audita (`cron.campaign_spend`), com o dia e as
 *      linhas gravadas — a trilha que responde "o dia fechou?";
 *   3. rodada que não gravou nada NÃO audita — o critério do
 *      `CLAUDE.md`, o que o `cron-audita-so-quando-ha-efeito` varre;
 *   4. a resposta lista a falha nomeada de cada organização: o dia
 *      perdido fica visível, não idêntico ao dia sem leitura.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  organiza: vi.fn(),
  fecha: vi.fn(),
  audit: vi.fn(),
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/env", () => ({
  env: { INTERNAL_CRON_SECRET: "segredo-do-teste", INTERNAL_SECRET: "" },
}));
vi.mock("@/lib/auth/cron-auth", () => ({
  autorizaCron: (req: { headers: Headers }) =>
    req.headers.get("authorization") === "Bearer segredo-do-teste",
}));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
vi.mock("@/lib/plataformas-de-anuncio/meta/fecho-do-gasto", () => ({
  organizacoesComLeituraDaMeta: h.organiza,
  fecharGastoDaOrganizacao: h.fecha,
  diaFechado: () => "2026-12-14",
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({}),
}));

import { GET, POST } from "./route";

function req(headers: Record<string, string> = {}) {
  return { headers: new Headers(headers) } as Parameters<typeof GET>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("o portão", () => {
  it("sem o Bearer do cron, 403 — fail-closed", async () => {
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(h.organiza).not.toHaveBeenCalled();
  });

  it("o Bearer errado também recusa", async () => {
    const res = await POST(req({ authorization: "Bearer errado" }));
    expect(res.status).toBe(403);
  });
});

describe("a rodada", () => {
  it("gravou linha: audita com o dia e a contagem", async () => {
    h.organiza.mockResolvedValue(["org-1", "org-2"]);
    h.fecha
      .mockResolvedValueOnce({ ok: true, gravadas: 3, contaId: "act_1", moeda: "BRL", motivo: null, detalhe: null })
      .mockResolvedValueOnce({ ok: true, gravadas: 1, contaId: "act_2", moeda: "BRL", motivo: null, detalhe: null });

    const res = await GET(req({ authorization: "Bearer segredo-do-teste" }));
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.data.gravadas).toBe(4);
    expect(corpo.data.dia).toBe("2026-12-14");

    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit.mock.calls[0]?.[0]).toMatchObject({
      action: "cron.campaign_spend",
      organizationId: null,
      bypassedRls: true,
      metadata: expect.objectContaining({ dia: "2026-12-14", gravadas: 4 }),
    });
  });

  it("rodada sem linha nenhuma NÃO audita — a varredura vazia é a instalação comum", async () => {
    h.organiza.mockResolvedValue(["org-1"]);
    h.fecha.mockResolvedValue({ ok: true, gravadas: 0, contaId: "act_1", moeda: "BRL", motivo: null, detalhe: null });

    const res = await GET(req({ authorization: "Bearer segredo-do-teste" }));
    const corpo = await res.json();
    expect(corpo.data.gravadas).toBe(0);

    expect(h.audit).not.toHaveBeenCalled();
  });

  it("a falha de uma organização não derruba a varredura das demais", async () => {
    h.organiza.mockResolvedValue(["org-1", "org-2"]);
    h.fecha
      .mockResolvedValueOnce({ ok: false, gravadas: 0, contaId: "act_1", moeda: "BRL", motivo: "token_invalido", detalhe: "190" })
      .mockResolvedValueOnce({ ok: true, gravadas: 2, contaId: "act_2", moeda: "BRL", motivo: null, detalhe: null });

    const res = await GET(req({ authorization: "Bearer segredo-do-teste" }));
    const corpo = await res.json();
    expect(corpo.data.gravadas).toBe(2);
    expect(corpo.data.organizacoes).toEqual([
      { organization_id: "org-1", ok: false, gravadas: 0, motivo: "token_invalido" },
      { organization_id: "org-2", ok: true, gravadas: 2, motivo: null },
    ]);
    expect(h.logger.warn).toHaveBeenCalled();
    // Quem gravou ainda audita — a falha parcial não apaga o efeito.
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("instalação sem nenhuma leitura: 200 vazio, sem auditoria", async () => {
    h.organiza.mockResolvedValue([]);
    const res = await POST(req({ authorization: "Bearer segredo-do-teste" }));
    const corpo = await res.json();
    expect(corpo.data.gravadas).toBe(0);
    expect(h.fecha).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });
});
