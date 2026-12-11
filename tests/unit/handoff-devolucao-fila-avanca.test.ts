import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A FILA DA DEVOLUÇÃO DEVE ANDAR (#5905).
 *
 * A varredura lia `conversations` com filtros de organização e de handoff e um
 * `.limit(500)` — SEM ordenação e sem cursor. As 500 linhas que o Postgres
 * devolvia eram as mesmas em toda rodada, e a elegibilidade (sessão com agente
 * publicado ou roteador ativo, modo "IA com o dono", relógio do último sinal)
 * é decidida DEPOIS, em `selecionarVencidas`, em TypeScript. Uma linha
 * inelegível não é devolvida, não é contada como falha, e continua casando o
 * filtro na rodada seguinte: 500 conversas inelegíveis de UMA organização
 * ocupam a janela para sempre e a conversa vencida da OUTRA nunca é examinada.
 *
 * O que se prova aqui, sobre o dublê que HONRA `order`/`gt`/`limit` (o
 * `.limit` do dublê corta como o PostgREST corta — sem isso a reprodução seria
 * decorativa, porque o dublê devolveria as 501 linhas e o defeito sumiria):
 *
 *   1. 500 inelegíveis da organização A não escondem a vencida da B;
 *   2. a conversa vencida é devolvida UMA vez — a devolução a tira do filtro e
 *      a rodada seguinte não a devolve de novo (nada de laço eterno);
 *   3. 600 inelegíveis numa organização só não travam a fila: a rodada
 *      seguinte continua de onde a anterior parou e alcança a vencida;
 *   4. conversa DENTRO do prazo não é tocada, mesmo com a fila cheia de
 *      inelegíveis na frente dela.
 *
 * ─── SABOTAGEM ──────────────────────────────────────────────────────────────
 * Voltar a leitura para uma consulta única, sem ordenação e sem cursor
 * (`.in("organization_id", orgIds) … .limit(500)`), deixa os casos 1 e 3
 * VERMELHOS com `[]` no lugar do id devolvido: é o defeito medido na issue.
 */

const SEGREDO = "segredo-do-cron";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const SESSAO_A = "aaaa1111-0000-4000-8000-00000000000a";
const SESSAO_B = "bbbb2222-0000-4000-8000-00000000000b";
/** Sessão da A COM quem atenda (roteador ativo): a vencida do segundo caso. */
const SESSAO_A_COM_AGENTE = "cccc3333-0000-4000-8000-00000000000c";

const min = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

const devolver = vi.fn();
const auditar = vi.fn();

interface Banco {
  organizations: Array<{ id: string; settings: unknown }>;
  conversations: Array<Record<string, unknown>>;
  ai_agents: Array<Record<string, unknown>>;
  ai_routers: Array<Record<string, unknown>>;
  watchdog_cursors: Array<Record<string, unknown>>;
}
let banco: Banco;

/** SQL NULL — o `null` do JSON não é o mesmo null do banco (`->` × `->>`). */
const SQL_NULL = Symbol("SQL NULL");
const ehSqlNull = (v: unknown): boolean => v === SQL_NULL;

function navegarJsonb(coluna: string, linha: Record<string, unknown>): unknown {
  const partes = coluna.split(/(->>|->)/);
  let atual: unknown = linha[partes[0] ?? ""];
  if (atual === undefined) return SQL_NULL;
  for (let i = 1; i < partes.length; i += 2) {
    const chave = partes[i + 1] ?? "";
    if (atual === null || typeof atual !== "object") return SQL_NULL;
    const proximo = (atual as Record<string, unknown>)[chave];
    if (proximo === undefined) return SQL_NULL;
    if (partes[i] === "->>") {
      return proximo === null
        ? SQL_NULL
        : typeof proximo === "string"
          ? proximo
          : JSON.stringify(proximo);
    }
    atual = proximo;
  }
  return atual;
}

interface Filtro {
  metodo: "not" | "is" | "in" | "eq" | "gt" | "like" | "or";
  args: unknown[];
}

/**
 * O `.or` do PostgREST, modelado só nas três formas que esta rota usa. Forma
 * desconhecida ESTOURA: um `some` que devolvesse true para o desconhecido
 * transformaria "não medi" em "está certo".
 */
function passaOr(expr: string, linha: Record<string, unknown>): boolean {
  return expr.split(",").some((condicao) => {
    const m = /^\s*([a-z_]+)\.(eq|not\.is)\.(.+?)\s*$/.exec(condicao);
    if (!m) throw new Error(`or não modelado: ${condicao}`);
    const [, coluna, operador, valor] = m;
    if (operador === "eq") {
      const alvo = navegarJsonb(coluna ?? "", linha);
      return valor === "null" ? alvo === null : alvo === valor;
    }
    return !ehSqlNull(navegarJsonb(coluna ?? "", linha));
  });
}

function passa(f: Filtro, linha: Record<string, unknown>): boolean {
  const [coluna, a] = f.args as [string, unknown];
  switch (f.metodo) {
    case "not":
      if (f.args[1] !== "is" || f.args[2] !== null) throw new Error("not não modelado");
      return !ehSqlNull(navegarJsonb(coluna, linha));
    case "is":
      if (a !== null) throw new Error("is não modelado");
      return ehSqlNull(navegarJsonb(coluna, linha));
    case "eq":
      return navegarJsonb(coluna, linha) === a;
    case "in":
      return (a as unknown[]).includes(navegarJsonb(coluna, linha));
    case "gt":
      // `id > cursor`: uuid compara byte a byte, e o formato canônico ordena
      // igual em string — os ids da fixture são hexadecimais alinhados.
      return String(navegarJsonb(coluna, linha)) > String(a);
    case "like": {
      const alvo = String(navegarJsonb(coluna, linha));
      const prefixo = String(a).replace(/%$/, "");
      if (!String(a).endsWith("%")) throw new Error("like sem % não modelado");
      return alvo.startsWith(prefixo);
    }
    case "or":
      return passaOr(String(f.args[0]), linha);
  }
}

vi.mock("@/lib/env", () => ({ env: { INTERNAL_CRON_SECRET: "segredo-do-cron", INTERNAL_SECRET: "" } }));
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => auditar(...a) }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/escalacao/retomada", () => ({
  devolverAtendimentoAoAgente: (...a: unknown[]) => devolver(...a),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: keyof Banco) => {
      const filtros: Filtro[] = [];
      let ordem: { coluna: string; crescente: boolean } | null = null;
      let limite: number | null = null;

      const resolver = () => {
        let linhas: Array<Record<string, unknown>> = (
          (banco[tabela] ?? []) as Array<Record<string, unknown>>
        ).filter((linha) => filtros.every((f) => passa(f, linha)));
        if (ordem) {
          const { coluna, crescente } = ordem;
          linhas = [...linhas].sort((x, y) => {
            const a = String(x[coluna]);
            const b = String(y[coluna]);
            return crescente ? (a < b ? -1 : a > b ? 1 : 0) : a > b ? -1 : a < b ? 1 : 0;
          });
        }
        if (limite !== null) linhas = linhas.slice(0, limite);
        return Promise.resolve({ data: linhas, error: null });
      };

      const registrar =
        (metodo: Filtro["metodo"]) =>
        (...args: unknown[]) => {
          filtros.push({ metodo, args });
          return chain;
        };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = {
        select: () => chain,
        not: registrar("not"),
        in: registrar("in"),
        is: registrar("is"),
        eq: registrar("eq"),
        gt: registrar("gt"),
        like: registrar("like"),
        or: registrar("or"),
        order: (coluna: string, opcoes?: { ascending?: boolean }) => {
          ordem = { coluna, crescente: opcoes?.ascending !== false };
          return chain;
        },
        limit: (n: number) => {
          limite = n;
          return resolver();
        },
        maybeSingle: async () => {
          const { data } = await resolver();
          return { data: (data as unknown[])[0] ?? null, error: null };
        },
        upsert: (linhas: Array<Record<string, unknown>>) => {
          for (const nova of linhas) {
            const i = banco.watchdog_cursors.findIndex((l) => l.consumer === nova.consumer);
            if (i >= 0) banco.watchdog_cursors[i] = nova;
            else banco.watchdog_cursors.push(nova);
          }
          return Promise.resolve({ data: null, error: null });
        },
        then: (res: (v: unknown) => unknown) => resolver().then(res),
      };
      return chain;
    },
  }),
}));

import { GET } from "@/app/api/v1/cron/handoff-devolucao/route";

function chamar(): Promise<Response> {
  return GET(
    new NextRequest("http://local/api/v1/cron/handoff-devolucao", {
      headers: { authorization: `Bearer ${SEGREDO}` },
    }),
  );
}

function idA(n: number): string {
  return `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}
const VENCIDA_DE_B = "f0000000-0000-4000-8000-000000000001";
const VENCIDA_DE_A = "f0000000-0000-4000-8000-000000000002";

interface Conversa {
  /** A linha crua que o PostgREST devolve: `passa`/`navegarJsonb` a indexam por nome. */
  [coluna: string]: unknown;
  id: string;
  organization_id: string;
  channel_session_id: string;
  status: string;
  assignee_kind: string;
  assigned_to_user_id: string | null;
  assigned_at: string | null;
  bot_silenced_until: string | null;
  last_handoff_at: string;
  last_outbound_at: string | null;
  status_changed_at: string;
  is_group: boolean;
}

function conversa(
  id: string,
  org: string,
  sessao: string,
  minutosParada: number,
): Conversa {
  return {
    id,
    organization_id: org,
    channel_session_id: sessao,
    status: "pending",
    assignee_kind: "user",
    assigned_to_user_id: null,
    assigned_at: null,
    bot_silenced_until: "infinity",
    last_handoff_at: min(minutosParada),
    last_outbound_at: null,
    status_changed_at: min(minutosParada),
    is_group: false,
  };
}

/** As 500 inelegíveis da A: sessão SEM agente publicado e SEM roteador ativo. */
function desertoInelegivel(quantas: number): Conversa[] {
  return Array.from({ length: quantas }, (_, i) => conversa(idA(i + 1), ORG_A, SESSAO_A, 2 * 24 * 60));
}

let devolvidas: string[];
let mutadas: string[];

beforeEach(() => {
  devolver.mockReset();
  auditar.mockReset();
  devolvidas = [];
  mutadas = [];
  // A devolução de verdade tira a conversa do filtro (solta o dono e cala o
  // bot deixa de ser durável); o dublê faz o mesmo na fixture, senão a rodada
  // seguinte devolveria a MESMA conversa e o "uma vez" não estaria provado.
  devolver.mockImplementation(async (_deps: unknown, input: { conversationId: string }) => {
    devolvidas.push(input.conversationId);
    const linha = banco.conversations.find((c) => c.id === input.conversationId);
    if (linha && !mutadas.includes(input.conversationId)) {
      mutadas.push(input.conversationId);
      linha.assignee_kind = "ai";
      linha.bot_silenced_until = null;
    }
    return { ok: true, conversationId: input.conversationId, jaEstavaComOAgente: false };
  });

  banco = {
    organizations: [
      { id: ORG_A, settings: { routing: { handoff_return_after_minutes: 30 } } },
      { id: ORG_B, settings: { routing: { handoff_return_after_minutes: 30 } } },
    ],
    conversations: [],
    // A: nenhum agente na sessão dela. B: roteador ativo na sessão dela.
    ai_agents: [],
    ai_routers: [{ organization_id: ORG_B, channel_session_id: SESSAO_B, is_active: true }],
    watchdog_cursors: [],
  };
});

interface Corpo {
  data: { organizacoes: number; examinadas: number; devolvidas: number; falhas: number };
}

async function rodar(): Promise<Corpo> {
  const res = await chamar();
  expect(res.status).toBe(200);
  return (await res.json()) as Corpo;
}

describe("#5905 — a fila da devolução de handoff avança", () => {
  it("500 inelegíveis da organização A não escondem a vencida da B", async () => {
    banco.conversations = [...desertoInelegivel(500), conversa(VENCIDA_DE_B, ORG_B, SESSAO_B, 45)];

    const primeira = await rodar();

    // A janela é por organização: a B tem a vez dela mesmo com 500 linhas
    // inelegíveis na frente dentro da A.
    expect(devolvidas).toEqual([VENCIDA_DE_B]);
    expect(primeira.data).toMatchObject({ organizacoes: 2, devolvidas: 1, falhas: 0 });
    // O custo continua limitado: nada de ler 501 linhas para achar uma.
    expect(primeira.data.examinadas).toBeLessThanOrEqual(500);
    // Nenhuma conversa da A foi tocada — inelegível não vira devolução.
    expect(mutadas).toEqual([VENCIDA_DE_B]);

    // "O desfecho declarado acontece UMA vez": a devolvida sai do filtro, e a
    // rodada seguinte não a devolve de novo.
    const segunda = await rodar();
    expect(segunda.data.devolvidas).toBe(0);
    expect(devolvidas).toEqual([VENCIDA_DE_B]);
  });

  it("600 inelegíveis numa organização só não travam a fila: a rodada seguinte continua de onde parou", async () => {
    banco.organizations = [{ id: ORG_A, settings: { routing: { handoff_return_after_minutes: 30 } } }];
    banco.conversations = [
      ...desertoInelegivel(600),
      // id maior que todos: é a última da fila ordenada por `id`.
      conversa(VENCIDA_DE_A, ORG_A, SESSAO_A_COM_AGENTE, 45),
    ];
    // A sessão da vencida precisa de quem atenda — a das 600 continua sem.
    banco.ai_routers = [
      { organization_id: ORG_A, channel_session_id: SESSAO_A_COM_AGENTE, is_active: true },
    ];

    const primeira = await rodar();
    expect(primeira.data).toMatchObject({ organizacoes: 1, devolvidas: 0, falhas: 0 });
    expect(primeira.data.examinadas).toBe(500);
    expect(devolvidas).toEqual([]);

    const segunda = await rodar();
    expect(devolvidas).toEqual([VENCIDA_DE_A]);
    expect(segunda.data.devolvidas).toBe(1);
    // 600 + 1 linhas: a segunda rodada leu a sobra (101), não as 500 de novo.
    expect(segunda.data.examinadas).toBe(101);
  });

  it("conversa DENTRO do prazo não é tocada, mesmo com a fila cheia de inelegíveis", async () => {
    banco.conversations = [
      ...desertoInelegivel(500),
      conversa(VENCIDA_DE_B, ORG_B, SESSAO_B, 10), // prazo de 30 min
    ];

    const rodada = await rodar();
    expect(devolvidas).toEqual([]);
    expect(rodada.data).toMatchObject({ devolvidas: 0, falhas: 0 });
    expect(mutadas).toEqual([]);
  });
});
