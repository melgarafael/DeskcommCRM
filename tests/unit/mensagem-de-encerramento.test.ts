/**
 * A mensagem ao cliente no encerramento (#7087).
 *
 * Mede o envio pela porta da produção (`sendMessageHandler`, dublada), o lugar
 * dele em `fecharConversaHandler` e a rota da opção. A ordem com a pesquisa de
 * satisfação é o caso que mais importa: mensagem enviada depois da pergunta
 * fecha o pedido de nota.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { sendMessageHandler, adiar, pesquisa } = vi.hoisted(() => ({
  sendMessageHandler: vi.fn(),
  adiar: vi.fn(),
  pesquisa: vi.fn(),
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler }));
// A régua real lê o relógio e o fuso: o teste reprovaria de madrugada.
vi.mock("@/lib/automation/janela-do-canal", () => ({ adiarAteAJanelaAbrir: adiar }));
vi.mock("@/lib/atendimento/satisfacao", () => ({ pedirSatisfacaoAoEncerrar: pesquisa }));
vi.mock("@/lib/inbox/controle-da-conversa", () => ({ exigirControleDaConversa: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => true }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "44444444-4444-4444-8444-444444444444";
const SESSAO = "55555555-5555-4555-8555-555555555555";
const ANA = "22222222-2222-4222-8222-222222222222";
const LIGADA = { ativo: true, texto: "Seu atendimento foi finalizado." };
const AGORA = new Date("2026-12-24T15:00:00Z");

const banco: {
  settings: Record<string, unknown>;
  conversa: Record<string, unknown>;
  erroDaOrg: boolean;
  erroAoFechar: { code: string; message: string } | null;
  filtros: Array<[string, string, unknown]>;
  updates: unknown[];
} = { settings: {}, conversa: {}, erroDaOrg: false, erroAoFechar: null, filtros: [], updates: [] };

const cliente = {
  from: (tabela: string) => {
    const leitura = {
      select: () => leitura,
      eq: (coluna: string, valor: unknown) => {
        banco.filtros.push([tabela, coluna, valor]);
        return leitura;
      },
      maybeSingle: async () =>
        tabela === "organizations"
          ? banco.erroDaOrg
            ? { data: null, error: { message: "falhou" } }
            : { data: { settings: banco.settings }, error: null }
          : { data: banco.conversa, error: null },
      update: (patch: unknown) => ({
        eq: async () => {
          banco.updates.push(patch);
          return { error: null };
        },
      }),
    };
    return leitura;
  },
  rpc: async () => ({ data: { ...banco.conversa, status: "closed" }, error: banco.erroAoFechar }),
};
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => cliente }));

import type { SupabaseClient } from "@supabase/supabase-js";

import { fecharConversaHandler } from "@/app/api/v1/conversations/[id]/_handler";
import { GET, PATCH } from "@/app/api/v1/settings/mensagem-de-encerramento/route";
import { fail } from "@/lib/api/wrappers";
import { avisarEncerramento, mensagemDeEncerramento } from "@/lib/atendimento/mensagem-de-encerramento";
import { requireRole } from "@/lib/auth/require-role";
import { ROLE_RANK, type AuthUser, type Role } from "@/lib/auth/types";
import { OrgNaoOperanteError } from "@/lib/organizacao/operante";

const db = cliente as unknown as SupabaseClient;
const avisar = (revisao = 3) =>
  avisarEncerramento(db, {
    organizationId: ORG,
    conversationId: CONVERSA,
    channelSessionId: SESSAO,
    revisao,
    requestId: "r1",
    agora: AGORA,
  });
const fechar = () =>
  fecharConversaHandler(
    db,
    { organization_id: ORG, actor: { type: "user", id: ANA, role: "agent" }, requestId: "r1" },
    CONVERSA,
  );
const idDoEnvio = (n: number) =>
  (sendMessageHandler.mock.calls[n]?.[1] as { internalMessageId: string }).internalMessageId;

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(banco, {
    settings: { routing: { mode: "round_robin" }, mensagem_de_encerramento: LIGADA },
    conversa: {
      id: CONVERSA,
      organization_id: ORG,
      contact_id: "66666666-6666-4666-8666-666666666666",
      channel_session_id: SESSAO,
      status: "claimed",
      assigned_to_user_id: ANA,
      service_revision: 3,
      is_group: false,
      last_inbound_at: "2026-12-24T14:00:00Z",
    },
    erroDaOrg: false,
    erroAoFechar: null,
    filtros: [],
    updates: [],
  });
  sendMessageHandler.mockResolvedValue({ id: "m1", status: "sent" });
  adiar.mockResolvedValue(null);
  pesquisa.mockResolvedValue({ pedida: false, motivo: "desligada" });
});

describe("o envio", () => {
  it("⭐ manda o texto da empresa, como regra automática", async () => {
    expect(await avisar()).toEqual({ enviada: true, motivo: "enviada" });
    const [, contexto, mensagem] = sendMessageHandler.mock.calls[0]!;
    expect(mensagem).toMatchObject({ conversation_id: CONVERSA, type: "text", body: LIGADA.texto });
    expect(contexto).toMatchObject({
      organization_id: ORG,
      actor: { type: "webhook_source" },
      envioAgendadoIdempotente: true,
    });
    // Cliente admin não passa pela RLS: a organização é filtrada à mão.
    expect(banco.filtros).toContainEqual(["conversations", "organization_id", ORG]);
  });

  it("⭐ desligada de fábrica, e bloco torto é desligado", async () => {
    expect(mensagemDeEncerramento({ mensagem_de_encerramento: { ...LIGADA, ativo: "true" } })).toBeNull();
    expect(mensagemDeEncerramento({ mensagem_de_encerramento: { ativo: true, texto: "  " } })).toBeNull();
    for (const settings of [{}, { mensagem_de_encerramento: { ...LIGADA, ativo: false } }]) {
      banco.settings = settings;
      expect((await avisar()).motivo).toBe("desligada");
    }
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("⭐ o id se repete no mesmo atendimento e muda no seguinte", async () => {
    await avisar(3);
    await avisar(3);
    await avisar(5);
    expect(idDoEnvio(1)).toBe(idDoEnvio(0));
    expect(idDoEnvio(2)).not.toBe(idDoEnvio(0));
  });

  it.each([
    ["grupo", { is_group: true }],
    ["cliente_sem_mensagem_recente", { last_inbound_at: "2026-12-23T14:59:00Z" }],
    ["cliente_sem_mensagem_recente", { last_inbound_at: null }],
  ])("⭐ não sai: %s %o", async (motivo, mudanca) => {
    banco.conversa = { ...banco.conversa, ...mudanca };
    expect(await avisar()).toEqual({ enviada: false, motivo });
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("não sai fora do horário de envio do número", async () => {
    adiar.mockResolvedValue("2026-12-25T10:00:00Z");
    expect((await avisar()).motivo).toBe("fora_do_horario_de_envio");
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("⭐ nenhuma falha lança: recusa do envio, canal fora, org parada, leitura", async () => {
    sendMessageHandler.mockRejectedValueOnce(new Error("contato bloqueado"));
    expect((await avisar()).motivo).toBe("erro");
    sendMessageHandler.mockResolvedValueOnce({ id: "m1", status: "failed" });
    expect(await avisar()).toEqual({ enviada: false, motivo: "canal_recusou" });
    sendMessageHandler.mockRejectedValueOnce(Object.create(OrgNaoOperanteError.prototype));
    expect((await avisar()).motivo).toBe("org_parada");
    banco.erroDaOrg = true;
    expect((await avisar()).motivo).toBe("erro");
  });
});

describe("dentro do encerramento", () => {
  // `fecharConversaHandler` usa o relógio real: a última mensagem é de agora.
  beforeEach(() => {
    banco.conversa.last_inbound_at = new Date().toISOString();
  });

  it("⭐ a mensagem termina de sair ANTES de a pesquisa começar", async () => {
    const ordem: string[] = [];
    sendMessageHandler.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 5));
      ordem.push("mensagem");
      return { id: "m1", status: "sent" };
    });
    pesquisa.mockImplementation(async () => {
      ordem.push("pesquisa");
      return { pedida: true, pedidoId: "p1" };
    });
    await fechar();
    expect(ordem).toEqual(["mensagem", "pesquisa"]);
  });

  it("⭐ falha no envio não impede encerrar", async () => {
    sendMessageHandler.mockRejectedValue(new Error("canal fora do ar"));
    expect((await fechar()).conversation.status).toBe("closed");
    expect(pesquisa).toHaveBeenCalledTimes(1);
  });

  it("⭐ encerramento recusado pelo banco, ou conversa já encerrada, não manda mensagem", async () => {
    banco.erroAoFechar = { code: "PT409", message: "mudou" };
    await expect(fechar()).rejects.toMatchObject({ status: 409 });
    banco.erroAoFechar = null;
    banco.conversa.status = "closed";
    await fechar();
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });
});

describe("/api/v1/settings/mensagem-de-encerramento", () => {
  function sessao(role: Role) {
    const user: AuthUser = {
      id: ANA,
      email: "a@example.com",
      full_name: null,
      avatar_url: null,
      is_platform_admin: false,
      idioma: "pt-BR" as const,
      organizations: [{ organization_id: ORG, organization_name: "Org", role }],
    };
    vi.mocked(requireRole).mockImplementation(async (min: Role) =>
      ROLE_RANK[role] >= ROLE_RANK[min]
        ? { ok: true, user, org: { orgId: ORG, name: "Org", role } }
        : { ok: false, response: fail("forbidden_role", `Requer role >= ${min}.`, 403, {}) },
    );
  }
  const patch = (corpo: unknown) =>
    PATCH(new NextRequest("http://localhost/api", { method: "PATCH", body: JSON.stringify(corpo) }));

  it("gerente lê; administrador grava sem apagar o resto do settings", async () => {
    banco.settings = { routing: { mode: "round_robin" } };
    sessao("manager");
    expect((await (await GET()).json()).data).toEqual({ ativo: false, texto: null });
    expect((await patch(LIGADA)).status).toBe(403);
    expect(banco.updates).toHaveLength(0);

    sessao("admin");
    expect((await patch(LIGADA)).status).toBe(200);
    expect(banco.updates).toEqual([
      { settings: { routing: { mode: "round_robin" }, mensagem_de_encerramento: LIGADA } },
    ]);
  });

  it("texto vazio (422) e leitura que falhou (500) não gravam", async () => {
    sessao("admin");
    expect((await patch({ ativo: true, texto: " " })).status).toBe(422);
    banco.erroDaOrg = true;
    expect((await patch(LIGADA)).status).toBe(500);
    expect(banco.updates).toHaveLength(0);
  });
});
