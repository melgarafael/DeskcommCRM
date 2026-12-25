import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O webhook WAHA não perde a mensagem quando o banco falha por um instante.
 *
 * Antes: `dispatchWahaEvent` falhava (ou nem falhava — a ingestão engolia), a
 * rota devolvia 200, o WAHA riscava o evento, e a linha em `webhook_events_log`
 * ficava `received` para sempre, igual a um evento que deu certo. Três mensagens
 * de cliente perdidas em 14/09/2026 e duas na troca de banco de 24/09.
 *
 * Agora, medido pelo que a rota RESPONDE e pelo que ela GRAVA no arquivo:
 *   - falha transitória → 503 + Retry-After, arquivo `error` com `transitoria:`;
 *   - falha permanente → 200 (não adianta martelar), arquivo `error`;
 *   - sucesso → 200, arquivo `processed`;
 * e o cron `webhook-replay` relê o que ficou `transitoria:`, desiste com aviso
 * na Central depois do teto, e para cedo quando o banco ainda não voltou.
 */

const SESSAO = {
  id: "sess-1",
  organization_id: "org-1",
  waha_session_name: "default",
  webhook_secret_encrypted: "\\x00",
  status: "WORKING",
  is_warmup_complete: true,
  warmup_started_at: null,
};
const TOKEN = "token-da-rota-de-producao-0001";

interface Op {
  tabela: string;
  op: "insert" | "update" | "select";
  valores?: Record<string, unknown>;
  filtros: Array<[string, unknown]>;
}
const ops: Op[] = [];
/** O que o SELECT de `webhook_events_log` do cron devolve. */
let arquivoPendente: Record<string, unknown>[] = [];
/** Avisos já abertos na Central (o dedupe consulta isto). */
let avisoAberto = false;
/** Quando true, todo UPDATE devolve erro — o banco está fora. */
let updateFalha = false;
let arquivoFalha = false;
let bloquearDespacho: Promise<void> | null = null;
/** Erro que o INSERT de `agent_inbox_items` devolve (ex.: o índice único da 0491). */
let insertAvisoErro: { code: string; message: string } | null = null;

function consulta(tabela: string, op: Op["op"], valores?: Record<string, unknown>) {
  const registro: Op = { tabela, op, filtros: [], ...(valores ? { valores } : {}) };
  ops.push(registro);
  let retornarLinhas = false;
  const resultado = () => {
    if (op === "update") {
      if (updateFalha) return { data: null, error: { message: "down" } };
      const id = registro.filtros.find(([filtro]) => filtro === "eq:id")?.[1];
      return { data: retornarLinhas ? arquivoPendente.filter((linha) => linha.id === id) : null, error: null };
    }
    if (op === "insert" && tabela === "agent_inbox_items" && insertAvisoErro)
      return { data: null, error: insertAvisoErro };
    if (op === "insert" && tabela === "webhook_events_log" && arquivoFalha) return { data: null, error: { message: "timeout" } };
    if (op === "insert") return { data: { id: `${tabela}-novo` }, error: null };
    if (tabela === "webhook_events_log") return { data: arquivoPendente, error: null };
    if (tabela === "agent_inbox_items") return { data: avisoAberto ? { id: "aviso-1" } : null, error: null };
    return { data: null, error: null };
  };
  const q: Record<string, unknown> = {};
  for (const f of ["eq", "neq", "like", "lt", "gte", "is", "in"]) {
    q[f] = (col: string, v: unknown) => {
      registro.filtros.push([`${f}:${col}`, v]);
      return q;
    };
  }
  q.order = () => q;
  q.limit = () => q;
  q.select = () => {
    retornarLinhas = true;
    return q;
  };
  q.maybeSingle = async () => resultado();
  q.then = (ok: (r: unknown) => unknown, ko?: (e: unknown) => unknown) =>
    Promise.resolve(resultado()).then(ok, ko);
  return q;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => ({
      insert: (v: Record<string, unknown>) => consulta(tabela, "insert", v),
      update: (v: Record<string, unknown>) => consulta(tabela, "update", v),
      select: () => consulta(tabela, "select"),
    }),
    rpc: async () => ({ data: "segredo-decifrado-longo", error: null }),
  }),
}));

vi.mock("@/lib/channels/archived", () => ({
  ARCHIVED_AT: "archived_at",
  queryTolerantToMissingArchived: async () => ({ data: SESSAO, error: null }),
}));

vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/waha/webhook-auth", () => ({
  authenticateWahaWebhook: () => ({ ok: true, signatureVerified: true }),
}));

/** O que a ingestão faz a cada chamada, na ordem; acabou a lista, dá certo. */
let roteiro: Array<"ok" | "transitoria" | "permanente"> = [];
let despachos = 0;
vi.mock("@/lib/waha/ingest", async (original) => {
  const ft = await import("@/lib/waha/falha-transitoria");
  return {
    ...(await original<Record<string, unknown>>()),
    dispatchWahaEvent: async () => {
      despachos += 1;
      if (bloquearDespacho) await bloquearDespacho;
      const passo = roteiro.shift() ?? "ok";
      if (passo === "transitoria") {
        throw new ft.FalhaTransitoriaDeIngestao("messages.insert inbound", { code: "57014", message: "timeout" });
      }
      if (passo === "permanente") {
        throw new ft.FalhaPermanenteDeIngestao("messages.insert inbound", { code: "23502", message: "not null" });
      }
    },
  };
});

import { logger } from "@/lib/logger";
import { POST as postGlobal } from "@/app/api/v1/webhooks/waha/route";
import { POST as postPorToken } from "@/app/api/v1/webhooks/waha/[token]/route";
import { limparMemoriaDeSessoes } from "@/lib/waha/sessao-do-webhook";
import { limparControleDeIngestao, RECUO_INGESTAO_MS } from "@/lib/waha/controle-de-ingestao";
import { MAX_TENTATIVAS, reprocessarArquivoDeWebhooks } from "@/lib/channels/reprocessar-arquivo-de-webhook";
import { createAdminClient } from "@/lib/supabase/admin";
import { MENSAGEM_QUE_NAO_ENTROU } from "@/lib/event-log/aviso-de-evento-morto";

const EVENTO = {
  event: "message",
  session: "default",
  payload: { id: "wamid.OK", from: "5531988887777@c.us", body: "oi" },
};
const pedido = () =>
  ({
    body: new Response(JSON.stringify(EVENTO)).body,
    headers: new Headers({ "x-webhook-hmac": "sha512=abc" }),
  }) as never;

const ROTAS = [
  { nome: "global", chamar: () => postGlobal(pedido()) },
  { nome: "por token", chamar: () => postPorToken(pedido(), { params: Promise.resolve({ token: TOKEN }) }) },
] as const;

const desfechosGravados = () =>
  ops.filter((o) => o.tabela === "webhook_events_log" && o.op === "update").map((o) => o.valores);

beforeEach(() => {
  // A sessão `default` é reutilizada entre casos.
  limparMemoriaDeSessoes();
  limparControleDeIngestao();
  vi.stubEnv("WAHA_INGESTAO_REPLICA_UNICA", "true");
  arquivoFalha = false;
  bloquearDespacho = null;
  ops.length = 0;
  roteiro = [];
  despachos = 0;
  arquivoPendente = [];
  avisoAberto = false;
  updateFalha = false;
  insertAvisoErro = null;
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  vi.spyOn(logger, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe.each(ROTAS)("rota $nome", ({ chamar }) => {
  it("banco fora por um instante → 503 com Retry-After, e o arquivo fica marcado para reprocessar", async () => {
    roteiro = ["transitoria"];
    const res = await chamar();
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(desfechosGravados()).toEqual([
      expect.objectContaining({ status: "error", error_message: expect.stringMatching(/^transitoria:/) }),
    ]);
  });

  it("mesmo sem conseguir gravar o desfecho (banco todo fora), responde 503", async () => {
    roteiro = ["transitoria"];
    updateFalha = true;
    expect((await chamar()).status).toBe(503);
  });

  it("falha permanente → 200 como antes, mas o arquivo diz `error`, não `processed`", async () => {
    roteiro = ["permanente"];
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(desfechosGravados()).toEqual([
      expect.objectContaining({ status: "error", error_message: expect.stringMatching(/^handler:/) }),
    ]);
  });

  it("controle: sucesso → 200 e o arquivo vira `processed`", async () => {
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(desfechosGravados()).toEqual([{ status: "processed", error_message: null }]);
  });
});

const linha = (id: string, attempts: number, payload: unknown = EVENTO) => ({
  id,
  organization_id: "org-1",
  channel_session_id: "sess-1",
  payload_parsed: payload,
  attempts,
  error_message: "transitoria: messages.insert inbound: 57014 timeout",
});
const replay = () => reprocessarArquivoDeWebhooks(createAdminClient(), new Date(), "req-cron");
const avisosAbertos = () =>
  ops.filter((o) => o.tabela === "agent_inbox_items" && o.op === "insert").map((o) => o.valores);

describe("cron webhook-replay", () => {
  it("corte de implantacao preserva o acervo anterior", async () => {
    vi.stubEnv("WAHA_REPLAY_NOT_BEFORE", "2026-11-29T02:30:00Z");
    try {
      await replay();
      const leitura = ops.find((o) => o.tabela === "webhook_events_log" && o.op === "select");
      expect(leitura?.filtros).toContainEqual(["gte:received_at", "2026-11-29T02:30:00.000Z"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("corte invalido falha fechado sem consultar a fila", async () => {
    vi.stubEnv("WAHA_REPLAY_NOT_BEFORE", "invalido");
    try {
      await expect(replay()).rejects.toThrow("invalid WAHA_REPLAY_NOT_BEFORE");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("só lê linhas `transitoria:` de WAHA em `error`, mais velhas que a espera", async () => {
    await replay();
    const leitura = ops.find((o) => o.tabela === "webhook_events_log" && o.op === "select");
    expect(leitura?.filtros).toEqual(
      expect.arrayContaining([
        ["eq:provider", "waha"],
        ["eq:status", "error"],
        ["like:error_message", "transitoria:%"],
        ["lt:received_at", expect.any(String)],
      ]),
    );
  });

  it("banco de volta → reprocessa e marca `processed`", async () => {
    arquivoPendente = [linha("l1", 3)];
    const r = await replay();
    expect(r).toEqual({ lidas: 1, processadas: 1, ainda_falhando: 0, desistidas: 0 });
    expect(desfechosGravados()).toContainEqual({ status: "processed", error_message: null });
  });

  it("ainda fora → soma uma tentativa e não desiste antes do teto", async () => {
    arquivoPendente = [linha("l1", 3)];
    roteiro = ["transitoria"];
    const r = await replay();
    expect(r.ainda_falhando).toBe(1);
    expect(desfechosGravados()).toContainEqual({ attempts: 4 });
    expect(avisosAbertos()).toEqual([]);
  });

  it("no teto → `dead` e UM aviso na Central, com o título da família", async () => {
    arquivoPendente = [linha("l1", MAX_TENTATIVAS - 1)];
    roteiro = ["transitoria"];
    const r = await replay();
    expect(r.desistidas).toBe(1);
    expect(desfechosGravados()).toContainEqual(
      expect.objectContaining({ status: "dead", attempts: MAX_TENTATIVAS }),
    );
    expect(avisosAbertos()).toEqual([
      expect.objectContaining({
        organization_id: "org-1",
        kind: "event_dead",
        severity: "critical",
        title: MENSAGEM_QUE_NAO_ENTROU.titulo,
      }),
    ]);
  });

  it("se a gravação de dead falhar, a linha fica pendente e o aviso não abre", async () => {
    arquivoPendente = [linha("l1", MAX_TENTATIVAS - 1)];
    roteiro = ["transitoria"];
    updateFalha = true;

    const r = await replay();

    expect(desfechosGravados()).toContainEqual(expect.objectContaining({ status: "dead" }));
    expect(r).toEqual({ lidas: 1, processadas: 0, ainda_falhando: 1, desistidas: 0 });
    expect(avisosAbertos()).toEqual([]);
  });

  it("com aviso da mesma família já aberto, não abre outro", async () => {
    arquivoPendente = [linha("l1", MAX_TENTATIVAS - 1)];
    roteiro = ["transitoria"];
    avisoAberto = true;
    await replay();
    expect(avisosAbertos()).toEqual([]);
  });

  it("outra rodada abriu o aviso no meio (23505 do índice da 0491) → desfecho normal, sem erro no log", async () => {
    arquivoPendente = [linha("l1", MAX_TENTATIVAS - 1)];
    roteiro = ["transitoria"];
    insertAvisoErro = { code: "23505", message: "duplicate key value violates unique constraint" };
    await replay();
    expect(logger.error).not.toHaveBeenCalledWith("[webhook-replay] aviso na Central falhou", expect.anything());
  });

  it("controle: outro erro no insert do aviso continua indo para o log", async () => {
    arquivoPendente = [linha("l1", MAX_TENTATIVAS - 1)];
    roteiro = ["transitoria"];
    insertAvisoErro = { code: "57014", message: "timeout" };
    await replay();
    expect(logger.error).toHaveBeenCalledWith("[webhook-replay] aviso na Central falhou", expect.anything());
  });

  it("arquivo sem corpo (a retenção já limpou) → `dead` com aviso, sem chamar a ingestão", async () => {
    arquivoPendente = [linha("l1", 0, null)];
    const r = await replay();
    expect(despachos).toBe(0);
    expect(r.desistidas).toBe(1);
    expect(avisosAbertos()).toHaveLength(1);
  });

  it("primeira falha na rodada → para de martelar o banco", async () => {
    arquivoPendente = [linha("l1", 0), linha("l2", 0), linha("l3", 0), linha("l4", 0), linha("l5", 0)];
    roteiro = ["transitoria", "transitoria", "transitoria", "transitoria", "transitoria"];
    const r = await replay();
    expect(despachos).toBe(1);
    expect(r.ainda_falhando).toBe(1);
  });
});

describe("contenção e arquivo recuperável", () => {
  it("processa novas mensagens normalmente após falha quando a contenção está desligada", async () => {
    vi.stubEnv("WAHA_INGESTAO_REPLICA_UNICA", undefined);
    roteiro = ["transitoria", "ok"];
    expect((await ROTAS[0].chamar()).status).toBe(503);
    const segunda = await ROTAS[1].chamar();
    expect((await segunda.json()).data).toEqual({ accepted: true });
    expect(despachos).toBe(2);
  });

  it("não confirma nem ingere mensagem sem arquivo durável", async () => {
    arquivoFalha = true;
    const res = await ROTAS[0].chamar();
    expect(res.status).toBe(503);
    expect(despachos).toBe(0);
  });

  it("duas rotas concorrentes: só uma ingere, a outra fica recuperável", async () => {
    let liberar!: () => void;
    bloquearDespacho = new Promise<void>((resolve) => { liberar = resolve; });
    const primeira = ROTAS[0].chamar();
    try {
      await vi.waitFor(() => expect(despachos).toBe(1));
      const segunda = await ROTAS[1].chamar();
      expect(segunda.status).toBe(200);
      expect((await segunda.json()).data.deferred).toBe(true);
      expect(despachos).toBe(1);
      const arquivos = ops.filter(o => o.tabela === "webhook_events_log" && o.op === "insert");
      expect(arquivos).toHaveLength(2);
      expect(arquivos[1]?.valores).toMatchObject({ status: "error", error_message: expect.stringMatching(/^transitoria:/) });
      // O cron concorrente nao deve sequer ler o lote.
      expect(await replay()).toEqual({ lidas: 0, processadas: 0, ainda_falhando: 0, desistidas: 0 });
    } finally {
      liberar();
      expect((await primeira).status).toBe(200);
    }
    expect(despachos).toBe(1);
  });

  it("recuo após falha transitória não gasta outro despacho", async () => {
    let agora = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => agora);
    roteiro = ["transitoria", "ok"];
    expect((await ROTAS[0].chamar()).status).toBe(503);
    const adiado = await ROTAS[1].chamar();
    expect((await adiado.json()).data.deferred).toBe(true);
    expect(despachos).toBe(1);
    agora += RECUO_INGESTAO_MS + 1;
    expect((await ROTAS[0].chamar()).status).toBe(200);
    expect(despachos).toBe(2);
  });

  it("duas rodadas do replay não processam a mesma linha simultaneamente", async () => {
    arquivoPendente = [linha("l1", 0)];
    let liberar!: () => void;
    bloquearDespacho = new Promise<void>((resolve) => { liberar = resolve; });
    const primeira = replay();
    try {
      await vi.waitFor(() => expect(despachos).toBe(1));
      expect(await replay()).toEqual({ lidas: 0, processadas: 0, ainda_falhando: 0, desistidas: 0 });
      expect(despachos).toBe(1);
    } finally {
      liberar();
      expect((await primeira).processadas).toBe(1);
    }
  });
});
