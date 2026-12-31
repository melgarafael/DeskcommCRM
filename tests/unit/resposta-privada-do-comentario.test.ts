import { createHmac } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { metadataInicialDoCanal } from "@/lib/ai/elegibilidade/pre-go-live";
import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SendMessageInput } from "@/lib/schemas";
import { socialMessageId } from "@/lib/channels/social/catalog";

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
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => admin }));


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
const upsertsDoComentario: Array<{ onConflict?: string; ignoreDuplicates?: boolean }> = [];

let falhaFinal: string | null = null;

function zerar() {
  falhaFinal = null;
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
  let direcao = 1;
  let limite: number | undefined;
  let resolvido: { data: Linha[]; error: { code?: string; message?: string } | null } | null = null;

  const casam = (l: Linha) =>
    filtros.every(([coluna, valor]) => (l[coluna] ?? null) === valor) &&
    emListas.every(([coluna, valores]) => valores.includes(l[coluna] ?? null)) &&
    diferentes.every(([coluna, valor]) => (l[coluna] ?? null) !== valor);

  const resolver = (): { data: Linha[]; error: { code?: string; message?: string } | null } => {
    if (resolvido) return resolvido;
    if (op === "select" && nome === falhaFinal) {
      return { data: [], error: { message: "leitura indisponível" } };
    }
    const linhas = tabelaDe(nome);
    if (op === "insert" && nome === "automation_rule_runs" &&
        !tabelaDe("automation_rules").some((r) => r.id === corpo?.rule_id)) {
      return { data: [], error: { code: "23503", message: "rule_id" } };
    }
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
      const linha = {
        id: `${nome}-${linhas.length + 1}`,
        created_at: new Date().toISOString(),
        ...entrada,
      };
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
          direcao * String(a[ordenarPor!] ?? "").localeCompare(String(b[ordenarPor!] ?? "")),
        )
      : achadas;
    resolvido = { data: ordenadas.slice(0, limite), error: null };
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
    order: (coluna: string, opcoes?: { ascending?: boolean }) => {
      ordenarPor = coluna;
      direcao = opcoes?.ascending === false ? -1 : 1;
      return q;
    },
    limit: (n: number) => {
      limite = n;
      return q;
    },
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
async function drenar(pendentes = eventos) {
  for (const evento of pendentes) {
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
  vi.useRealTimers();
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

describe("mudanças enquanto a credencial está sendo preparada", () => {
  function mudarAntesDaCredencial(mudar: () => void) {
    const obter = credsMock.getMockImplementation()!;
    credsMock.mockImplementationOnce(async () => {
      const credencial = await obter();
      mudar();
      return credencial;
    });
  }

  function texto(template: string) {
    estado.automation_rules![0]!.actions = [
      { type: "reply_private_comment", config: { template } },
    ];
  }

  beforeEach(async () => {
    await entregar(payloadDoComentario());
    texto("{{email}}");
    estado.contacts![0]!.email = "old@example.test";
  });

  it.each([
    ["regra_parada", "automation_rules", { is_active: false }],
    ["regra_nao_encontrada", "automation_rules", null],
    ["contact_blocked", "contacts", { is_blocked: true }],
    ["consent_declined", "contacts", { consent: { marketing: { granted: false } } }],
    ["texto_da_resposta_vazio", "contacts", { email: null }],
    ["canal_desativado", "channel_sessions", { metadata: { disabled: true } }],
    ["fora_da_lista_de_teste", "channel_sessions", { metadata: metadataInicialDoCanal() }],
    ["org_parada", "organizations", { status: "suspended" }],
    ["contato_pessoal", "contacts", { is_personal: true }],
    ["contato_anonimizado", "contacts", { is_anonymized: true }],
    ["canal_indisponivel", "channel_sessions", { zernio_account_id: "outra-conta" }],
    ["comentario_autor_removido", "channel_comments", { author_id: "removido" }],
    [
      "regra_sem_acao",
      "automation_rules",
      { actions: [{ type: "add_tag", config: { tags: ["x"] } }, ...regraDaResposta().actions] },
    ],
  ] as const)("%s impede o pedido", async (reason, tabela, alteracao) => {
    mudarAntesDaCredencial(() => {
      if (alteracao === null) estado[tabela] = [];
      else Object.assign(estado[tabela]![0]!, alteracao);
    });
    await drenar();
    expect(credsMock).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    if (reason === "regra_nao_encontrada") {
      expect(estado.automation_rule_runs).toHaveLength(0);
    } else {
      expect(estado.automation_rule_runs![0]!.actions_result).toMatchObject([
        { detail: { reason } },
      ]);
    }
  });

  describe("conferência final dos dados das condições", () => {
    const ativo = { field: "contato.followup_vivo", op: "eq", value: "sim" };
    const agendado = { field: "contato.horario_marcado", op: "eq", value: "sim" };
    const palavra = { field: "event.text", op: "contains", value: "QUERO" };

    beforeEach(() => {
      estado.followup_enrollments = [
        { organization_id: ORG_A, contact_id: "contacts-1", status: "active" },
      ];
    });

    it.each([
      [
        "qualquer, follow-up",
        { any: [palavra, ativo] },
        "followup_enrollments",
        "followup_indisponivel",
      ],
      [
        "qualquer, agenda",
        { any: [palavra, agendado] },
        "calendar_appointments",
        "agenda_do_contato_indisponivel",
      ],
      ["só follow-up", [ativo], "followup_enrollments", "followup_indisponivel"],
      ["todas", { all: [palavra, ativo] }, "followup_enrollments", "followup_indisponivel"],
    ] as const)(
      "%s: leitura indisponível impede o pedido e registra falha",
      async (_, condicoes, tabela, reason) => {
        estado.automation_rules![0]!.conditions = condicoes;
        mudarAntesDaCredencial(() => {
          falhaFinal = tabela;
        });
        await drenar();
        expect(credsMock).toHaveBeenCalledOnce();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(estado.automation_rule_runs![0]).toMatchObject({
          status: "failed",
          actions_result: [{ status: "failed", error: reason, detail: { reason } }],
        });
      },
    );

    it("falha na agenda não barra uma regra que só consulta o follow-up", async () => {
      estado.automation_rules![0]!.conditions = [ativo];
      mudarAntesDaCredencial(() => {
        falhaFinal = "calendar_appointments";
      });
      await drenar();
      expect(fetchMock).toHaveBeenCalledOnce();
    });
  });

  describe("conferência final do limite por contato", () => {
    function configurar(limite: Linha) {
      const regra = estado.automation_rules![0]!;
      regra.trigger_config = { ...(regra.trigger_config as Linha), ...limite };
    }

    it.each([
      ["uma_vez_por_contato", { uma_vez_por_contato: true }],
      ["intervalo_por_contato", { repetir_apos_horas: 5 }],
    ] as const)(
      "ativar %s no preparo barra o segundo comentário da mesma pessoa",
      async (reason, limite) => {
        await drenar();
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(estado.automation_rule_runs![0]).toMatchObject({
          contact_id: "contacts-1",
          status: "success",
        });
        await entregar(payloadDoComentario({ id: "evt-comentario-2" }, { id: "comentario-2" }));
        expect(eventos).toHaveLength(2);
        mudarAntesDaCredencial(() => configurar(limite));
        await drenar(eventos.slice(1));
        expect(credsMock).toHaveBeenCalledTimes(2);
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(estado.automation_rule_runs![1]).toMatchObject({
          contact_id: "contacts-1",
          actions_result: [{ status: "skipped", detail: { reason } }],
        });
      },
    );

    it("a reserva do próprio evento permite a primeira resposta", async () => {
      configurar({ uma_vez_por_contato: true });
      await drenar();
      expect(estado.automation_rule_contact_claims).toMatchObject([{ event_id: eventos[0]!.id }]);
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    const historico = { organization_id: ORG_A, rule_id: REGRA, contact_id: "contacts-1" };

    it("a reserva de outro evento impede a resposta mesmo antes do recibo", async () => {
      mudarAntesDaCredencial(() => {
        configurar({ uma_vez_por_contato: true });
        estado.automation_rule_contact_claims = [{ ...historico, event_id: "outro" }];
      });
      await drenar();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(estado.automation_rule_runs![0]!.actions_result).toMatchObject([
        { detail: { reason: "uma_vez_por_contato" } },
      ]);
    });

    it("o intervalo prevalece e ignora falhas, execuções antigas e outros contatos", async () => {
      const agora = new Date().toISOString();
      estado.automation_rule_runs = [
        { ...historico, status: "failed", created_at: agora },
        {
          ...historico,
          status: "partial",
          created_at: new Date(Date.now() - 6 * 3600000).toISOString(),
        },
        { ...historico, contact_id: "outro", status: "success", created_at: agora },
      ];
      mudarAntesDaCredencial(() =>
        configurar({ uma_vez_por_contato: true, repetir_apos_horas: 5 }),
      );
      await drenar();
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("o intervalo conta o sucesso parcial mais recente", async () => {
      estado.automation_rule_runs = [
        {
          ...historico,
          status: "success",
          created_at: new Date(Date.now() - 6 * 3600000).toISOString(),
        },
        { ...historico, status: "partial", created_at: new Date().toISOString() },
      ];
      mudarAntesDaCredencial(() => configurar({ repetir_apos_horas: 5 }));
      await drenar();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(estado.automation_rule_runs![2]!.actions_result).toMatchObject([
        { detail: { reason: "intervalo_por_contato" } },
      ]);
    });

    it.each([
      ["automation_rule_runs", { uma_vez_por_contato: true }],
      ["automation_rule_runs", { repetir_apos_horas: 5 }],
      ["automation_rule_contact_claims", { uma_vez_por_contato: true }],
    ] as const)("falha em %s com %j não libera o envio", async (tabela, limite) => {
      mudarAntesDaCredencial(() => {
        configurar(limite);
        falhaFinal = tabela;
      });
      await drenar();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(estado.automation_rule_runs![0]!.actions_result).toMatchObject([
        { status: "failed", detail: { reason: "historico_da_regra_indisponivel" } },
      ]);
    });
  });

  it("a troca de público e texto durante o preparo não alcança o comentário anterior", async () => {
    mudarAntesDaCredencial(() => {
      estado.automation_rules![0]!.trigger_config = { posts: ["other-post"], palavras: ["OUTRA"] };
      texto("CUPOM-OUTRA");
    });
    await drenar();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(estado.automation_rule_runs![0]!.actions_result).toMatchObject([
      { detail: { reason: "regra_nao_aplicavel" } },
    ]);
  });

  it("reavalia o follow-up que terminou enquanto a credencial era preparada", async () => {
    estado.automation_rules![0]!.conditions = [
      { field: "contato.followup_vivo", op: "eq", value: "sim" },
    ];
    estado.followup_enrollments = [
      { organization_id: ORG_A, contact_id: "contacts-1", status: "active" },
    ];
    mudarAntesDaCredencial(() => {
      estado.followup_enrollments = [];
    });
    await drenar();
    expect(credsMock).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(estado.automation_rule_runs![0]!.actions_result).toMatchObject([
      { detail: { reason: "regra_nao_aplicavel" } },
    ]);
  });

  it("só mudou o texto da regra: envia o novo", async () => {
    mudarAntesDaCredencial(() => texto("NEW"));
    await drenar();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).message).toBe("NEW");
  });

  it("uma saudação adicionada no preparo usa o horário do envio no fuso da empresa", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-13T11:59:59Z"));
    estado.channel_comments![0]!.comment_created_at = "2026-12-13T10:00:00Z";
    estado.organizations![0]!.timezone = "UTC";
    mudarAntesDaCredencial(() => {
      texto("{{saudacao}}, {{nome}}");
      vi.setSystemTime(new Date("2026-12-13T12:00:01Z"));
    });
    await drenar();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).message).toBe("Boa tarde, Cliente");
  });

  it("a janela termina durante o preparo", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const inicio = Date.now();
    estado.channel_comments![0]!.comment_created_at = new Date(
      inicio - 7 * 86400000 + 50,
    ).toISOString();
    mudarAntesDaCredencial(() => vi.setSystemTime(inicio + 100));
    await drenar();
    expect(credsMock).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(estado.automation_rule_runs![0]!.actions_result).toMatchObject([
      { detail: { reason: "janela_de_7_dias_expirada" } },
    ]);
  });

  it("um 429 não impede o pedido da segunda ação na mesma regra", async () => {
    const acao = regraDaResposta().actions[0]!;
    estado.automation_rules![0]!.actions = [acao, acao];
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          details: { privateReplyOutcome: "not_sent" },
        }),
        { status: 429, headers: { "retry-after": "120" } },
      ),
    );
    await drenar();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(estado.automation_rule_runs![0]!.actions_result).toMatchObject([
      { status: "skipped", detail: { reason: "limite_do_provedor", retry_after_seconds: 120 } },
      { status: "success" },
    ]);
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

  it("authorId compatível e account.selfId: próprio perfil não vira linha, evento nem chamada", async () => {
    const r = await entregar(
      payloadDoComentario(
        {
          account: { id: CONTA, platform: "instagram", username: "loja", selfId: "autor_1" },
        },
        { author: undefined, authorId: "autor_1" },
      ),
    );
    expect(r).toMatchObject({ ok: true });
    expect(estado.channel_comments).toHaveLength(0);
    expect(eventos).toHaveLength(0);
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

  it("callback depois do envio: grava a origem como dispositivo externo e NÃO cala a IA", async () => {
    await entregar(payloadDoComentario());
    await drenar();
    await entregar(payloadDaMensagem());

    expect(linhaDaMensagem()).toMatchObject({ sent_via: "external_device" });
    expect((estado.messages ?? []).filter((m) => m.direction === "outbound")).toHaveLength(1);
    expect(estado.conversations?.[0]?.bot_silenced_until ?? null).toBeNull();
  });

  it("callback antes do envio: também não cala a IA", async () => {
    await entregar(payloadDaMensagem());
    await entregar(payloadDoComentario());
    await drenar();

    expect(linhaDaMensagem()).toMatchObject({ sent_via: "external_device" });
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

  it("callback ANTES da resposta do envio: uma linha, autoria humana e o id externo", async () => {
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
});
