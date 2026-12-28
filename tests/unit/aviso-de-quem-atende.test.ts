/**
 * O aviso ao cliente de quem vai atender (#7065).
 *
 * Mede o envio pela porta que a produção usa (`sendMessageHandler`, dublada) e
 * as duas rotas que o agendam. A garantia "uma vez por atendente em cada
 * atendimento" é do id derivado: quem a cumpre no banco é a chave primária de
 * `messages`, então o que se mede aqui é o id ser o mesmo quando deve ser.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type * as NextServer from "next/server";

const agendadas: Array<() => Promise<unknown>> = [];
vi.mock("next/server", async (original) => ({
  ...(await original<typeof NextServer>()),
  after: (tarefa: () => Promise<unknown>) => void agendadas.push(tarefa),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: vi.fn(() => false),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/inbox/conversa-ao-alcance", () => ({ conversaForaDoAlcance: vi.fn(async () => null) }));
vi.mock("@/lib/inbox/atividade-de-comando", () => ({ registrarTrocaDeComando: vi.fn(async () => undefined) }));
vi.mock("@/lib/carteira/preenche-ao-assumir", () => ({ preencherCarteiraVaziaAoAssumir: vi.fn(async () => undefined) }));
const { sendMessageHandler, nomesDosAtendentes, adiarAteAJanelaAbrir } = vi.hoisted(() => ({
  sendMessageHandler: vi.fn(),
  nomesDosAtendentes: vi.fn(),
  adiarAteAJanelaAbrir: vi.fn(),
}));
vi.mock("@/lib/automation/janela-do-canal", () => ({ adiarAteAJanelaAbrir }));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler }));
vi.mock("@/lib/users/nome-do-atendente", () => ({ nomesDosAtendentes }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "44444444-4444-4444-8444-444444444444";
const ANA = "22222222-2222-4222-8222-222222222222";
const BIA = "33333333-3333-4333-8333-333333333333";
const LIGADO = { ativo: true, texto: "Você será atendido por {{atendente}}." };

const banco: {
  settings: Record<string, unknown>;
  conversa: Record<string, unknown> | null;
  erroDaOrg: boolean;
  filtros: Array<[string, string, unknown]>;
  updates: Array<{ settings: Record<string, unknown> }>;
} = { settings: {}, conversa: null, erroDaOrg: false, filtros: [], updates: [] };

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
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
        update: (patch: { settings: Record<string, unknown> }) => ({
          eq: async () => {
            banco.updates.push(patch);
            return { error: null };
          },
        }),
      };
      return leitura;
    },
  }),
}));

/** O que `fn_conversation_assign` devolve: `[]` = outro atendente venceu. */
let linhasDaTroca: Array<Record<string, unknown>> = [];
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const leitura = { select: () => leitura, eq: () => leitura, maybeSingle: async () => ({ data: null, error: null }) };
    return {
      from: () => leitura,
      rpc: async (fn: string) => ({ data: fn === "fn_conversation_assign" ? linhasDaTroca : null, error: null }),
    };
  },
}));

import { fail } from "@/lib/api/wrappers";
import { CHANNEL_PROVIDER_META, DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels/capabilities";
import { avisarQuemAtende } from "@/lib/atendimento/avisar-quem-atende";
import { avisoDeQuemAtende, textoDoAviso } from "@/lib/atendimento/aviso-de-quem-atende";
import { requireRole } from "@/lib/auth/require-role";
import { ROLE_RANK, type AuthUser, type Role } from "@/lib/auth/types";

const { POST: assumir } = await import("@/app/api/v1/conversations/[id]/claim/route");
const { POST: transferir } = await import("@/app/api/v1/conversations/[id]/transfer/route");
const { GET, PATCH } = await import("@/app/api/v1/settings/aviso-de-quem-atende/route");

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

const avisar = (atendenteId = ANA, agora?: Date, origem: "assumir" | "transferir" = "assumir") =>
  avisarQuemAtende({ organizationId: ORG, conversationId: CONVERSA, atendenteId, requestId: "r1", origem, agora });

const haHoras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

const pedido = (corpo: unknown, metodo = "POST") =>
  new NextRequest("http://localhost/api", {
    method: metodo,
    body: JSON.stringify(corpo),
    headers: { "content-type": "application/json" },
  });
const ctx = { params: Promise.resolve({ id: CONVERSA }) };

/** O id que o envio recebeu na chamada `n`. */
const idDoEnvio = (n: number) =>
  (sendMessageHandler.mock.calls[n]?.[1] as { internalMessageId: string }).internalMessageId;

beforeEach(() => {
  vi.clearAllMocks();
  agendadas.length = 0;
  Object.assign(banco, {
    settings: { routing: { mode: "round_robin" }, aviso_de_quem_atende: LIGADO },
    conversa: {
      status: "claimed",
      is_group: false,
      assigned_to_user_id: ANA,
      last_inbound_at: haHoras(1),
      service_started_at: "2026-12-24T12:00:00Z",
      channel_session_id: "sessao-1",
    },
    erroDaOrg: false,
    filtros: [],
    updates: [],
  });
  linhasDaTroca = [{ id: CONVERSA, organization_id: ORG, contact_id: null, status: "claimed" }];
  sendMessageHandler.mockResolvedValue({ id: "m1", status: "sent" });
  adiarAteAJanelaAbrir.mockResolvedValue(null);
  nomesDosAtendentes.mockImplementation(async (_org: string, ids: string[]) =>
    new Map(ids.map((id) => [id, id === ANA ? "Ana" : "Bia"])),
  );
  sessao("agent");
});

describe("a configuração", () => {
  it("só vale com `ativo` booleano e com a variável no texto", () => {
    expect(avisoDeQuemAtende({})).toBeNull();
    expect(avisoDeQuemAtende(null)).toBeNull();
    expect(avisoDeQuemAtende({ aviso_de_quem_atende: { ...LIGADO, ativo: "true" } })).toBeNull();
    expect(avisoDeQuemAtende({ aviso_de_quem_atende: { ativo: true, texto: "Olá!" } })).toBeNull();
    expect(avisoDeQuemAtende({ aviso_de_quem_atende: LIGADO })).toEqual(LIGADO);
  });

  it("nome com `$&` entra como foi escrito", () => {
    expect(textoDoAviso("Oi, {{atendente}}. Sou {{atendente}}.", "$& Ana")).toBe("Oi, $& Ana. Sou $& Ana.");
  });
});

describe("o envio", () => {
  it("⭐ manda a frase com o nome, como regra automática e não como resposta de gente", async () => {
    expect(await avisar()).toEqual({ enviado: true, motivo: "enviado" });

    const [, contexto, mensagem] = sendMessageHandler.mock.calls[0]!;
    expect(mensagem).toMatchObject({ conversation_id: CONVERSA, type: "text", body: "Você será atendido por Ana." });
    expect(contexto).toMatchObject({
      organization_id: ORG,
      actor: { type: "webhook_source" },
      envioAgendadoIdempotente: true,
    });
    // Cliente admin não passa pela RLS: a organização é filtrada à mão.
    expect(banco.filtros).toContainEqual(["conversations", "organization_id", ORG]);
  });

  it("⭐ desligado de fábrica: sem o bloco, ou com `ativo: false`, nada sai", async () => {
    banco.settings = {};
    expect((await avisar()).motivo).toBe("desligado");
    banco.settings = { aviso_de_quem_atende: { ...LIGADO, ativo: false } };
    expect((await avisar()).motivo).toBe("desligado");
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("⭐ o id se repete no mesmo atendimento e muda com o atendente ou com o atendimento", async () => {
    await avisar();
    await avisar();
    banco.conversa = { ...banco.conversa, assigned_to_user_id: BIA };
    await avisar(BIA);
    banco.conversa = { ...banco.conversa, assigned_to_user_id: ANA, service_started_at: "2026-12-26T12:00:00Z" };
    await avisar();

    expect(idDoEnvio(1)).toBe(idDoEnvio(0));
    expect(new Set([0, 2, 3].map(idDoEnvio)).size).toBe(3);
  });

  it.each([
    ["grupo", { is_group: true }],
    ["conversa_encerrada", { status: "closed" }],
    ["cliente_nunca_escreveu", { last_inbound_at: null }],
    ["outro_dono", { assigned_to_user_id: BIA }],
  ])("não sai: %s", async (motivo, mudanca) => {
    banco.conversa = { ...banco.conversa, ...mudanca };
    expect(await avisar()).toEqual({ enviado: false, motivo });
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("⭐ número oficial com a janela de 24 h fechada: o envio nem é chamado", async () => {
    const oficial = { channel_sessions: { provider: CHANNEL_PROVIDER_META } };

    banco.conversa = { ...banco.conversa, ...oficial, last_inbound_at: haHoras(25) };
    expect(await avisar()).toEqual({ enviado: false, motivo: "janela_fechada" });
    expect(sendMessageHandler).not.toHaveBeenCalled();

    // Aberta no oficial, e canal sem janela com o cliente recente: sai.
    banco.conversa = { ...banco.conversa, last_inbound_at: haHoras(23) };
    expect((await avisar()).enviado).toBe(true);
    banco.conversa = {
      ...banco.conversa,
      channel_sessions: { provider: DEFAULT_CHANNEL_PROVIDER },
      last_inbound_at: haHoras(23),
    };
    expect((await avisar()).enviado).toBe(true);
  });

  it.each([
    ["há 25 horas", "2026-12-24T11:00:00Z"],
    ["há 54 dias", "2026-11-01T12:00:00Z"],
  ])("⭐ canal sem janela regulatória, cliente calado %s: o envio nem é chamado", async (_quando, ultima) => {
    banco.conversa = {
      ...banco.conversa,
      channel_sessions: { provider: DEFAULT_CHANNEL_PROVIDER },
      last_inbound_at: ultima,
    };
    expect(await avisar(ANA, new Date("2026-12-25T12:00:00Z"))).toEqual({
      enviado: false,
      motivo: "cliente_sem_mensagem_recente",
    });
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("⭐ transferência fora do horário de envio do número: descarta, não adia", async () => {
    const agora = new Date();
    adiarAteAJanelaAbrir.mockResolvedValueOnce("2026-12-26T11:00:00.000Z");
    expect(await avisar(ANA, agora, "transferir")).toEqual({ enviado: false, motivo: "fora_do_horario_de_envio" });
    expect(adiarAteAJanelaAbrir).toHaveBeenCalledWith(expect.anything(), ORG, "sessao-1", agora);
    expect(sendMessageHandler).not.toHaveBeenCalled();

    // Dentro do horário, o mesmo pedido sai.
    expect((await avisar(ANA, agora, "transferir")).enviado).toBe(true);
  });

  it("atendente sem nome no cadastro: não manda frase com buraco", async () => {
    nomesDosAtendentes.mockResolvedValue(new Map([[ANA, null]]));
    expect((await avisar()).motivo).toBe("atendente_sem_nome");
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("⭐ envio recusado (contato bloqueado) ou leitura que falha não lançam", async () => {
    sendMessageHandler.mockRejectedValueOnce(new Error("Contato bloqueou o atendimento."));
    expect(await avisar()).toEqual({ enviado: false, motivo: "erro" });
    sendMessageHandler.mockResolvedValueOnce({ id: "m1", status: "failed" });
    expect(await avisar()).toEqual({ enviado: false, motivo: "canal_recusou" });
    banco.erroDaOrg = true;
    expect(await avisar()).toEqual({ enviado: false, motivo: "erro" });
  });
});

describe("as rotas", () => {
  it("⭐ Assumir agenda o aviso com o nome de quem clicou, e responde sem esperar o canal", async () => {
    expect((await assumir(pedido({}), ctx)).status).toBe(200);
    expect(sendMessageHandler).not.toHaveBeenCalled();

    expect(agendadas).toHaveLength(1);
    await agendadas[0]!();
    expect(sendMessageHandler.mock.calls[0]![2].body).toBe("Você será atendido por Ana.");
  });

  it("⭐ quem perde a disputa pelo Assumir (409) não agenda aviso", async () => {
    linhasDaTroca = [];
    expect((await assumir(pedido({}), ctx)).status).toBe(409);
    expect(agendadas).toHaveLength(0);
  });

  it("⭐ Assumir fora do horário do número, com o cliente escrevendo há minutos: o aviso SAI", async () => {
    // Quem clicou está atendendo agora; a resposta manual dela sai a qualquer hora.
    adiarAteAJanelaAbrir.mockResolvedValue("2026-12-26T11:00:00.000Z");
    banco.conversa = { ...banco.conversa, last_inbound_at: haHoras(0.1) };
    expect((await assumir(pedido({}), ctx)).status).toBe(200);

    expect(agendadas).toHaveLength(1);
    expect(await agendadas[0]!()).toEqual({ enviado: true, motivo: "enviado" });
    expect(sendMessageHandler).toHaveBeenCalledTimes(1);
  });

  it("⭐ Transferir fora do horário do número: o aviso é descartado", async () => {
    // Quem recebe a conversa pode nem estar presente.
    adiarAteAJanelaAbrir.mockResolvedValue("2026-12-26T11:00:00.000Z");
    banco.conversa = { ...banco.conversa, assigned_to_user_id: BIA, last_inbound_at: haHoras(0.1) };
    expect((await transferir(pedido({ to_user_id: BIA }), ctx)).status).toBe(200);

    expect(agendadas).toHaveLength(1);
    expect(await agendadas[0]!()).toEqual({ enviado: false, motivo: "fora_do_horario_de_envio" });
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("⭐ Transferir avisa com o nome de quem RECEBEU a conversa", async () => {
    banco.conversa = { ...banco.conversa, assigned_to_user_id: BIA };
    expect((await transferir(pedido({ to_user_id: BIA }), ctx)).status).toBe(200);

    expect(agendadas).toHaveLength(1);
    await agendadas[0]!();
    expect(sendMessageHandler.mock.calls[0]![2].body).toBe("Você será atendido por Bia.");
  });
});

describe("/api/v1/settings/aviso-de-quem-atende", () => {
  it("GET sem nada gravado devolve desligado", async () => {
    sessao("manager");
    banco.settings = {};
    expect((await (await GET()).json()).data).toEqual({ ativo: false, texto: null });
  });

  it("GET segue aberto a gerente: quem vê a tela lê a opção", async () => {
    sessao("manager");
    expect((await GET()).status).toBe(200);
  });

  it("⭐ PATCH: admin grava sem apagar o resto do settings", async () => {
    sessao("admin");
    banco.settings = { routing: { mode: "round_robin" } };
    expect((await PATCH(pedido(LIGADO, "PATCH"))).status).toBe(200);
    expect(banco.updates).toEqual([
      { settings: { routing: { mode: "round_robin" }, aviso_de_quem_atende: LIGADO } },
    ]);
  });

  it("⭐ PATCH: gerente recebe 403 e nada é gravado (ligar é de quem administra a empresa)", async () => {
    sessao("manager");
    expect((await PATCH(pedido(LIGADO, "PATCH"))).status).toBe(403);
    sessao("agent");
    expect((await PATCH(pedido(LIGADO, "PATCH"))).status).toBe(403);
    expect(banco.updates).toHaveLength(0);
  });

  it("PATCH recusa texto sem a variável (422) e leitura que falhou (500), sem gravar", async () => {
    sessao("admin");
    expect((await PATCH(pedido({ ativo: true, texto: "Olá!" }, "PATCH"))).status).toBe(422);
    banco.erroDaOrg = true;
    expect((await PATCH(pedido(LIGADO, "PATCH"))).status).toBe(500);
    expect(banco.updates).toHaveLength(0);
  });
});
