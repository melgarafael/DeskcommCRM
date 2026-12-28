// @vitest-environment node
/**
 * AÇÃO `request_satisfaction` — "Pedir nota de 1 a 5 ao cliente".
 *
 * A automação abre o pedido de nota na conversa do contato e manda a pergunta
 * pelo MESMO caminho do encerramento (`pedirSatisfacao`). O que se mede:
 *
 *   - a conversa escolhida é a MAIS RECENTE do contato; com `channel_session_id`
 *     na config, a mais recente DAQUELE número (dois números, a nota vai para a
 *     conversa do número configurado);
 *   - a regra é o opt-in: a opção de satisfação da empresa desligada não impede;
 *   - fora da janela do número, o EVENTO INTEIRO é adiado (`postponeUntil`) e
 *     nenhum pedido nasce;
 *   - contato bloqueado (PARAR) é `skipped` sem pedido nascer;
 *   - sem conversa, pedido já aberto e falha de envio têm desfecho nomeado.
 *
 * Só o transporte (`sendMessageHandler`), a régua da janela e o limite diário
 * são dublados; o banco é um PostgREST em memória com o recorte usado.
 *
 * SABOTAGEM: tirar a guarda do contato do `postponeUntil` faz o caso do
 * bloqueado adiar em vez de pular; tirar o filtro do número faz o caso dos dois
 * números escolher a conversa errada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CHANNEL_PROVIDER_META, CHANNEL_PROVIDER_SOCIAL } from "@/lib/channels/capabilities";

type Linha = Record<string, unknown>;

const janela = vi.hoisted(() => ({ abreEm: null as string | null }));
const limite = vi.hoisted(() => ({ allowed: true, retry_at: null as string | null }));
const envio = vi.hoisted(() => ({ status: "sent" as string, lancar: false }));
const sendMessageHandler = vi.hoisted(() => vi.fn());

vi.mock("@/lib/automation/janela-do-canal", () => ({
  adiarAteAJanelaAbrir: vi.fn(async () => janela.abreEm),
}));
vi.mock("@/lib/automation/throttle", () => ({
  checkDailyLimit: vi.fn(async () => ({ allowed: limite.allowed, retry_at: limite.retry_at })),
  espacarEnvio: vi.fn(async () => undefined),
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { getAction } from "@/lib/automation/actions";
import "@/lib/automation/actions/request-satisfaction";
import type { ActionCtx } from "@/lib/automation/types";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { actionSchema } from "@/lib/schemas/webhooks";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const NUMERO_DO_HOTEL = "33333333-3333-4333-8333-333333333333";
const OUTRO_NUMERO = "44444444-4444-4444-8444-444444444444";
const CONVERSA_ANTIGA = "55555555-5555-4555-8555-555555555551";
const CONVERSA_RECENTE = "55555555-5555-4555-8555-555555555552";
const PEDIDO = "66666666-6666-4666-8666-666666666666";

type Filtro = (l: Linha) => boolean;

function bancoFalso(tabelas: Record<string, Linha[]>, opcoes: { pedidoDuplicado?: boolean } = {}) {
  const insertPedido = vi.fn();
  const updatePedido = vi.fn();
  function consulta(tabela: string) {
    const filtros: Filtro[] = [];
    let ordem: { coluna: string; asc: boolean } | null = null;
    let lim: number | null = null;
    let inserindo: Linha | null = null;
    let atualizando: Linha | null = null;
    const linhas = () => (tabelas[tabela] ??= []);
    async function resolver(unica: boolean) {
      if (inserindo) {
        if (tabela === "satisfacao_do_atendimento") {
          insertPedido(inserindo);
          if (opcoes.pedidoDuplicado) return { data: null, error: { code: "23505", message: "dup" } };
        }
        const linha = { id: PEDIDO, ...inserindo };
        linhas().push(linha);
        return { data: unica ? linha : [linha], error: null };
      }
      let achadas = linhas().filter((l) => filtros.every((f) => f(l)));
      if (atualizando) {
        if (tabela === "satisfacao_do_atendimento") updatePedido(atualizando);
        for (const l of achadas) Object.assign(l, atualizando);
        return { data: unica ? (achadas[0] ?? null) : achadas, error: null };
      }
      if (ordem) {
        const { coluna, asc } = ordem;
        achadas = [...achadas].sort((a, b) => {
          const va = (a[coluna] as string | null) ?? "";
          const vb = (b[coluna] as string | null) ?? "";
          return asc ? va.localeCompare(vb) : vb.localeCompare(va);
        });
      }
      if (lim !== null) achadas = achadas.slice(0, lim);
      return { data: unica ? (achadas[0] ?? null) : achadas, error: null };
    }
    const q = {
      select: () => q,
      insert: (l: Linha) => {
        inserindo = l;
        return q;
      },
      update: (l: Linha) => {
        atualizando = l;
        return q;
      },
      eq: (c: string, v: unknown) => {
        filtros.push((l) => l[c] === v);
        return q;
      },
      lt: (c: string, v: string) => {
        filtros.push((l) => String(l[c]) < v);
        return q;
      },
      is: (c: string, v: unknown) => {
        filtros.push((l) => (l[c] ?? null) === v);
        return q;
      },
      order: (c: string, o?: { ascending?: boolean }) => {
        ordem = { coluna: c, asc: o?.ascending !== false };
        return q;
      },
      limit: (n: number) => {
        lim = n;
        return q;
      },
      maybeSingle: () => resolver(true),
      then: (ok: (r: unknown) => unknown, erro?: (e: unknown) => unknown) => resolver(false).then(ok, erro),
    };
    return q;
  }
  return {
    admin: { from: (t: string) => consulta(t) } as unknown as SupabaseClient,
    insertPedido,
    updatePedido,
  };
}

interface Tabelas extends Record<string, Linha[]> {
  organizations: Linha[];
  contacts: Linha[];
  conversations: Linha[];
  satisfacao_do_atendimento: Linha[];
}

function tabelasPadrao(): Tabelas {
  return {
    organizations: [{ id: ORG, settings: {}, locale: "pt-BR" }],
    contacts: [{ id: CONTATO, organization_id: ORG, is_blocked: false, is_personal: false }],
    conversations: [
      {
        id: CONVERSA_ANTIGA,
        organization_id: ORG,
        contact_id: CONTATO,
        channel_session_id: NUMERO_DO_HOTEL,
        last_message_at: "2026-12-01T10:00:00.000Z",
      },
      {
        id: CONVERSA_RECENTE,
        organization_id: ORG,
        contact_id: CONTATO,
        channel_session_id: OUTRO_NUMERO,
        last_message_at: "2026-12-03T10:00:00.000Z",
      },
    ],
    satisfacao_do_atendimento: [],
  };
}

function ctxCom(admin: SupabaseClient, contato: Linha | undefined = undefined): ActionCtx {
  const contact = contato ?? {
    id: CONTATO,
    name: "Ana",
    is_blocked: false,
    phone_number: "+5511987654321",
    consent: null,
  };
  return {
    admin,
    organizationId: ORG,
    ruleId: "77777777-7777-4777-8777-777777777777",
    ruleName: "Hotel Mar · Nota no check-out",
    event: { id: "evento-1", organization_id: ORG, event_type: "lead.won", payload: {} } as unknown as EventRow,
    context: { event: {}, contact, reserva: { hotel: "Hotel Mar" } },
    requestId: "evento-1",
  };
}

const executor = () => getAction("request_satisfaction")!;

beforeEach(() => {
  janela.abreEm = null;
  limite.allowed = true;
  limite.retry_at = null;
  envio.status = "sent";
  envio.lancar = false;
  sendMessageHandler.mockReset();
  sendMessageHandler.mockImplementation(async () => {
    if (envio.lancar) throw new Error("canal fora do ar");
    return { id: "msg-1", status: envio.status };
  });
});

describe("request_satisfaction — o schema da regra", () => {
  it("aceita a ação com pergunta e número opcionais, e recusa pergunta vazia", () => {
    expect(actionSchema.safeParse({ type: "request_satisfaction", config: {} }).success).toBe(true);
    expect(
      actionSchema.safeParse({
        type: "request_satisfaction",
        config: { pergunta: "De 1 a 5?", channel_session_id: NUMERO_DO_HOTEL },
      }).success,
    ).toBe(true);
    expect(actionSchema.safeParse({ type: "request_satisfaction", config: { pergunta: "  " } }).success).toBe(false);
    expect(
      actionSchema.safeParse({ type: "request_satisfaction", config: { pergunta: "x".repeat(501) } }).success,
    ).toBe(false);
    expect(
      actionSchema.safeParse({ type: "request_satisfaction", config: { channel_session_id: "não-é-uuid" } }).success,
    ).toBe(false);
  });
});

describe("request_satisfaction — execute", () => {
  it("abre o pedido na conversa MAIS RECENTE do contato e envia a pergunta da regra", async () => {
    const { admin, insertPedido } = bancoFalso(tabelasPadrao());
    const r = await executor().execute(ctxCom(admin), {
      pergunta: "De 1 a 5, como foi sua estadia no {{reserva.hotel}}?",
    });
    expect(r).toMatchObject({ type: "request_satisfaction", status: "success" });
    expect(insertPedido.mock.calls[0]![0]).toMatchObject({
      conversation_id: CONVERSA_RECENTE,
      contact_id: CONTATO,
      status: "aguardando",
    });
    expect(sendMessageHandler.mock.calls[0]![2]).toMatchObject({
      conversation_id: CONVERSA_RECENTE,
      type: "text",
      body: "De 1 a 5, como foi sua estadia no Hotel Mar?",
      metadata: { pesquisa_de_satisfacao: true },
    });
  });

  it("com channel_session_id, usa a conversa mais recente DAQUELE número", async () => {
    const { admin, insertPedido } = bancoFalso(tabelasPadrao());
    const r = await executor().execute(ctxCom(admin), {
      pergunta: "De 1 a 5?",
      channel_session_id: NUMERO_DO_HOTEL,
    });
    expect(r.status).toBe("success");
    expect(insertPedido.mock.calls[0]![0]).toMatchObject({ conversation_id: CONVERSA_ANTIGA });
    expect(sendMessageHandler.mock.calls[0]![2]).toMatchObject({ conversation_id: CONVERSA_ANTIGA });
  });

  it("sem a opção de satisfação ligada na empresa, a regra ainda pede (a regra é o opt-in)", async () => {
    const tabelas = tabelasPadrao();
    tabelas.organizations = [{ id: ORG, settings: { satisfacao: { ligado: false } }, locale: "pt-BR" }];
    const { admin, insertPedido } = bancoFalso(tabelas);
    const r = await executor().execute(ctxCom(admin), {});
    expect(r.status).toBe("success");
    expect(insertPedido).toHaveBeenCalledTimes(1);
    // Sem pergunta na regra, sai a da empresa (aqui, a padrão).
    expect(sendMessageHandler.mock.calls[0]![2]).toMatchObject({
      body: "De 1 a 5, como você avalia este atendimento? Responda só com o número.",
    });
  });

  it("contato bloqueado é skipped com o motivo, sem pedido", async () => {
    const { admin, insertPedido } = bancoFalso(tabelasPadrao());
    const ctx = ctxCom(admin, { id: CONTATO, is_blocked: true, phone_number: "+5511987654321" });
    const r = await executor().execute(ctx, {});
    expect(r).toEqual({ type: "request_satisfaction", status: "skipped", detail: { reason: "contact_blocked" } });
    expect(insertPedido).not.toHaveBeenCalled();
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("contato pessoal é skipped pelo portão do pedido, sem pedido", async () => {
    const tabelas = tabelasPadrao();
    tabelas.contacts = [{ id: CONTATO, organization_id: ORG, is_blocked: false, is_personal: true }];
    const { admin, insertPedido } = bancoFalso(tabelas);
    const r = await executor().execute(ctxCom(admin), {});
    expect(r).toEqual({ type: "request_satisfaction", status: "skipped", detail: { reason: "contato_pessoal" } });
    expect(insertPedido).not.toHaveBeenCalled();
  });

  it("contato sem conversa é skipped com 'contato_sem_conversa'", async () => {
    const tabelas = tabelasPadrao();
    tabelas.conversations = [];
    const { admin, insertPedido } = bancoFalso(tabelas);
    const r = await executor().execute(ctxCom(admin), {});
    expect(r).toEqual({
      type: "request_satisfaction",
      status: "skipped",
      detail: { reason: "contato_sem_conversa" },
    });
    expect(insertPedido).not.toHaveBeenCalled();
  });

  it("com channel_session_id e nenhuma conversa naquele número, é skipped", async () => {
    const tabelas = tabelasPadrao();
    tabelas.conversations = tabelas.conversations.filter((c) => c.channel_session_id === OUTRO_NUMERO);
    const { admin } = bancoFalso(tabelas);
    const r = await executor().execute(ctxCom(admin), { channel_session_id: NUMERO_DO_HOTEL });
    expect(r).toMatchObject({ status: "skipped", detail: { reason: "contato_sem_conversa" } });
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("não usa conversa de OUTRA organização", async () => {
    const tabelas = tabelasPadrao();
    tabelas.conversations = tabelas.conversations.map((c) => ({
      ...c,
      organization_id: "99999999-9999-4999-8999-999999999999",
    }));
    const { admin } = bancoFalso(tabelas);
    const r = await executor().execute(ctxCom(admin), {});
    expect(r).toMatchObject({ status: "skipped", detail: { reason: "contato_sem_conversa" } });
  });

  it("pedido já aberto na conversa é skipped com 'ja_pedida'", async () => {
    const { admin } = bancoFalso(tabelasPadrao(), { pedidoDuplicado: true });
    const r = await executor().execute(ctxCom(admin), {});
    expect(r).toEqual({ type: "request_satisfaction", status: "skipped", detail: { reason: "ja_pedida" } });
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("falha ao enviar fecha o pedido como sem_nota e devolve failed", async () => {
    envio.status = "failed";
    const { admin, updatePedido } = bancoFalso(tabelasPadrao());
    const r = await executor().execute(ctxCom(admin), {});
    expect(r).toMatchObject({ type: "request_satisfaction", status: "failed", error: "pergunta_nao_enviada" });
    expect(updatePedido).toHaveBeenCalledWith({ status: "sem_nota" });
  });

  it("envio que lança também fecha o pedido e devolve failed, sem lançar", async () => {
    envio.lancar = true;
    const { admin, updatePedido } = bancoFalso(tabelasPadrao());
    const r = await executor().execute(ctxCom(admin), {});
    expect(r).toMatchObject({ type: "request_satisfaction", status: "failed", error: "internal_error" });
    expect(updatePedido).toHaveBeenCalledWith({ status: "sem_nota" });
  });
});

describe("request_satisfaction — postponeUntil (o evento inteiro espera)", () => {
  it("fora da janela do número, postponeUntil devolve o instante de abertura e nada nasce", async () => {
    janela.abreEm = "2026-12-04T10:00:00.000Z";
    const { admin, insertPedido } = bancoFalso(tabelasPadrao());
    expect(await executor().postponeUntil!(ctxCom(admin), {})).toBe("2026-12-04T10:00:00.000Z");
    expect(insertPedido).not.toHaveBeenCalled();
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it("a janela consultada é a do número da conversa escolhida", async () => {
    const { adiarAteAJanelaAbrir } = await import("@/lib/automation/janela-do-canal");
    const { admin } = bancoFalso(tabelasPadrao());
    await executor().postponeUntil!(ctxCom(admin), { channel_session_id: NUMERO_DO_HOTEL });
    expect(vi.mocked(adiarAteAJanelaAbrir)).toHaveBeenLastCalledWith(admin, ORG, NUMERO_DO_HOTEL);
  });

  it("limite diário do número estourado adia até o retry", async () => {
    limite.allowed = false;
    limite.retry_at = "2026-12-04T07:00:00.000Z";
    const { admin } = bancoFalso(tabelasPadrao());
    expect(await executor().postponeUntil!(ctxCom(admin), {})).toBe("2026-12-04T07:00:00.000Z");
  });

  it("contato bloqueado NÃO adia (o execute pula com o motivo)", async () => {
    janela.abreEm = "2026-12-04T10:00:00.000Z";
    const { admin } = bancoFalso(tabelasPadrao());
    const ctx = ctxCom(admin, { id: CONTATO, is_blocked: true, phone_number: "+5511987654321" });
    expect(await executor().postponeUntil!(ctx, {})).toBeNull();
  });

  it("sem conversa NÃO adia", async () => {
    janela.abreEm = "2026-12-04T10:00:00.000Z";
    const tabelas = tabelasPadrao();
    tabelas.conversations = [];
    const { admin } = bancoFalso(tabelas);
    expect(await executor().postponeUntil!(ctxCom(admin), {})).toBeNull();
  });
});

describe("request_satisfaction — guarda do contato na sessão social (#6508)", () => {
  const SOCIAL = {
    id: CONTATO,
    is_blocked: false,
    is_personal: false,
    phone_number: null,
    social_identity: "instagram:0123456789abcdef01234567:participante-1",
  };

  function tabelasComSessao(provider: string): Tabelas {
    const tabelas = tabelasPadrao();
    tabelas.contacts = [
      { id: CONTATO, organization_id: ORG, is_blocked: false, is_personal: false, phone_number: null },
    ];
    tabelas.channel_sessions = [
      { id: OUTRO_NUMERO, organization_id: ORG, provider },
    ];
    return tabelas;
  }

  it("contato social sem telefone em sessão social: o pedido sai pela sessão", async () => {
    const { admin, insertPedido } = bancoFalso(tabelasComSessao(CHANNEL_PROVIDER_SOCIAL));

    const r = await executor().execute(ctxCom(admin, SOCIAL), {});

    expect(r.status).toBe("success");
    expect(insertPedido).toHaveBeenCalledTimes(1);
    expect(sendMessageHandler).toHaveBeenCalledTimes(1);
  });

  it("sessão de WhatsApp com contato social sem telefone: no_phone", async () => {
    const { admin, insertPedido } = bancoFalso(tabelasComSessao(CHANNEL_PROVIDER_META));

    const r = await executor().execute(ctxCom(admin, SOCIAL), {});

    expect(r).toEqual({
      type: "request_satisfaction",
      status: "skipped",
      detail: { reason: "no_phone" },
    });
    expect(insertPedido).not.toHaveBeenCalled();
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });
});
