/**
 * AÇÃO `send_whatsapp_message` — GUARDA DO CONTATO POR SESSÃO (#6508).
 *
 * O contato que entra pela DM do Instagram nasce só com `social_identity`,
 * sem `phone_number` (`upsertSocialContact`). A guarda estrita recusava todo
 * envio sem telefone (`no_phone`), mesmo quando a sessão configurada é a
 * sessão social da própria conversa (`CHANNEL_PROVIDER_SOCIAL`).
 *
 * O que se prova aqui:
 *   - contato social sem telefone + sessão social → a ação envia
 *     pela sessão social (transporte chamado, origem com a sessão);
 *   - contato sem telefone e SEM `social_identity` → `no_phone`;
 *   - contato bloqueado ou com recusa registrada → bloqueio de sempre;
 *   - sessão de WhatsApp (provider diferente do social) com contato
 *     sem telefone → `no_phone` (o controle que impede afrouxar a guarda).
 *
 * O banco é um dublê do cliente admin; o transporte é o único dublê de efeito.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";

const sendMessageHandler = vi.hoisted(() => vi.fn());
const espacarEnvio = vi.hoisted(() => vi.fn());

vi.mock("@/lib/automation/janela-do-canal", () => ({
  adiarAteAJanelaAbrir: vi.fn(async () => null),
}));
vi.mock("@/lib/automation/throttle", () => ({
  espacarEnvio,
  checkDailyLimit: vi.fn(async () => ({ allowed: true, retry_at: null })),
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { getAction } from "@/lib/automation/actions";
import { CHANNEL_PROVIDER_META, CHANNEL_PROVIDER_SOCIAL } from "@/lib/channels/capabilities";
import "@/lib/automation/actions/send-whatsapp";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESSAO_SOCIAL = "22222222-2222-4222-8222-222222222222";
const SESSAO_WHATSAPP = "33333333-3333-4333-8333-333333333333";
const EVENTO = "44444444-4444-4444-8444-444444444444";
const FRONTEIRA = {
  organization_id: ORG,
  contact_id: "contato-1",
  conversation_id: "conversa-1",
  service_revision: 1,
  demanda_id: null,
  demanda_revision: null,
  status: "open",
  demanda_fechada_em: null,
};

const CONTATO_SOCIAL = {
  id: "contato-1",
  is_blocked: false,
  phone_number: null as string | null,
  social_identity: "instagram:0123456789abcdef01234567:participante-1",
  consent: null as unknown,
};

interface Ida {
  tabela: string;
  operacao: "select" | "update";
  filtros: Record<string, unknown>;
}

/**
 * Dublê do cliente admin. `provider` é o provider da sessão consultada em
 * `channel_sessions` — é o dado que a guarda por sessão lê.
 */
function bancoFalso(opcoes: { provider: string }) {
  const idas: Ida[] = [];
  const from = (tabela: string) => {
    let operacao: "select" | "update" = "select";
    const filtros: Record<string, unknown> = {};
    const q: Record<string, unknown> = {};
    for (const metodo of ["select", "eq", "is", "in", "order", "limit", "gte"]) {
      q[metodo] = (...args: unknown[]) => {
        if (metodo === "eq" && typeof args[0] === "string") filtros[args[0]] = args[1];
        return q;
      };
    }
    q.update = () => {
      operacao = "update";
      return q;
    };
    q.maybeSingle = async () => {
      idas.push({ tabela, operacao, filtros: { ...filtros } });
      if (tabela === "channel_sessions") {
        return { data: { provider: opcoes.provider }, error: null };
      }
      if (tabela === "conversations") {
        return { data: { channel_session_id: SESSAO_SOCIAL, last_inbound_at: new Date().toISOString() }, error: null };
      }
      if (tabela === "organizations") return { data: { settings: {} }, error: null };
      return { data: null, error: null };
    };
    q.single = q.maybeSingle;
    q.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
      if (tabela !== "calendar_appointments") throw new Error(`leitura em lista não prevista: ${tabela}`);
      idas.push({ tabela, operacao, filtros: { ...filtros } });
      return Promise.resolve({ data: [], error: null }).then(resolve, reject);
    };
    return q;
  };
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "fn_service_event_origin") {
      expect(args.p_org).toBe(ORG);
      expect(args.p_event).toBe(EVENTO);
      expect(args.p_contact).toBe("contato-1");
      return { data: FRONTEIRA, error: null };
    }
    if (name === "fn_service_boundary") return { data: FRONTEIRA, error: null };
    throw new Error(`RPC não prevista: ${name}`);
  });
  return { admin: { from, rpc } as unknown as ActionCtx["admin"], rpc, idas };
}

function executar(
  admin: ActionCtx["admin"],
  contato: Record<string, unknown>,
  sessao = SESSAO_SOCIAL,
): Promise<ActionResultDetail> {
  const acao = getAction("send_whatsapp_message");
  if (!acao) throw new Error("send_whatsapp_message não está registrada");
  const ctx: ActionCtx = {
    admin,
    organizationId: ORG,
    ruleId: "regra-1",
    ruleName: "Palavra-chave na DM",
    event: { id: EVENTO } as ActionCtx["event"],
    requestId: "req-1",
    context: { contact: contato },
  };
  return acao.execute(ctx, { channel_session_id: sessao, template: "Oi!" });
}

beforeEach(() => {
  vi.clearAllMocks();
  sendMessageHandler.mockResolvedValue({ id: "mensagem-1", status: "sent" });
  espacarEnvio.mockResolvedValue(undefined);
});

describe("send_whatsapp_message — guarda do contato na sessão social (#6508)", () => {
  it("contato social sem telefone em sessão social: envia pela sessão social", async () => {
    const { admin, rpc, idas } = bancoFalso({ provider: CHANNEL_PROVIDER_SOCIAL });

    const r = await executar(admin, CONTATO_SOCIAL, SESSAO_SOCIAL);

    expect(r).toMatchObject({ type: "send_whatsapp_message", status: "success" });
    // A sessão que decide a guarda é lida DENTRO da organização da regra.
    expect(idas).toContainEqual({
      tabela: "channel_sessions",
      operacao: "select",
      filtros: { organization_id: ORG, id: SESSAO_SOCIAL },
    });
    expect(sendMessageHandler).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(
      "fn_service_event_origin",
      expect.objectContaining({ p_session: SESSAO_SOCIAL, p_contact: CONTATO_SOCIAL.id }),
    );
  });

  it("contato sem telefone e sem social_identity: no_phone", async () => {
    const { admin } = bancoFalso({ provider: CHANNEL_PROVIDER_SOCIAL });

    const r = await executar(
      admin,
      { id: "contato-2", is_blocked: false, phone_number: null, consent: null },
      SESSAO_SOCIAL,
    );

    expect(r).toEqual({
      type: "send_whatsapp_message",
      status: "skipped",
      detail: { reason: "no_phone" },
    });
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("contato social bloqueado em sessão social: contact_blocked", async () => {
    const { admin } = bancoFalso({ provider: CHANNEL_PROVIDER_SOCIAL });

    const r = await executar(admin, { ...CONTATO_SOCIAL, is_blocked: true }, SESSAO_SOCIAL);

    expect(r).toEqual({
      type: "send_whatsapp_message",
      status: "skipped",
      detail: { reason: "contact_blocked" },
    });
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("contato social com recusa registrada em sessão social: consent_declined", async () => {
    const { admin } = bancoFalso({ provider: CHANNEL_PROVIDER_SOCIAL });

    const r = await executar(
      admin,
      {
        ...CONTATO_SOCIAL,
        consent: {
          marketing: { granted_at: null, declined_at: "2026-12-01T12:00:00.000Z" },
        },
      },
      SESSAO_SOCIAL,
    );

    expect(r).toEqual({
      type: "send_whatsapp_message",
      status: "skipped",
      detail: { reason: "consent_declined" },
    });
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("sessão de WhatsApp com contato social sem telefone: no_phone", async () => {
    const { admin } = bancoFalso({ provider: CHANNEL_PROVIDER_META });

    const r = await executar(admin, CONTATO_SOCIAL, SESSAO_WHATSAPP);

    expect(r).toEqual({
      type: "send_whatsapp_message",
      status: "skipped",
      detail: { reason: "no_phone" },
    });
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });
});
