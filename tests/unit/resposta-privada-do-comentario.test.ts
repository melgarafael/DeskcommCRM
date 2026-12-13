import { createHmac } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
const { credsMock } = vi.hoisted(() => ({ credsMock: vi.fn() }));

vi.mock("@/lib/channels/zernio/credentials", async (orig) => ({
  ...(await orig<typeof import("@/lib/channels/zernio/credentials")>()),
  zernioCredsForAccountId: credsMock,
}));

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
  estado.organizations = [{ id: ORG_A, locale: "pt-BR", timezone: "America/Sao_Paulo" }];
  estado.contacts = [];
  estado.contact_identities = [];
  estado.channel_comments = [];
  estado.automation_rules = [regraDaResposta()];
  estado.automation_rule_runs = [];
  eventos.length = 0;
}

/** Chave do índice único de `channel_comments` (migration 9678). */
const chaveDoComentario = (l: Linha) => `${l.organization_id}|${l.provider}|${l.external_id}`;

function tabelaDe(nome: string) {
  estado[nome] ??= [];
  return estado[nome];
}

function construtor(nome: string, op: "select" | "insert" | "update" | "upsert", corpo?: Linha) {
  const filtros: Array<[string, unknown]> = [];
  let ordenarPor: string | null = null;
  let resolvido: { data: Linha[]; error: null } | null = null;

  const casam = (l: Linha) => filtros.every(([coluna, valor]) => (l[coluna] ?? null) === valor);

  const resolver = (): { data: Linha[]; error: null } => {
    if (resolvido) return resolvido;
    const linhas = tabelaDe(nome);
    if (op === "insert" || op === "upsert") {
      const entrada = corpo ?? {};
      if (op === "upsert") {
        const chave = chaveDoComentario(entrada);
        if (linhas.some((l) => chaveDoComentario(l) === chave)) {
          resolvido = { data: [], error: null };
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
      for (const l of afetadas) Object.assign(l, corpo ?? {});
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
    not: () => q,
    order: (coluna: string) => {
      ordenarPor = coluna;
      return q;
    },
    limit: () => q,
    maybeSingle: async () => {
      const { data } = resolver();
      return { data: data[0] ?? null, error: null };
    },
    single: async () => {
      const { data } = resolver();
      return { data: data[0] ?? null, error: null };
    },
    then: (ok: (v: unknown) => unknown) => Promise.resolve(resolver()).then(ok),
  };
  return q;
}

const admin = {
  rpc: async (nome: string, args: Linha) => {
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
    upsert: (corpo: Linha) => construtor(nome, "upsert", corpo),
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
      new Response(JSON.stringify({ status: "sent", message_id: "msg-1" }), { status: 200 }),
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
    expect(estado.automation_rule_runs![0]).toMatchObject({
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