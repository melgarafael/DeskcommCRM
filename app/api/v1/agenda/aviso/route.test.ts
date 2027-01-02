// @vitest-environment node
/**
 * PUT /api/v1/agenda/aviso — preflight do modelo e auditoria em recusa posterior (#7593).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { lerEstadoDaTelaDoAvisoDeAgendamento } from "@/lib/agenda/tela-do-aviso-de-agendamento";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { carregarModeloDoAviso } from "@/lib/escalacao/modelo-do-aviso";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { createClient } from "@/lib/supabase/server";

import { PUT } from "./route";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/escalacao/numero-interno-de-aviso", () => ({ limparCacheDoNumeroInterno: vi.fn() }));
vi.mock("@/lib/escalacao/modelo-do-aviso", () => ({ carregarModeloDoAviso: vi.fn() }));
vi.mock("@/lib/agenda/tela-do-aviso-de-agendamento", () => ({
  lerEstadoDaTelaDoAvisoDeAgendamento: vi.fn(async () => ({ config: null, aviso_de_caso: null })),
}));

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const CONEXAO_A = "22222222-2222-4222-8222-222222222222";
const CONEXAO_B = "33333333-3333-4333-8333-333333333333";
const MODELO_A = "44444444-4444-4444-8444-444444444444";
const TELEFONE = "+5531999998888";

type Resposta = { data: unknown; error: { message: string } | null };
let respostas: Record<string, Resposta>;
const rpc = vi.fn(async (nome: string) => respostas[nome] ?? { data: null, error: null });

function put(corpo: Record<string, unknown>) {
  return PUT(
    new NextRequest("http://localhost/api/v1/agenda/aviso", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(corpo),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  respostas = {
    fn_definir_aviso_de_agendamento: {
      data: { trocou_numero: true, antes_ligado: false },
      error: null,
    },
    fn_definir_lembrete_do_aviso_de_agendamento: { data: false, error: null },
    fn_definir_resumo_do_aviso_de_agendamento: { data: false, error: null },
    fn_definir_modelo_do_aviso_de_agendamento: { data: null, error: null },
  };
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: ORG },
    user: { id: USER_ID, idioma: "pt-BR" },
  } as never);
  vi.mocked(createClient).mockResolvedValue({ rpc } as never);
  vi.mocked(lerEstadoDaTelaDoAvisoDeAgendamento).mockResolvedValue({
    config: null,
    aviso_de_caso: { destino_mascarado: "••••8888", channel_session_id: CONEXAO_A },
  } as never);
  vi.mocked(carregarModeloDoAviso).mockResolvedValue({
    ok: true,
    modelo: { id: MODELO_A },
  } as never);
});

describe("PUT /api/v1/agenda/aviso — preflight do modelo e auditoria parcial (#7593)", () => {
  it("recusa modelo de outra conexão ANTES de gravar na porta principal e sem auditar", async () => {
    vi.mocked(carregarModeloDoAviso).mockResolvedValue({
      ok: false,
      motivo: "outra_conexao",
    } as never);

    const r = await put({
      usa_numero_do_aviso_de_caso: false,
      channel_session_id: CONEXAO_B,
      telefone: TELEFONE,
      ligado: true,
      modelo_id: MODELO_A,
    });

    expect(r.status).toBe(422);
    const body = (await r.json()) as { error: { code: string } };
    expect(body.error.code).toBe("aviso_modelo_invalido");
    expect(carregarModeloDoAviso).toHaveBeenCalledWith(expect.anything(), {
      organizationId: ORG,
      channelSessionId: CONEXAO_B,
      modeloId: MODELO_A,
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(limparCacheDoNumeroInterno).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("recusa modelo incompatível com a conexão do aviso de caso ANTES de gravar", async () => {
    vi.mocked(carregarModeloDoAviso).mockResolvedValue({
      ok: false,
      motivo: "outra_conexao",
    } as never);

    const r = await put({
      usa_numero_do_aviso_de_caso: true,
      ligado: true,
      modelo_id: MODELO_A,
    });

    expect(r.status).toBe(422);
    expect(carregarModeloDoAviso).toHaveBeenCalledWith(expect.anything(), {
      organizationId: ORG,
      channelSessionId: CONEXAO_A,
      modeloId: MODELO_A,
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("devolve 503 sem gravar quando a leitura do modelo falha (indeterminado)", async () => {
    vi.mocked(carregarModeloDoAviso).mockResolvedValue({
      ok: false,
      motivo: "indeterminado",
    } as never);

    const r = await put({
      usa_numero_do_aviso_de_caso: false,
      channel_session_id: CONEXAO_B,
      telefone: TELEFONE,
      ligado: true,
      modelo_id: MODELO_A,
    });

    expect(r.status).toBe(503);
    const body = (await r.json()) as { error: { code: string } };
    expect(body.error.code).toBe("unavailable");
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("recusa modelo antes de gravar quando aviso de caso não tem conexão", async () => {
    vi.mocked(lerEstadoDaTelaDoAvisoDeAgendamento).mockResolvedValue({
      config: null,
      aviso_de_caso: { destino_mascarado: "••••8888", channel_session_id: null },
    } as never);

    const r = await put({
      usa_numero_do_aviso_de_caso: true,
      ligado: true,
      modelo_id: MODELO_A,
    });

    expect(r.status).toBe(422);
    const body = (await r.json()) as { error: { code: string } };
    expect(body.error.code).toBe("aviso_modelo_invalido");
    expect(carregarModeloDoAviso).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("audita o que a porta principal gravou quando o lembrete recusa", async () => {
    respostas.fn_definir_lembrete_do_aviso_de_agendamento = {
      data: null,
      error: { message: "aviso_de_agendamento_mfa_required" },
    };

    const r = await put({
      usa_numero_do_aviso_de_caso: false,
      channel_session_id: CONEXAO_B,
      telefone: TELEFONE,
      ligado: true,
      lembrar_antes: true,
      resumo_so_com_agendamento: true,
    });

    expect(r.status).toBe(403);
    expect(audit).toHaveBeenCalledTimes(1);
    const entry = vi.mocked(audit).mock.calls[0]![0];
    expect(entry.metadata).toMatchObject({
      canal: CONEXAO_B,
      depois_ligado: true,
      trocou_numero: true,
      parcial: true,
      etapa_recusada: "lembrar_antes",
      erro_codigo: "mfa_required",
    });
    expect(entry.metadata).not.toHaveProperty("depois_lembra");
    expect(entry.metadata).not.toHaveProperty("depois_resumo_so_com_agendamento");
  });

  it("audita a porta principal e o lembrete já salvo quando o resumo recusa", async () => {
    respostas.fn_definir_resumo_do_aviso_de_agendamento = {
      data: null,
      error: { message: "boom interno" },
    };

    const r = await put({
      usa_numero_do_aviso_de_caso: false,
      channel_session_id: CONEXAO_B,
      telefone: TELEFONE,
      ligado: true,
      lembrar_antes: true,
      resumo_so_com_agendamento: true,
    });

    expect(r.status).toBe(500);
    expect(audit).toHaveBeenCalledTimes(1);
    const entry = vi.mocked(audit).mock.calls[0]![0];
    expect(entry.metadata).toMatchObject({
      antes_lembrava: false,
      depois_lembra: true,
      parcial: true,
      etapa_recusada: "resumo_so_com_agendamento",
      erro_codigo: "internal_error",
    });
    expect(entry.metadata).not.toHaveProperty("depois_resumo_so_com_agendamento");
  });

  it("audita etapas já salvas quando a porta do modelo recusa após o preflight", async () => {
    respostas.fn_definir_modelo_do_aviso_de_agendamento = {
      data: null,
      error: { message: "aviso_de_agendamento_modelo_invalido" },
    };

    const r = await put({
      usa_numero_do_aviso_de_caso: false,
      channel_session_id: CONEXAO_B,
      telefone: TELEFONE,
      ligado: true,
      lembrar_antes: true,
      resumo_so_com_agendamento: true,
      modelo_id: MODELO_A,
    });

    expect(r.status).toBe(422);
    expect(audit).toHaveBeenCalledTimes(1);
    const entry = vi.mocked(audit).mock.calls[0]![0];
    expect(entry.metadata).toMatchObject({
      canal: CONEXAO_B,
      antes_lembrava: false,
      depois_lembra: true,
      antes_resumo_so_com_agendamento: false,
      depois_resumo_so_com_agendamento: true,
      parcial: true,
      etapa_recusada: "modelo_id",
      erro_codigo: "aviso_modelo_invalido",
    });
    expect(entry.metadata).not.toHaveProperty("depois_modelo");
  });

  it("não inclui flags de erro parcial quando todas as portas gravam", async () => {
    const r = await put({
      usa_numero_do_aviso_de_caso: false,
      channel_session_id: CONEXAO_B,
      telefone: TELEFONE,
      ligado: true,
      lembrar_antes: true,
      resumo_so_com_agendamento: true,
      modelo_id: MODELO_A,
    });

    expect(r.status).toBe(200);
    expect(audit).toHaveBeenCalledTimes(1);
    const entry = vi.mocked(audit).mock.calls[0]![0];
    expect(entry.metadata).toMatchObject({
      depois_lembra: true,
      depois_resumo_so_com_agendamento: true,
      depois_modelo: MODELO_A,
    });
    expect(entry.metadata).not.toHaveProperty("parcial");
    expect(entry.metadata).not.toHaveProperty("etapa_recusada");
    expect(entry.metadata).not.toHaveProperty("erro_codigo");
  });
});
