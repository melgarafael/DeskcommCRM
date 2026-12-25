import { createHmac, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Uma mensagem persiste, o emit_event falha, e o cron recupera o mesmo turno.
 * Rota, HMAC, arquivo, ingestão, dedup e pós-entrada são os módulos reais.
 * O dublê guarda LINHAS e avalia filtros; não decide se deve retomar. Apenas
 * as portas de banco, auditoria e execução de outros workers ficam de fora.
 * Não mede SQL/RLS, uma queda real de processo nem envio/LLM/UX.
 */
const porta = vi.hoisted(() => ({ admin: undefined as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => porta.admin }));
vi.mock("@/lib/audit", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  audit: vi.fn(),
}));
vi.mock("@/lib/dev/kick-local-pipeline", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  acelerarPipelineDeEventos: vi.fn(),
  acelerarFollowupDoInbound: vi.fn(),
  drenarEventosDoInbound: vi.fn(),
}));

import { POST } from "@/app/api/v1/webhooks/waha/route";
import { POST as POST_POR_TOKEN } from "@/app/api/v1/webhooks/waha/[token]/route";
import { env } from "@/lib/env";
import {
  reprocessarArquivoDeWebhooks,
  ESPERA_MS,
} from "@/lib/channels/reprocessar-arquivo-de-webhook";
import { limparControleDeIngestao } from "@/lib/waha/controle-de-ingestao";
import { limparMemoriaDeSessoes } from "@/lib/waha/sessao-do-webhook";
import { logger } from "@/lib/logger";

type Linha = Record<string, unknown>;
type Resultado = {
  data: Linha | Linha[] | null;
  error: { code: string; message: string } | null;
  count?: number;
};
const ORG = "10000000-0000-4000-8000-000000000001";
const SESSAO = "20000000-0000-4000-8000-000000000001";
const CONTATO = "30000000-0000-4000-8000-000000000001";
const CONVERSA = "40000000-0000-4000-8000-000000000001";
const SEGREDO = "segredo-ficticio-apenas-para-assinar-o-teste";
const TOKEN = "token-ficticio-da-sessao-do-teste";
const ENV_ANTERIOR = {
  segredo: env.WAHA_HMAC_SECRET,
  exigir: env.WAHA_WEBHOOK_REQUIRE_SIGNATURE,
};
const INICIO = Date.parse("2026-12-06T12:00:00Z");
const EVENTO = {
  event: "message.any",
  session: "sessao-do-teste",
  payload: {
    id: "false_5511900000001@c.us_RECUPERAR",
    from: "5511900000001@c.us",
    fromMe: false,
    body: "Quero conhecer o produto",
    timestamp: INICIO / 1000,
  },
};

function bancoEmMemoria() {
  const tabelas: Record<string, Linha[]> = {
    organizations: [{ id: ORG, settings: {} }],
    channel_sessions: [
      {
        id: SESSAO,
        organization_id: ORG,
        waha_session_name: EVENTO.session,
        webhook_path_token: TOKEN,
        webhook_secret_encrypted: "cifrado-ficticio",
        archived_at: null,
        status: "WORKING",
        metadata: {},
      },
    ],
    contacts: [
      {
        id: CONTATO,
        organization_id: ORG,
        name: "Contato de teste",
        is_personal: false,
        is_blocked: false,
        force_human: false,
        tags: [],
        source_metadata: {},
      },
    ],
    conversations: [
      {
        id: CONVERSA,
        organization_id: ORG,
        contact_id: CONTATO,
        channel_session_id: SESSAO,
        channel: "whatsapp",
        status: "open",
        metadata: {},
        last_inbound_at: null,
      },
    ],
    crm_leads: [
      {
        id: "lead-do-teste",
        organization_id: ORG,
        contact_id: CONTATO,
        status: "open",
        is_archived: false,
      },
    ],
    platform_settings: [{ id: 1, exigir_assinatura_no_webhook: true }],
    messages: [],
    webhook_events_log: [],
    event_log: [],
  };
  const linhas = (tabela: string) => (tabelas[tabela] ??= []);
  let segredoDaSessao: string | null = SEGREDO;
  let falhasDeDespacho = 1;
  let tentativasDeDespacho = 0;
  const rpcsNaoModeladas: string[] = [];

  function consulta(
    tabela: string,
    operacao: "select" | "insert" | "update" = "select",
    valores?: Linha,
  ) {
    const filtros: Array<(linha: Linha) => boolean> = [];
    const ordens: Array<{ coluna: string; crescente: boolean }> = [];
    let teto = Infinity;
    let unico = false;
    let resultado: Resultado | undefined;
    const valor = (linha: Linha, coluna: string) =>
      coluna
        .split(/->>?/)
        .reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Linha)[k] : null), linha);
    const executar = (): Resultado => {
      if (resultado) return resultado;
      let encontradas = linhas(tabela).filter((linha) => filtros.every((f) => f(linha)));
      if (operacao === "insert") {
        if (
          tabela === "messages" &&
          linhas(tabela).some((linha) =>
            ["organization_id", "channel_session_id", "external_id"].every(
              (c) => linha[c] === valores?.[c],
            ),
          )
        ) {
          return (resultado = {
            data: null,
            error: { code: "23505", message: "duplicate message" },
          });
        }
        const nova = {
          id: randomUUID(),
          created_at: new Date().toISOString(),
          received_at: new Date().toISOString(),
          ...structuredClone(valores),
        };
        linhas(tabela).push(nova);
        encontradas = [nova];
      } else if (operacao === "update") {
        for (const linha of encontradas) Object.assign(linha, structuredClone(valores));
      }
      encontradas.sort((a, b) => {
        for (const { coluna, crescente } of ordens) {
          const av = String(valor(a, coluna) ?? "");
          const bv = String(valor(b, coluna) ?? "");
          if (av !== bv) return (av < bv ? -1 : 1) * (crescente ? 1 : -1);
        }
        return 0;
      });
      const total = encontradas.length;
      encontradas = encontradas.slice(0, teto);
      return (resultado = {
        data: structuredClone(unico ? (encontradas[0] ?? null) : encontradas),
        error: null,
        count: total,
      });
    };
    const q = {
      select: () => q,
      eq(coluna: string, esperado: unknown) {
        filtros.push((linha) => valor(linha, coluna) === esperado);
        return q;
      },
      neq(coluna: string, esperado: unknown) {
        filtros.push((linha) => valor(linha, coluna) !== esperado);
        return q;
      },
      is(coluna: string, esperado: unknown) {
        filtros.push((linha) => (valor(linha, coluna) ?? null) === esperado);
        return q;
      },
      in(coluna: string, esperados: unknown[]) {
        filtros.push((linha) => esperados.includes(valor(linha, coluna)));
        return q;
      },
      lt(coluna: string, esperado: string) {
        filtros.push((linha) => String(valor(linha, coluna)) < esperado);
        return q;
      },
      gte(coluna: string, esperado: string) {
        filtros.push((linha) => String(valor(linha, coluna)) >= esperado);
        return q;
      },
      like(coluna: string, esperado: string) {
        filtros.push((linha) =>
          String(valor(linha, coluna)).startsWith(esperado.replace(/%$/, "")),
        );
        return q;
      },
      order(coluna: string, opcoes: { ascending?: boolean } = {}) {
        ordens.push({ coluna, crescente: opcoes.ascending !== false });
        return q;
      },
      limit(n: number) {
        teto = n;
        return q;
      },
      abortSignal: () => q,
      maybeSingle() {
        unico = true;
        return Promise.resolve(executar());
      },
      single() {
        unico = true;
        return Promise.resolve(executar());
      },
      then(resolve: (r: Resultado) => unknown, reject?: (e: unknown) => unknown) {
        return Promise.resolve().then(executar).then(resolve, reject);
      },
    };
    return q;
  }
  const admin = {
    from: (tabela: string) => ({
      select: () => consulta(tabela),
      insert: (v: Linha) => consulta(tabela, "insert", v),
      update: (v: Linha) => consulta(tabela, "update", v),
    }),
    async rpc(nome: string, args: Linha) {
      if (nome === "fn_decrypt_oauth") return { data: segredoDaSessao, error: null };
      if (nome === "fn_upsert_wa_contact") return { data: CONTATO, error: null };
      if (nome === "fn_upsert_wa_conversation") return { data: CONVERSA, error: null };
      if (nome === "fn_mark_conversation_message") {
        const conversa = linhas("conversations").find((c) => c.id === args.p_conv);
        if (conversa && args.p_direction === "inbound") conversa.last_inbound_at = args.p_at;
        return { data: null, error: null };
      }
      if (nome === "emit_event") {
        if (args.p_event_type === "ai_agent.dispatch_requested") {
          tentativasDeDespacho += 1;
          if (falhasDeDespacho-- > 0)
            return {
              data: null,
              error: { code: "57014", message: "timeout injetado depois do INSERT da mensagem" },
            };
        }
        const evento = {
          id: randomUUID(),
          organization_id: args.p_organization_id,
          event_type: args.p_event_type,
          entity_kind: args.p_entity_kind,
          entity_id: args.p_entity_id,
          payload: args.p_payload,
        };
        linhas("event_log").push(evento);
        return { data: evento.id, error: null };
      }
      rpcsNaoModeladas.push(nome);
      return { data: null, error: null };
    },
  };
  return {
    admin, linhas, rpcsNaoModeladas,
    tentativas: () => tentativasDeDespacho,
    semSegredo: () => { segredoDaSessao = null; },
  };
}

let banco: ReturnType<typeof bancoEmMemoria>;
const despachos = () =>
  banco.linhas("event_log").filter((e) => e.event_type === "ai_agent.dispatch_requested");
const entregar = () => {
  const corpo = JSON.stringify(EVENTO);
  return POST(
    new Request("http://localhost/api/v1/webhooks/waha", {
      method: "POST",
      body: corpo,
      headers: { "x-webhook-hmac": createHmac("sha512", SEGREDO).update(corpo).digest("hex") },
    }) as never,
  );
};
const replay = () =>
  reprocessarArquivoDeWebhooks(banco.admin as never, new Date(), "replay-do-teste");
async function interromperDepoisDaMensagem() {
  const resposta = await entregar();
  expect(resposta.status).toBe(503);
  expect(banco.linhas("messages")).toHaveLength(1);
  expect(despachos()).toHaveLength(0);
  expect(banco.tentativas()).toBe(1);
  expect(banco.linhas("webhook_events_log")[0]).toMatchObject({
    status: "error",
    valid_signature: true,
    error_message: expect.stringMatching(/^transitoria:/),
  });
  vi.setSystemTime(INICIO + ESPERA_MS + 1_000);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(INICIO);
  vi.stubEnv("WAHA_INGESTAO_REPLICA_UNICA", "true");
  vi.stubEnv("WAHA_REPLAY_NOT_BEFORE", new Date(INICIO).toISOString());
  env.WAHA_HMAC_SECRET = "";
  env.WAHA_WEBHOOK_REQUIRE_SIGNATURE = "true";
  limparControleDeIngestao();
  limparMemoriaDeSessoes();
  banco = bancoEmMemoria();
  porta.admin = banco.admin;
  vi.spyOn(logger, "info").mockImplementation(() => undefined);
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  vi.spyOn(logger, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  try {
    expect(banco.rpcsNaoModeladas).toEqual([]);
  } finally {
    env.WAHA_HMAC_SECRET = ENV_ANTERIOR.segredo;
    env.WAHA_WEBHOOK_REQUIRE_SIGNATURE = ENV_ANTERIOR.exigir;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  }
});

describe("recuperação pela rota e pelo replay reais", () => {
  it("depois de gravar a mensagem e perder o despacho, recupera UMA vez e aceita nova reentrega sem duplicar", async () => {
    await interromperDepoisDaMensagem();
    expect(await replay()).toMatchObject({ processadas: 1, ainda_falhando: 0 });
    expect(banco.linhas("messages")).toHaveLength(1);
    expect(despachos()).toEqual([
      expect.objectContaining({ organization_id: ORG, entity_id: banco.linhas("messages")[0]!.id }),
    ]);
    expect(banco.linhas("webhook_events_log")[0]?.status).toBe("processed");
    expect((await entregar()).status).toBe(200);
    vi.setSystemTime(INICIO + 2 * ESPERA_MS + 2_000);
    await replay();
    expect(despachos()).toHaveLength(1);
    expect(banco.tentativas()).toBe(2);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      "api: resposta de erro sem log da rota",
      expect.objectContaining({ code: "upstream_unavailable", status: 503 }),
    );
  });

  it("sem o marco durável, a reentrega não inventa autorização para retomar", async () => {
    await interromperDepoisDaMensagem();
    banco.linhas("messages")[0]!.metadata = {};
    await replay();
    expect(despachos()).toHaveLength(0);
    expect(banco.tentativas()).toBe(1);
  });

  it("despacho já persistido impede repetir o efeito mesmo com o arquivo ainda em erro", async () => {
    await interromperDepoisDaMensagem();
    // Modela a resposta HTTP perdida DEPOIS do commit do emit_event: o arquivo
    // continua em erro, mas o registro durável do despacho já existe.
    const mensagem = banco.linhas("messages")[0]!;
    banco.linhas("event_log").push({
      id: randomUUID(),
      organization_id: ORG,
      event_type: "ai_agent.dispatch_requested",
      entity_kind: "message",
      entity_id: mensagem.id,
    });
    await replay();
    expect(despachos()).toHaveLength(1);
    expect(banco.tentativas()).toBe(1);
    expect(banco.linhas("webhook_events_log")[0]?.status).toBe("processed");
  });

  it.each(["organization_id", "channel_session_id"])(
    "um marco de arquivo em outro %s não autoriza retomar a mensagem",
    async (campo) => {
      await interromperDepoisDaMensagem();
      // A reentrega é legítima; o marcador da mensagem aponta para arquivo que
      // agora pertence a outro escopo. O SELECT real tem de descartá-lo.
      banco.linhas("webhook_events_log")[0]![campo] = randomUUID();
      expect((await entregar()).status).toBe(200);
      expect(despachos()).toHaveLength(0);
      expect(banco.tentativas()).toBe(1);
      expect(banco.linhas("messages")).toHaveLength(1);
    },
  );

  it("uma resposta humana posterior impede o replay de reabrir o turno antigo", async () => {
    await interromperDepoisDaMensagem();
    banco.linhas("messages").push({
      id: randomUUID(),
      organization_id: ORG,
      conversation_id: CONVERSA,
      contact_id: CONTATO,
      channel_session_id: SESSAO,
      direction: "outbound",
      type: "text",
      body: "A equipe já respondeu",
      sent_at: new Date(INICIO + 30_000).toISOString(),
      created_at: new Date(INICIO + 30_000).toISOString(),
    });
    await replay();
    expect(despachos()).toHaveLength(0);
    expect(banco.tentativas()).toBe(1);
    expect(banco.linhas("messages")).toHaveLength(2);
  });
});


// Evidência focada de segurança: HMAC e rotas reais, efeitos observados no banco
// em memória. Uma recusa não pode ganhar arquivo recuperável e voltar pelo cron.
const ROTAS_SEGURANCA = [
  { nome: "global", chamar: (pedido: Request) => POST(pedido as never) },
  {
    nome: "por token",
    chamar: (pedido: Request) => POST_POR_TOKEN(pedido as never, {
      params: Promise.resolve({ token: TOKEN }),
    }),
  },
];

describe.each(ROTAS_SEGURANCA)("segurança da recuperação pela rota $nome", ({ chamar }) => {
  it.each(["sem assinatura", "assinatura incorreta", "corpo adulterado", "sem segredo"])(
    "%s não arquiva, não ingere e não autoriza replay",
    async (cenario) => {
      const original = JSON.stringify(EVENTO);
      let corpo = original;
      let assinatura: string | null = createHmac("sha512", SEGREDO).update(original).digest("hex");
      if (cenario === "sem assinatura") assinatura = null;
      if (cenario === "assinatura incorreta") assinatura = "0".repeat(128);
      if (cenario === "corpo adulterado") corpo = JSON.stringify({
        ...EVENTO, payload: { ...EVENTO.payload, body: "conteúdo trocado após assinar" },
      });
      if (cenario === "sem segredo") banco.semSegredo();
      const resposta = await chamar(new Request("http://localhost/webhook-do-teste", {
        method: "POST", body: corpo,
        headers: assinatura ? { "x-webhook-hmac": assinatura } : {},
      }));
      expect(resposta.status).toBe(401);
      expect(banco.linhas("webhook_events_log")).toHaveLength(0);
      expect(banco.linhas("messages")).toHaveLength(0);
      expect(despachos()).toHaveLength(0);
      vi.setSystemTime(INICIO + ESPERA_MS + 1_000);
      expect(await replay()).toEqual({ lidas: 0, processadas: 0, ainda_falhando: 0, desistidas: 0 });
      expect(banco.tentativas()).toBe(0);
    },
  );
});

it("a rota por token usa o escopo da sessão, mesmo com outra organização declarada no corpo", async () => {
  const corpo = JSON.stringify({ ...EVENTO, organization_id: randomUUID() });
  const resposta = await POST_POR_TOKEN(new Request("http://localhost/webhook-do-teste", {
    method: "POST", body: corpo,
    headers: { "x-webhook-hmac": createHmac("sha512", SEGREDO).update(corpo).digest("hex") },
  }) as never, { params: Promise.resolve({ token: TOKEN }) });
  // Controle positivo: o corpo válido chegou à falha injetada depois do INSERT.
  expect(resposta.status).toBe(503);
  expect(banco.linhas("webhook_events_log")[0]).toMatchObject({
    organization_id: ORG, channel_session_id: SESSAO, valid_signature: true,
  });
  expect(banco.linhas("messages")[0]).toMatchObject({
    organization_id: ORG, channel_session_id: SESSAO,
  });
  vi.setSystemTime(INICIO + ESPERA_MS + 1_000);
  await replay();
  expect(despachos()).toEqual([expect.objectContaining({ organization_id: ORG })]);
});
