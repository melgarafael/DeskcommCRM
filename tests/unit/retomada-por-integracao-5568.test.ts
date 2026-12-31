/**
 * A RETOMADA POR INTEGRAÇÃO GRAVA O MESMO PISO QUE A TELA (#5568).
 *
 * O gate `interlocutor_automatico` (#4714) lê `conversations.metadata.ia_retomada`
 * para começar a amostra DEPOIS da última devolução ao automático. A tela já
 * gravava a marca em `lib/escalacao/retomada.ts`; o `reactivate-bot` com token e
 * o `crm_resume_ai` do MCP paravam no ramo token de `retomarIaHandler`, que só
 * limpava `bot_silenced_until`. Resultado: a conversa voltava a ser calada no
 * turno seguinte com as mesmas mensagens do robô.
 *
 * Este arquivo cobre os TRÊS ingressos (HTTP com sessão, HTTP com Bearer, MCP) e
 * o efeito no próximo turno. No vermelho inicial, a tela passa e os dois caminhos
 * de integração falham — é a assimetria que a issue descreve.
 *
 * ─── SABOTAGEM ─────────────────────────────────────────────────────────────
 * - Tirar o `metadata` da update do ramo token: os casos "token" e "MCP" acusam.
 * - Fazer a marca sempre que `bloqueio === null`, mesmo sem silêncio anterior:
 *   o caso de repetição acusa (o `em` avança e some a amostra nova).
 * - Voltar a olhar só `force_human`: o caso `ai_opt_out` acusa (responde
 *   `automacao_liberada: true` e grava a marca com a IA ainda vetada).
 * - Ignorar o piso na leitura da amostra: o caso "próximo turno" acusa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "aaaaaaaa-5568-4000-8000-0000000000aa";
const TOKEN = "bbbbbbbb-5568-4000-8000-0000000000bb";
const USER = "cccccccc-5568-4000-8000-0000000000cc";
const CONV = "dddddddd-5568-4000-8000-0000000000dd";
const CONTATO = "eeeeeeee-5568-4000-8000-0000000000ee";
const T0 = new Date("2026-12-03T12:00:00.000Z");
const MENSAGENS_ANTES_DA_MARCA = 3;

const auth = vi.hoisted(() => ({ atual: null as unknown }));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => auth.atual),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
const servico = vi.hoisted(() => ({ from: (_tabela: never): unknown => undefined }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => servico }));
vi.mock("@/lib/atendimento/setor-da-conversa", () => ({
  limparSetorDaIaNaDevolucao: vi.fn(async () => ({ limpou: true, motivo: null })),
}));

const { POST } = await import("@/app/api/v1/conversations/[id]/reactivate-bot/route");
const { crmResumeAi } = await import("@/lib/mcp/tools/comandos-de-conversa");
const { carregarQuadroDoInterlocutor, interlocutorEhAutomatico } =
  await import("@/lib/agent-engine/agent/interlocutor-automatico");
const { esperaPelaRetomada } = await import("@/lib/routing/retomada-da-ia");

type Linha = Record<string, unknown>;
type Tabela =
  | "conversations"
  | "contacts"
  | "agent_cases"
  | "agent_case_events"
  | "conversation_notes"
  | "crm_leads"
  | "crm_pipelines"
  | "lead_checkpoints";

interface Estado {
  tabelas: Record<Tabela, Linha[]>;
  updates: Array<{ tabela: Tabela; payload: Linha }>;
}

function estadoInicial(opcoes: {
  conversa?: Linha;
  contato?: Linha;
} = {}): Estado {
  return {
    tabelas: {
      conversations: [
        {
          id: CONV,
          organization_id: ORG,
          contact_id: CONTATO,
          status: "open",
          assigned_to_user_id: null,
          assignee_kind: "queue",
          bot_silenced_until: "infinity",
          metadata: { chave_anterior: "preservar" },
          ...opcoes.conversa,
        },
      ],
      contacts: [
        {
          id: CONTATO,
          organization_id: ORG,
          force_human: false,
          ai_opt_out: false,
          ...opcoes.contato,
        },
      ],
      agent_cases: [],
      agent_case_events: [],
      conversation_notes: [],
      crm_leads: [],
      crm_pipelines: [],
      lead_checkpoints: [],
    },
    updates: [],
  };
}

/**
 * Dublê do supabase-js. O `then` existe porque `lerContinuidadeHumana` e
 * `emitirAtividadeDeRetomada` esperam o builder direto (listas vazias aqui).
 */
function banco(estado: Estado) {
  const cliente = {
    from(tabela: Tabela) {
      let patch: Linha | null = null;
      const filtros: Array<[string, unknown]> = [];
      const linhas = () => estado.tabelas[tabela];
      const casam = () => linhas().filter((l) => filtros.every(([c, v]) => l[c] === v));
      const aplica = () => {
        const alvos = casam();
        if (patch) for (const l of alvos) Object.assign(l, patch);
        return alvos[0] ?? null;
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = {};
      chain.select = () => chain;
      chain.update = (payload: Linha) => {
        patch = payload;
        estado.updates.push({ tabela, payload });
        return chain;
      };
      chain.eq = (coluna: string, valor: unknown) => {
        filtros.push([coluna, valor]);
        return chain;
      };
      chain.is = (coluna: string, valor: unknown) => {
        filtros.push([coluna, valor]);
        return chain;
      };
      chain.in = () => chain;
      chain.order = () => chain;
      chain.limit = () => chain;
      chain.maybeSingle = async () => ({ data: patch ? aplica() : (casam()[0] ?? null), error: null });
      chain.single = async () => ({ data: patch ? aplica() : (casam()[0] ?? null), error: null });
      chain.then = (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
        Promise.resolve({ data: patch ? [aplica()].filter(Boolean) : casam(), error: null }).then(ok, erro);
      return chain;
    },
    rpc: async (fn: string, args: Linha) => {
      if (fn === "fn_conversation_patch") {
        // A marca da retomada é gravada por chave (#6117): o dublê mergeia como a função.
        const conv = estado.tabelas.conversations.find(
          (c) => c.id === args.p_conversation_id && c.organization_id === args.p_organization_id,
        );
        if (!conv) return { data: null, error: null };
        const metadata: Linha = { ...((conv.metadata as Linha | undefined) ?? {}), ...(args.p_metadata_set as Linha) };
        for (const chave of args.p_metadata_remove as string[]) delete metadata[chave];
        conv.metadata = metadata;
        return { data: { ...conv }, error: null };
      }
      if (fn === "fn_conversation_assign") {
        const conv = estado.tabelas.conversations.find(
          (c) => c.id === args.p_conversation_id && c.organization_id === args.p_organization_id,
        );
        if (!conv) return { data: [], error: null };
        if (
          args.p_enforce_expected &&
          conv.assigned_to_user_id !== args.p_expected_assignee
        ) {
          return { data: [], error: null };
        }
        conv.assigned_to_user_id = args.p_to_user_id ?? null;
        conv.assignee_kind = args.p_to_user_id ? "user" : null;
        return { data: [{ ...conv }], error: null };
      }
      return { data: null, error: null };
    },
  };
  servico.from = cliente.from;
  return { cliente: cliente as unknown as SupabaseClient, estado };
}

function sessao(supabase: SupabaseClient) {
  return {
    ok: true as const,
    organizationId: ORG,
    actor: { type: "user" as const, id: USER, role: "agent" },
    supabase,
    idioma: "pt-BR" as const,
    via: "session" as const,
  };
}

function bearer(supabase: SupabaseClient) {
  return {
    ok: true as const,
    organizationId: ORG,
    actor: { type: "api_token" as const, id: TOKEN, role: "agent" },
    supabase,
    via: "token" as const,
    apiTokenId: TOKEN,
    scopes: ["conversations:write"],
  };
}

function chamarRota() {
  return POST(
    new NextRequest(`http://localhost/api/v1/conversations/${CONV}/reactivate-bot`, { method: "POST" }),
    { params: Promise.resolve({ id: CONV }) },
  );
}

function ctxMcp(supabase: SupabaseClient) {
  return {
    organizationId: ORG,
    actor: { type: "api_token", id: TOKEN, role: "agent" },
    requestId: "req-5568",
    apiTokenId: TOKEN,
    role: "agent",
    tokenScopes: ["mcp:write", "conversations:write"],
    supabase,
  } as never;
}

function marcaDaConversa(estado: Estado) {
  const metadata = estado.tabelas.conversations[0]?.metadata as
    | { ia_retomada?: { em?: string; por?: string } }
    | undefined;
  return metadata?.ia_retomada;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  auth.atual = null;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("#5568 — a tela, o token e o MCP escrevem a mesma marca de retomada", () => {
  it("TELA: POST com sessão limpa bot_silenced_until e grava por=pessoa", async () => {
    const b = banco(estadoInicial());
    auth.atual = sessao(b.cliente);

    const res = await chamarRota();
    expect(res.status).toBe(200);

    const conversa = b.estado.tabelas.conversations[0]!;
    expect(conversa.bot_silenced_until).toBeNull();
    expect(marcaDaConversa(b.estado)).toMatchObject({ por: "pessoa", em: T0.toISOString() });
    expect((conversa.metadata as Record<string, unknown>).chave_anterior).toBe("preservar");
  });

  it("TOKEN: POST com Bearer limpa bot_silenced_until e grava por=automatica", async () => {
    const b = banco(estadoInicial());
    auth.atual = bearer(b.cliente);

    const res = await chamarRota();
    expect(res.status).toBe(200);

    const conversa = b.estado.tabelas.conversations[0]!;
    expect(conversa.bot_silenced_until).toBeNull();
    expect(marcaDaConversa(b.estado)).toMatchObject({ por: "automatica", em: T0.toISOString() });
    expect((conversa.metadata as Record<string, unknown>).chave_anterior).toBe("preservar");
  });

  it("MCP: crm_resume_ai limpa bot_silenced_until e grava por=automatica", async () => {
    const b = banco(estadoInicial());
    const r = await crmResumeAi.handler({ conversation_id: CONV }, ctxMcp(b.cliente));

    expect(r).toMatchObject({ reactivated: true, automacao_liberada: true });
    const conversa = b.estado.tabelas.conversations[0]!;
    expect(conversa.bot_silenced_until).toBeNull();
    expect(marcaDaConversa(b.estado)).toMatchObject({ por: "automatica", em: T0.toISOString() });
    expect((conversa.metadata as Record<string, unknown>).chave_anterior).toBe("preservar");
  });
});

describe("#5568 — só a retomada real grava marca, e a próxima conferência vê a amostra nova", () => {
  it("contato com ai_opt_out=true: automação segue vetada, sem marca", async () => {
    const b = banco(estadoInicial({ contato: { ai_opt_out: true } }));
    const r = await crmResumeAi.handler({ conversation_id: CONV }, ctxMcp(b.cliente));

    expect(r).toMatchObject({ automacao_liberada: false, motivo_bloqueio: "contato_sempre_humano" });
    expect(marcaDaConversa(b.estado)).toBeUndefined();
  });

  it("silêncio VENCIDO: limpa o campo, mas não inventa retomada", async () => {
    const vencido = new Date(T0.getTime() - 60_000).toISOString();
    const b = banco(estadoInicial({ conversa: { bot_silenced_until: vencido } }));
    const r = await crmResumeAi.handler({ conversation_id: CONV }, ctxMcp(b.cliente));

    expect(r).toMatchObject({ automacao_liberada: true, motivo_bloqueio: null });
    expect(b.estado.tabelas.conversations[0]?.bot_silenced_until).toBeNull();
    expect(marcaDaConversa(b.estado)).toBeUndefined();
    expect(
      esperaPelaRetomada({
        metadata: b.estado.tabelas.conversations[0]?.metadata,
        lastHandoffAt: null,
        iaAtendendo: true,
        agora: T0,
      }),
    ).toBeNull();
  });

  it("repetição com o silêncio já vazio não move o em (retry não apaga a amostra nova)", async () => {
    const b = banco(estadoInicial());
    auth.atual = bearer(b.cliente);
    const primeira = await chamarRota();
    expect(primeira.status).toBe(200);
    const em = marcaDaConversa(b.estado)?.em;
    expect(em).toBe(T0.toISOString());

    vi.setSystemTime(new Date(T0.getTime() + 5 * 60_000));
    const segunda = await chamarRota();
    expect(segunda.status).toBe(200);

    expect(marcaDaConversa(b.estado)?.em).toBe(em);
    expect(b.estado.updates.filter((u) => u.tabela === "conversations")).toHaveLength(2);
    expect(b.estado.updates.at(-1)?.payload).toEqual({ bot_silenced_until: null });
  });

  it("próximo turno: as mensagens do robô ficam fora da amostra, a nova entra", async () => {
    const b = banco(estadoInicial());
    auth.atual = bearer(b.cliente);
    await chamarRota();
    const metadata = b.estado.tabelas.conversations[0]!.metadata;

    const menu = "1 - Consultar saldo\n2 - Fazer pagamento\n3 - Falar com atendente";
    const anteriores = [
      { direction: "inbound", body: menu, sent_at: new Date(T0.getTime() - 3_000), sent_via: null },
      { direction: "inbound", body: menu, sent_at: new Date(T0.getTime() - 2_000), sent_via: null },
      { direction: "inbound", body: menu, sent_at: new Date(T0.getTime() - 1_000), sent_via: null },
    ];
    const nova = {
      direction: "inbound",
      body: "oi, tudo bem?",
      sent_at: new Date(T0.getTime() + 1_000),
      sent_via: null,
    };

    const db = {
      query: vi.fn(async () => ({
        rows: [nova, ...anteriores].map((m) => ({ ...m, metadata })),
      })),
    };

    const quadro = await carregarQuadroDoInterlocutor(db as never, {
      organizationId: ORG,
      conversationId: CONV,
    });
    expect(quadro.naoConferido).toBe(false);
    expect(quadro.recebidas).toBe(1);
    expect(interlocutorEhAutomatico(quadro)).toBe(false);

    const semMarca = await carregarQuadroDoInterlocutor(
      {
        query: vi.fn(async () => ({
          rows: [nova, ...anteriores].map((m) => ({
            ...m,
            metadata: { chave_anterior: "preservar" },
          })),
        })),
      } as never,
      { organizationId: ORG, conversationId: CONV },
    );
    expect(semMarca.recebidas).toBe(MENSAGENS_ANTES_DA_MARCA + 1);
    expect(interlocutorEhAutomatico(semMarca)).toBe(true);
  });
});
