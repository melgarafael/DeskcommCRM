import { createHmac } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { metadataInicialDoCanal } from "@/lib/ai/elegibilidade/pre-go-live";

/**
 * O CAMINHO INTEIRO da resposta privada ao comentário (#5932).
 *
 * O #4075 já provou a entrada: webhook assinado `comment.received` → linha em
 * `channel_comments` → UM evento `instagram.comment`. O que este arquivo
 * acrescenta é a SAÍDA nova, na mesma ordem em que ela acontece de verdade:
 *
 *   1. comentário com a palavra → uma linha, um evento, UMA chamada ao provedor;
 *   2. a URL e o corpo levam o post, o comentário e a conta da SESSÃO;
 *   3. reentrega do webhook não duplica linha, evento nem chamada;
 *   4. comentário do próprio perfil não vira linha, evento nem chamada;
 *   5. sem a palavra, nada nasce — a ação não é um gatilho paralelo.
 *
 * O dublê de banco filtra de verdade (`eq`), grava, respeita o índice único de
 * `channel_comments` e registra o `emit_event`. Um dublê que só conta chamadas
 * deixaria a reentrega passar verde sem provar nada. A credencial e o `fetch`
 * são dublados: nenhum pedido sai desta máquina.
 */
const { credsMock, socialRequestMock } = vi.hoisted(() => ({
  credsMock: vi.fn(),
  socialRequestMock: vi.fn(),
}));

vi.mock("@/lib/channels/zernio/credentials", async (orig) => ({
  ...(await orig<typeof import("@/lib/channels/zernio/credentials")>()),
  zernioCredsForAccountId: credsMock,
}));

vi.mock("@/lib/channels/social/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/channels/social/client")>()),
  socialRequest: socialRequestMock,
}));

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SendMessageInput } from "@/lib/schemas";
import { socialMessageId } from "@/lib/channels/social/catalog";

const ORG_A = "11111111-1111-4111-8111-1111111111a1";
const SESSAO = "22222222-2222-4222-8222-22222222222a";
const CONTA = "conta-instagram-1";
const POST = "17890000000000001";
const CODIGO = "ABC123";
const LINK = `https://www.instagram.com/p/${CODIGO}/`;
const REGRA = "33333333-3333-4333-8333-3333333333a1";
const SECRET = "segredo-longo-o-suficiente-para-assinar";

type Linha = Record<string, unknown>;

const estado: Record<string, Linha[]> = {};
const eventos: Linha[] = [];
let modoDoReceipt: "normal" | "falha_antes" | "falha_primeira" | "perde_resposta" = "normal";
let chamadasDoReceipt = 0;
let aoChamarReceipt: (() => Promise<void>) | undefined;
const upsertsDoComentario: Array<{ onConflict?: string; ignoreDuplicates?: boolean }> = [];

function zerar() {
  for (const tabela of Object.keys(estado)) delete estado[tabela];
  estado.channel_sessions = [
    {
      id: SESSAO,
      organization_id: ORG_A,
      provider: "zernio_social",
      zernio_account_id: CONTA,
      status: "WORKING",
      archived_at: null,
      metadata: { social_platform: "instagram" },
    },
  ];
  estado.organizations = [
    {
      id: ORG_A,
      locale: "pt-BR",
      timezone: "America/Sao_Paulo",
      status: "active",
      settings: {},
    },
  ];
  estado.contacts = [];
  estado.contact_identities = [];
  estado.channel_comments = [];
  estado.automation_rules = [regraDaResposta()];
  estado.automation_rule_runs = [];
  eventos.length = 0;
  modoDoReceipt = "normal";
  chamadasDoReceipt = 0;
  aoChamarReceipt = undefined;
  upsertsDoComentario.length = 0;
}

/** Chave do índice único de `channel_comments` (migration 9678). */
const chaveDoComentario = (l: Linha) => `${l.organization_id}|${l.provider}|${l.external_id}`;

function tabelaDe(nome: string) {
  estado[nome] ??= [];
  return estado[nome];
}

function construtor(
  nome: string,
  op: "select" | "insert" | "update" | "upsert" | "delete",
  corpo?: Linha,
  opcoes?: { onConflict?: string; ignoreDuplicates?: boolean },
) {
  const filtros: Array<[string, unknown]> = [];
  const emListas: Array<[string, unknown[]]> = [];
  const diferentes: Array<[string, unknown]> = [];
  let ordenarPor: string | null = null;
  let resolvido: { data: Linha[]; error: { code?: string; message?: string } | null } | null = null;

  const casam = (l: Linha) =>
    filtros.every(([coluna, valor]) => (l[coluna] ?? null) === valor) &&
    emListas.every(([coluna, valores]) => valores.includes(l[coluna] ?? null)) &&
    diferentes.every(([coluna, valor]) => (l[coluna] ?? null) !== valor);

  const resolver = (): { data: Linha[]; error: { code?: string; message?: string } | null } => {
    if (resolvido) return resolvido;
    const linhas = tabelaDe(nome);
    if (op === "insert" && nome === "messages") {
      const entrada = corpo ?? {};
      if (
        linhas.some(
          (l) =>
            l.organization_id === entrada.organization_id &&
            l.external_id === entrada.external_id,
        )
      ) {
        resolvido = { data: [], error: { code: "23505", message: "duplicate key" } };
        return resolvido;
      }
    }
    if (op === "insert" || op === "upsert") {
      const entrada = corpo ?? {};
      if (op === "upsert") {
        const chave = chaveDoComentario(entrada);
        const conflitoCerto = opcoes?.onConflict === "organization_id,provider,external_id";
        const existente = conflitoCerto
          ? linhas.find((l) => chaveDoComentario(l) === chave)
          : undefined;
        if (existente) {
          // O comportamento REAL do Postgres: com ignoreDuplicates devolve
          // zero linhas e não mexe; sem ele, atualiza e devolve a linha.
          if (opcoes?.ignoreDuplicates === true) {
            resolvido = { data: [], error: null };
            return resolvido;
          }
          Object.assign(existente, entrada);
          resolvido = { data: [existente], error: null };
          return resolvido;
        }
        // Sem a chave declarada o "upsert" não deduplica: é o defeito que o
        // teste precisa enxergar.
        if (!conflitoCerto) {
          const duplicada = { id: `${nome}-${linhas.length + 1}`, ...entrada };
          linhas.push(duplicada);
          resolvido = { data: [duplicada], error: null };
          return resolvido;
        }
      }
      const linha = { id: `${nome}-${linhas.length + 1}`, ...entrada };
      linhas.push(linha);
      resolvido = { data: [linha], error: null };
      return resolvido;
    }
    if (op === "update") {
      const afetadas = linhas.filter(casam);
      const novoExternal = corpo?.external_id;
      if (nome === "messages" && typeof novoExternal === "string" && novoExternal !== "") {
        const colisao = linhas.some(
          (l) =>
            !afetadas.includes(l) &&
            l.organization_id === (corpo?.organization_id ?? l.organization_id) &&
            l.external_id === novoExternal,
        );
        if (colisao) {
          resolvido = { data: [], error: { code: "23505", message: "duplicate key" } };
          return resolvido;
        }
      }
      for (const l of afetadas) Object.assign(l, corpo ?? {});
      resolvido = { data: afetadas, error: null };
      return resolvido;
    }
    if (op === "delete") {
      const afetadas = linhas.filter(casam);
      estado[nome] = linhas.filter((l) => !afetadas.includes(l));
      resolvido = { data: afetadas, error: null };
      return resolvido;
    }
    const achadas = linhas.filter(casam);
    const ordenadas = ordenarPor
      ? [...achadas].sort((a, b) =>
          String(a[ordenarPor!] ?? "").localeCompare(String(b[ordenarPor!] ?? "")),
        )
      : achadas;
    resolvido = { data: ordenadas, error: null };
    return resolvido;
  };

  const q: Record<string, unknown> = {
    select: () => q,
    eq: (coluna: string, valor: unknown) => {
      filtros.push([coluna, valor]);
      return q;
    },
    is: (coluna: string, valor: unknown) => {
      filtros.push([coluna, valor]);
      return q;
    },
    in: (coluna: string, valores: unknown[]) => {
      emListas.push([coluna, valores]);
      return q;
    },
    neq: (coluna: string, valor: unknown) => {
      diferentes.push([coluna, valor]);
      return q;
    },
    like: () => q,
    gte: () => q,
    lte: () => q,
    or: () => q,
    not: () => q,
    order: (coluna: string) => {
      ordenarPor = coluna;
      return q;
    },
    limit: () => q,
    maybeSingle: async () => {
      const { data, error } = resolver();
      // O PostgREST devolve uma LINHA nova, não uma referência viva ao dublê.
      // Sem o clone, uma atualização posterior do callback (message.failed/read)
      // mutava o objeto já capturado pelo handler e escondia a corrida.
      return { data: data[0] ? structuredClone(data[0]) : null, error };
    },
    single: async () => {
      const { data, error } = resolver();
      return { data: data[0] ? structuredClone(data[0]) : null, error };
    },
    then: (ok: (v: unknown) => unknown) => Promise.resolve(resolver()).then(ok),
  };
  return q;
}

const admin = {
  rpc: async (nome: string, args: Linha) => {
    if (nome === "fn_upsert_wa_conversation") {
      const id = "conv-1";
      const conversas = (estado.conversations ??= []);
      if (!conversas.some((c) => c.id === id)) {
        conversas.push({
          id,
          organization_id: args.p_org,
          contact_id: args.p_contact,
          channel_session_id: args.p_session,
          bot_silenced_until: null,
        });
      }
      return { data: id, error: null };
    }
    if (nome === "fn_reply_delivery_policy" || nome === "fn_reply_receipt_policy") {
      return {
        data: {
          current: true,
          context_current: true,
          contact_id: "55555555-5555-4555-8555-555555555555",
          conversation_id: "22222222-2222-4222-8222-222222222222",
          channel_session_id: "44444444-4444-4444-8444-444444444444",
          draft_id: "66666666-6666-4666-8666-666666666666",
          body: "oi",
          agent_id: "77777777-7777-4777-8777-777777777777",
        },
        error: null,
      };
    }
    if (nome === "fn_reply_prepare") return { data: true, error: null };
    if (nome === "fn_reply_record_receipt") {
      chamadasDoReceipt += 1;
      if (aoChamarReceipt) {
        const uma = aoChamarReceipt;
        aoChamarReceipt = undefined;
        await uma();
      }
      if (modoDoReceipt === "falha_antes") {
        return { data: null, error: { message: "timeout antes do commit" } };
      }
      if (modoDoReceipt === "falha_primeira" && chamadasDoReceipt === 1) {
        return { data: null, error: { message: "timeout antes do commit" } };
      }
      const mensagem = String(args.p_message);
      const externo = String(args.p_external ?? "");
      const mensagens = (estado.messages ??= []);
      // Fiel à transação nova: escolhe a linha mais recente do callback pelo
      // external_id exato e pelo mesmo envio (org/conversa/sessão/contato,
      // saída), captura status/tempos/erro, apaga a duplicata e grava no
      // original MANTENDO o sent_via original.
      const candidatos = mensagens.filter(
        (m) =>
          m.id !== mensagem &&
          m.organization_id === args.p_org &&
          (m.sent_via === "automation" || m.sent_via === "external_device") &&
          m.external_id === externo,
      );
      const callback = [...candidatos].sort((a, b) => {
        const ua = String(a.updated_at ?? a.created_at ?? "");
        const ub = String(b.updated_at ?? b.created_at ?? "");
        return ua === ub ? String(b.id).localeCompare(String(a.id)) : ub.localeCompare(ua);
      })[0];
      estado.messages = mensagens.filter((m) => !candidatos.includes(m));
      const linha = (estado.messages ?? []).find((m) => m.id === mensagem);
      if (!linha) return { data: null, error: null };
      Object.assign(linha, {
        external_id: externo,
        status: callback?.status ?? "sent",
        ack: callback?.ack ?? 0,
        ...(callback?.sent_at ? { sent_at: callback.sent_at } : {}),
        ...(callback?.delivered_at ? { delivered_at: callback.delivered_at } : {}),
        ...(callback?.read_at ? { read_at: callback.read_at } : {}),
        ...(callback?.error_code ? { error_code: callback.error_code } : {}),
        ...(callback?.error_message ? { error_message: callback.error_message } : {}),
      });
      if (modoDoReceipt === "perde_resposta" && args.p_job === "job-1") {
        // O commit já aconteceu; a resposta se perde e o canal reporta falha
        // nesse intervalo. O handler não pode repetir a escrita.
        await entregar({
          id: "evt-falha",
          event: "message.failed",
          account: { id: CONTA, platform: "instagram" },
          message: {
            id: "msg-api-1",
            platformMessageId: "msg-api-1",
            conversationId: "conv-1",
            platform: "instagram",
            direction: "outgoing",
            sentVia: "api",
            text: "oi",
            attachments: [],
            sentAt: new Date().toISOString(),
          },
          conversation: { participantId: "autor_1", participantName: "Cliente" },
          timestamp: new Date().toISOString(),
        });
        throw new Error("receipt_response_lost_after_commit");
      }
      return { data: linha, error: null };
    }
    if (nome !== "emit_event") return { data: null, error: null };
    const linha = {
      id: `evento-${eventos.length + 1}`,
      event_type: args.p_event_type,
      entity_kind: args.p_entity_kind,
      entity_id: args.p_entity_id,
      payload: args.p_payload ?? {},
      metadata: args.p_metadata ?? {},
      organization_id: args.p_organization_id,
    };
    eventos.push(linha);
    return { data: linha.id, error: null };
  },
  from: (nome: string) => ({
    select: () => construtor(nome, "select"),
    insert: (corpo: Linha) => construtor(nome, "insert", corpo),
    update: (corpo: Linha) => construtor(nome, "update", corpo),
    delete: () => construtor(nome, "delete"),
    upsert: (corpo: Linha, opcoes?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
      if (nome === "channel_comments") {
        upsertsDoComentario.push({
          onConflict: opcoes?.onConflict,
          ignoreDuplicates: opcoes?.ignoreDuplicates,
        });
      }
      return construtor(nome, "upsert", corpo, opcoes);
    },
  }),
} as never;

import { runAutomationForEvent } from "@/lib/automation/engine";
import { handleInboundWebhook, type InboundWebhookInput } from "@/lib/channels/inbound";
import type { EventRow } from "@/lib/event-log/dispatcher";
import "@/lib/automation/actions/reply-private-comment";

function payloadDoComentario(over: Linha = {}, comentario: Linha = {}) {
  return {
    id: "evt-comentario-1",
    event: "comment.received",
    account: { id: CONTA, platform: "instagram", username: "loja" },
    comment: {
      id: "comentario-1",
      postId: null,
      platformPostId: POST,
      platform: "instagram",
      text: "QUERO o link",
      author: { id: "autor_1", username: "cliente", name: "Cliente" },
      createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      isReply: false,
      parentCommentId: null,
      ...comentario,
    },
    post: { id: null, platformPostId: POST, permalink: LINK },
    timestamp: new Date().toISOString(),
    ...over,
  };
}

const firmar = (corpo: string) => createHmac("sha256", SECRET).update(corpo, "utf8").digest("hex");

async function entregar(payload: Linha) {
  const rawBody = JSON.stringify(payload);
  const entrada: InboundWebhookInput = {
    session: {
      id: SESSAO,
      organization_id: ORG_A,
      provider: "zernio_social",
      display_name: "instagram · loja",
      phone_number: null,
    },
    rawBody,
    headers: new Headers({ "x-zernio-signature": firmar(rawBody) }),
    secret: SECRET,
  };
  return handleInboundWebhook(admin, entrada);
}

/** Roda o motor para cada evento emitido — é o que o dreno faz na vida real. */
async function drenar() {
  for (const evento of eventos) {
    const row: EventRow = {
      id: String(evento.id),
      organization_id: String(evento.organization_id),
      event_type: String(evento.event_type),
      entity_kind: String(evento.entity_kind),
      entity_id: (evento.entity_id as string | null) ?? null,
      payload: evento.payload as Record<string, unknown>,
      metadata: evento.metadata as Record<string, unknown>,
      consumed_by: [],
      attempts: 0,
    };
    await runAutomationForEvent(admin, row);
  }
}

function regraDaResposta(over: Linha = {}) {
  return {
    id: REGRA,
    organization_id: ORG_A,
    name: "Responde quem comentou QUERO",
    trigger_event: "instagram.comment",
    is_active: true,
    conditions: [],
    actions: [
      {
        type: "reply_private_comment",
        config: { template: "Oi {{primeiro_nome}}, mandei o link no seu direct." },
      },
    ],
    trigger_config: { posts: [POST], palavras: ["QUERO"] },
    created_at: new Date().toISOString(),
    run_count: 0,
    ...over,
  };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  zerar();
  process.env.ZERNIO_API_BASE_URL = "https://zernio.test/api";
  credsMock.mockReset();
  credsMock.mockResolvedValue({
    accountId: CONTA,
    apiKey: "chave-de-teste",
    baseUrl: "https://zernio.test/api",
    source: "session",
  });
  fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ status: "success", messageId: "msg-1", commentId: "comentario-1", platform: "instagram" }),
        { status: 200 },
      ),
  );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.ZERNIO_API_BASE_URL;
});

describe("⭐ o comentário com a palavra vira UMA resposta privada", () => {
  it("uma linha, UM evento e UMA chamada com o post, o comentário e a conta certos", async () => {
    await entregar(payloadDoComentario());
    expect(estado.channel_comments).toHaveLength(1);
    expect(eventos).toHaveLength(1);

    await drenar();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://zernio.test/api/v1/inbox/comments/${POST}/comentario-1/private-reply`,
    );
    expect(JSON.parse(String(init.body))).toEqual({
      accountId: CONTA,
      message: "Oi Cliente, mandei o link no seu direct.",
    });
    expect(estado.automation_rule_runs).toHaveLength(1);
    expect(estado.automation_rule_runs![0]!).toMatchObject({
      organization_id: ORG_A,
      rule_id: REGRA,
      status: "success",
    });
  });
});

describe("reentrega do webhook", () => {
  it("duas entregas do MESMO comentário: uma linha, um evento, uma chamada", async () => {
    const payload = payloadDoComentario();
    await entregar(payload);
    await entregar(payload);
    await drenar();

    expect(estado.channel_comments).toHaveLength(1);
    expect(eventos).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("o próprio perfil e o comentário sem palavra", () => {
  it("comentário do próprio perfil: não vira linha, evento nem chamada", async () => {
    const r = await entregar(
      payloadDoComentario(
        { account: { id: CONTA, platform: "instagram" } },
        {
          author: { id: "perfil-1", username: "loja", isOwnAccount: true },
          text: "QUERO — resposta da própria loja",
        },
      ),
    );

    expect((r as { ok: true; body: Linha }).body).toMatchObject({
      status: "ignored",
      reason: "comentario_do_proprio_perfil",
    });
    expect(estado.channel_comments).toHaveLength(0);
    expect(eventos).toHaveLength(0);
    await drenar();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("comentário sem a palavra: nada nasce, nenhuma chamada", async () => {
    const r = await entregar(payloadDoComentario({}, { text: "que post lindo" }));
    expect((r as { ok: true; body: Linha }).body).toMatchObject({
      status: "ignored",
      reason: "comentario_sem_regra_nem_ficha",
    });
    expect(estado.channel_comments).toHaveLength(0);
    expect(eventos).toHaveLength(0);
    await drenar();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("o evento do comentário carrega a sessão, o post e o contato que a ação confere", async () => {
    await entregar(payloadDoComentario());
    expect(eventos[0]!.payload).toMatchObject({
      comment_id: "comentario-1",
      post_id: POST,
      channel_session_id: SESSAO,
      contact_id: "contacts-1",
    });
  });
});
describe("modo de teste do canal: o comentário não fura a lista", () => {
  function canalEmTeste(extra: Linha = {}) {
    estado.channel_sessions![0]!.metadata = {
      ...metadataInicialDoCanal(),
      social_platform: "instagram",
      ...extra,
    };
  }

  it("contato fora da lista: linha e evento existem, mas ZERO chamadas", async () => {
    await entregar(payloadDoComentario());
    canalEmTeste();
    await drenar();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(estado.automation_rule_runs).toHaveLength(1);
    expect(estado.automation_rule_runs![0]!.status).toBe("failed");
    expect((estado.automation_rule_runs![0]!.actions_result as Linha[])[0]).toMatchObject({
      type: "reply_private_comment",
      status: "skipped",
      detail: { reason: "fora_da_lista_de_teste" },
    });
  });

  it("a identidade social do comentarista NA lista: uma chamada, mesmo sem telefone", async () => {
    await entregar(payloadDoComentario());
    const identidade = "instagram:0123456789abcdef01234567:autor_1";
    estado.contacts![0]!.social_identity = identidade;
    canalEmTeste({ ai_test_social_identities: [identidade] });
    await drenar();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(estado.automation_rule_runs![0]!.status).toBe("success");
  });

  it("canal formalmente aberto: uma chamada sem lista", async () => {
    await entregar(payloadDoComentario());
    canalEmTeste({ ai_gate_mode: "open" });
    await drenar();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(estado.automation_rule_runs![0]!.status).toBe("success");
  });
});

describe("anonimização entre a fila e o envio", () => {
  it("contato anonimizado depois de enfileirar: zero chamadas, motivo próprio", async () => {
    await entregar(payloadDoComentario());
    estado.contacts![0]!.is_anonymized = true;
    await drenar();

    expect(fetchMock).not.toHaveBeenCalled();
    expect((estado.automation_rule_runs![0]!.actions_result as Linha[])[0]).toMatchObject({
      status: "skipped",
      detail: { reason: "contato_anonimizado" },
    });
  });

  it("autor do comentário apagado depois de enfileirar: zero chamadas, motivo próprio", async () => {
    await entregar(payloadDoComentario());
    estado.channel_comments![0]!.author_id = "removido";
    await drenar();

    expect(fetchMock).not.toHaveBeenCalled();
    expect((estado.automation_rule_runs![0]!.actions_result as Linha[])[0]).toMatchObject({
      status: "skipped",
      detail: { reason: "comentario_autor_removido" },
    });
  });
});

describe("o callback message.sent da própria API não é atendimento humano", () => {
  function payloadDaMensagem(over: Linha = {}, mensagem: Linha = {}) {
    return {
      id: "evt-msg-1",
      event: "message.sent",
      account: { id: CONTA, platform: "instagram" },
      message: {
        id: "msg-api-1",
        platformMessageId: "msg-api-1",
        conversationId: "conv-1",
        platform: "instagram",
        direction: "outgoing",
        sentVia: "api",
        text: "Oi, mandei no direct.",
        attachments: [],
        sentAt: new Date().toISOString(),
        ...mensagem,
      },
      conversation: { participantId: "autor_1", participantName: "Cliente" },
      timestamp: new Date().toISOString(),
      ...over,
    };
  }

  function linhaDaMensagem() {
    return (estado.messages ?? []).find((m) => m.direction === "outbound");
  }

  it("callback depois do envio: grava sent_via automation e NÃO cala a IA", async () => {
    await entregar(payloadDoComentario());
    await drenar();
    await entregar(payloadDaMensagem());

    expect(linhaDaMensagem()).toMatchObject({ sent_via: "automation" });
    expect(estado.conversations?.[0]?.bot_silenced_until ?? null).toBeNull();
  });

  it("callback antes do envio: também não cala a IA nem vira external_device", async () => {
    await entregar(payloadDaMensagem());
    await entregar(payloadDoComentario());
    await drenar();

    expect(linhaDaMensagem()).toMatchObject({ sent_via: "automation" });
    expect(estado.conversations?.[0]?.bot_silenced_until ?? null).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reentrega do callback: uma linha e nenhuma pausa", async () => {
    await entregar(payloadDoComentario());
    await drenar();
    await entregar(payloadDaMensagem());
    await entregar(payloadDaMensagem());

    expect((estado.messages ?? []).filter((m) => m.direction === "outbound")).toHaveLength(1);
    expect(estado.conversations?.[0]?.bot_silenced_until ?? null).toBeNull();
  });

  it("CONTROLE: resposta de verdade pelo aplicativo (sem sentVia) cala a IA", async () => {
    await entregar(payloadDoComentario());
    await drenar();
    const semSentVia = payloadDaMensagem({}, { id: "msg-humano", platformMessageId: "msg-humano" });
    delete (semSentVia.message as Linha).sentVia;
    await entregar(semSentVia);

    expect(linhaDaMensagem()).toMatchObject({ sent_via: "external_device" });
    expect(estado.conversations?.[0]?.bot_silenced_until ?? null).not.toBeNull();
  });
});

describe("o dublê de banco cobra a chave de conflito e o ignoreDuplicates", () => {
  it("a ingestão manda onConflict e ignoreDuplicates de verdade", async () => {
    await entregar(payloadDoComentario());
    expect(upsertsDoComentario).toEqual([
      { onConflict: "organization_id,provider,external_id", ignoreDuplicates: true },
    ]);
  });
});

describe("callback API do envio normal do atendente", () => {
  const CONTATO_HANDLER = "contato-do-handler";
  const IDENTIDADE_HANDLER = `instagram:${CONTA}:autor_1`;
  const EXTERNO = socialMessageId(CONTA, "msg-api-1");

  const ctxDoHandler: HandlerCtx = {
    organization_id: ORG_A,
    actor: { type: "user", id: "user-1" },
    requestId: "req-1",
  };
  const inputDoHandler = {
    conversation_id: "conv-1",
    type: "text",
    body: "oi",
  } as SendMessageInput;

  function conversaDoHandler(): Linha {
    return {
      id: "conv-1",
      organization_id: ORG_A,
      status: "open",
      contact_id: CONTATO_HANDLER,
      channel_session_id: SESSAO,
      is_group: false,
      group_chat_id: null,
      bot_silenced_until: null,
      assigned_to_user_id: "user-1",
      assignee_kind: "user",
      metadata: {},
      provider_conversation_id: "conv-1",
      last_inbound_at: new Date().toISOString(),
      contacts: {
        phone_number: null,
        wa_identity: null,
        wa_lid: null,
        social_identity: IDENTIDADE_HANDLER,
        is_blocked: false,
        is_personal: false,
        personal_owner_user_id: null,
      },
      channel_sessions: {
        id: SESSAO,
        provider: "zernio_social",
        zernio_account_id: CONTA,
        status: "WORKING",
        metadata: { social_platform: "instagram" },
        archived_at: null,
        display_name: "instagram · loja",
      },
    };
  }

  function callbackDoEnvio(over: Linha = {}, mensagem: Linha = {}) {
    return {
      id: "evt-msg-1",
      event: "message.sent",
      account: { id: CONTA, platform: "instagram" },
      message: {
        id: "msg-api-1",
        platformMessageId: "msg-api-1",
        conversationId: "conv-1",
        platform: "instagram",
        direction: "outgoing",
        sentVia: "api",
        text: "oi",
        attachments: [],
        sentAt: new Date().toISOString(),
        ...mensagem,
      },
      conversation: { participantId: "autor_1", participantName: "Cliente" },
      timestamp: new Date().toISOString(),
      ...over,
    };
  }

  beforeEach(() => {
    zerar();
    estado.conversations = [conversaDoHandler()];
    estado.contacts = [
      {
        id: CONTATO_HANDLER,
        organization_id: ORG_A,
        social_identity: IDENTIDADE_HANDLER,
        name: "Cliente",
        display_name: "Cliente",
        is_anonymized: false,
        is_blocked: false,
        consent: {},
      },
    ];
    socialRequestMock.mockReset();
    socialRequestMock.mockResolvedValue({ data: { messageId: "msg-api-1" } });
  });

  function enviados() {
    return (estado.messages ?? []).filter((m) => m.direction === "outbound");
  }

  it("callback ANTES do resposta do envio: uma linha, autoria humana e o id externo", async () => {
    socialRequestMock.mockImplementationOnce(async () => {
      const r = await entregar(callbackDoEnvio());
      expect(r).toMatchObject({ ok: true });
      return { data: { messageId: "msg-api-1" } };
    });

    await sendMessageHandler(admin, ctxDoHandler, inputDoHandler);

    expect(enviados()).toHaveLength(1);
    expect(enviados()[0]).toMatchObject({
      sent_via: "user",
      sent_by_user_id: "user-1",
      external_id: EXTERNO,
      status: "sent",
    });
    expect(socialRequestMock).toHaveBeenCalledTimes(1);
  });

  it("callback DEPOIS do envio: continua uma linha, com a autoria do atendente", async () => {
    await sendMessageHandler(admin, ctxDoHandler, inputDoHandler);
    await entregar(callbackDoEnvio());

    expect(enviados()).toHaveLength(1);
    expect(enviados()[0]).toMatchObject({ sent_via: "user", external_id: EXTERNO });
  });

  it("callback repetido: uma linha e nenhuma automação sobrando", async () => {
    socialRequestMock.mockImplementationOnce(async () => {
      await entregar(callbackDoEnvio());
      return { data: { messageId: "msg-api-1" } };
    });
    await sendMessageHandler(admin, ctxDoHandler, inputDoHandler);
    await entregar(callbackDoEnvio());

    expect(enviados()).toHaveLength(1);
    expect(enviados()[0]).toMatchObject({ sent_via: "user", external_id: EXTERNO });
  });

  it("não apaga uma automação independente com OUTRO id externo na mesma conversa", async () => {
    const independente = {
      id: "automacao-legitima",
      organization_id: ORG_A,
      conversation_id: "conv-1",
      contact_id: CONTATO_HANDLER,
      channel_session_id: SESSAO,
      external_id: socialMessageId(CONTA, "msg-automacao-outra"),
      direction: "outbound",
      status: "sent",
      sent_via: "automation",
      body: "mensagem automática anterior",
    };
    estado.messages = [independente];

    await sendMessageHandler(admin, ctxDoHandler, inputDoHandler);

    expect((estado.messages ?? []).some((m) => m.id === "automacao-legitima")).toBe(true);
  });

  function ctxDaRespostaAprovada(): HandlerCtx {
    return {
      ...ctxDoHandler,
      actor: { type: "ai_agent", id: "77777777-7777-4777-8777-777777777777" },
      approvedReply: {
        organizationId: ORG_A,
        jobId: "job-1",
        jobClaim: { worker_id: "worker-1", acquired_at: new Date().toISOString() },
      },
    } as HandlerCtx;
  }

  it("resposta aprovada pela IA: callback ANTES também deixa uma linha ai/sent", async () => {
    socialRequestMock.mockImplementationOnce(async () => {
      const r = await entregar(callbackDoEnvio());
      expect(r).toMatchObject({ ok: true });
      return { data: { messageId: "msg-api-1" } };
    });

    await sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler);

    expect(enviados()).toHaveLength(1);
    expect(enviados()[0]).toMatchObject({
      sent_via: "ai",
      external_id: EXTERNO,
      status: "sent",
    });
  });

  it("resposta aprovada: callback failed antes do envio não é sobrescrito por sent", async () => {
    await entregar(callbackDoEnvio());
    await entregar(callbackDoEnvio({ event: "message.failed", id: "evt-failed" }));

    await sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler);

    const uma = enviados();
    expect(uma).toHaveLength(1);
    expect(uma[0]).toMatchObject({ sent_via: "ai", status: "failed", external_id: EXTERNO });
  });

  it("resposta aprovada: callback read antes do envio preserva o horário", async () => {
    await entregar(callbackDoEnvio());
    await entregar(callbackDoEnvio({ event: "message.read", id: "evt-read" }));
    const linhaDoCallback = (estado.messages ?? []).find((m) => m.external_id === EXTERNO)!;
    const lidoEm = new Date().toISOString();
    linhaDoCallback.read_at = lidoEm;

    await sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler);

    const uma = enviados();
    expect(uma).toHaveLength(1);
    expect(uma[0]).toMatchObject({ sent_via: "ai", status: "read", read_at: lidoEm });
  });

  it("timeout antes do commit com callback do mesmo envio repete só o recibo", async () => {
    await entregar(callbackDoEnvio());
    modoDoReceipt = "falha_primeira";

    await sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler);

    expect(socialRequestMock).toHaveBeenCalledTimes(1);
    expect(enviados()).toHaveLength(1);
    expect(enviados()[0]).toMatchObject({
      sent_via: "ai",
      status: "sent",
      external_id: EXTERNO,
    });
    expect(chamadasDoReceipt).toBe(2);
  });

  it("callback entre a consulta e o RPC: reencontra o id e deixa uma linha ai/sent", async () => {
    aoChamarReceipt = async () => {
      const r = await entregar(callbackDoEnvio());
      expect(r).toMatchObject({ ok: true });
    };

    await sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler);

    expect(socialRequestMock).toHaveBeenCalledTimes(1);
    expect(enviados()).toHaveLength(1);
    expect(enviados()[0]).toMatchObject({
      sent_via: "ai",
      status: "sent",
      external_id: EXTERNO,
    });
    expect(chamadasDoReceipt).toBe(1);
  });

  it("callback failed/read no vão entre a consulta e o RPC preserva o estado e o horário", async () => {
    aoChamarReceipt = async () => {
      await entregar(callbackDoEnvio());
      await entregar(callbackDoEnvio({ event: "message.read", id: "evt-read-gap" }));
      const linha = (estado.messages ?? []).find((m) => m.external_id === EXTERNO)!;
      linha.read_at = new Date().toISOString();
    };

    await sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler);

    const uma = enviados();
    expect(uma).toHaveLength(1);
    expect(uma[0]).toMatchObject({
      sent_via: "ai",
      status: "read",
      external_id: EXTERNO,
    });
    expect(uma[0]!.read_at).toBeTruthy();
    expect(chamadasDoReceipt).toBe(1);
  });

  it("status posterior à leitura e anterior ao RPC não se perde", async () => {
    await entregar(callbackDoEnvio());
    aoChamarReceipt = async () => {
      await entregar(callbackDoEnvio({ event: "message.failed", id: "evt-failed-gap" }));
    };

    await sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler);

    const uma = enviados();
    expect(uma).toHaveLength(1);
    expect(uma[0]).toMatchObject({ sent_via: "ai", status: "failed", external_id: EXTERNO });
  });

  it("falha antes do commit não reporta sucesso e preserva o callback rastreável", async () => {
    await entregar(callbackDoEnvio());
    await entregar(callbackDoEnvio({ event: "message.failed", id: "evt-failed-rollback" }));
    modoDoReceipt = "falha_antes";

    await expect(sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler)).rejects.toThrow();

    const comId = (estado.messages ?? []).find((m) => m.external_id === EXTERNO);
    expect(comId).toBeDefined();
    expect(comId!.sent_via).toBe("automation");
    expect(comId!.status).toBe("failed");
    expect(comId!.external_id).toBe(EXTERNO);
  });

  it("resposta aprovada: RPC falha antes do commit ainda deixa o id externo rastreável", async () => {
    await entregar(callbackDoEnvio());
    modoDoReceipt = "falha_antes";
    await expect(sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler)).rejects.toThrow();

    const comId = (estado.messages ?? []).find((m) => m.external_id === EXTERNO);
    expect(comId).toBeDefined();
    // O callback nasceu `automation`; o reparo não pode apresentá-lo como
    // "Celular" só para o RPC conseguir apagá-lo. A fonte real e o external_id
    // precisam sobreviver à falha.
    expect(comId!.sent_via).toBe("automation");
    expect(comId!.external_id).toBe(EXTERNO);
    // O callback posterior continua encontrando a linha pelo id externo.
    await entregar(callbackDoEnvio({ event: "message.read", id: "evt-read-2" }));
    expect((estado.messages ?? []).find((m) => m.external_id === EXTERNO)!.status).toBe("read");
  });

  it("resposta aprovada: resposta do RPC perdida após commit NÃO repete a escrita nem sobrescreve failed", async () => {
    modoDoReceipt = "perde_resposta";
    await expect(sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler)).rejects.toThrow(
      /receipt_response_lost|approved_reply_receipt_persistence_uncertain/,
    );

    const uma = enviados();
    expect(uma).toHaveLength(1);
    expect(uma[0]).toMatchObject({ sent_via: "ai", status: "failed", external_id: EXTERNO });
    expect(chamadasDoReceipt).toBe(1);
  });

  it("resposta aprovada pela IA: callback DEPOIS deixa uma linha ai/sent", async () => {
    await sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler);
    await entregar(callbackDoEnvio());

    expect(enviados()).toHaveLength(1);
    expect(enviados()[0]).toMatchObject({ sent_via: "ai", external_id: EXTERNO, status: "sent" });
  });

  it("resposta aprovada pela IA: callback repetido não cria automação", async () => {
    socialRequestMock.mockImplementationOnce(async () => {
      await entregar(callbackDoEnvio());
      return { data: { messageId: "msg-api-1" } };
    });
    await sendMessageHandler(admin, ctxDaRespostaAprovada(), inputDoHandler);
    await entregar(callbackDoEnvio());

    expect(enviados()).toHaveLength(1);
    expect(enviados()[0]).toMatchObject({ sent_via: "ai", external_id: EXTERNO });
  });
});
