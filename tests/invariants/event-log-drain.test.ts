import { describe, it, expect, beforeAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { registerHandler, type EventRow, type HandlerResult } from "@/lib/event-log/dispatcher";
import { drainEventLog } from "@/lib/event-log/drain";
import { GOV_ORG, seedGov, sql, lastLine } from "./gov-helpers";

/**
 * Drain genérico do event_log (Task 2, spec webhooks/automação 2026-07-17).
 *
 * Este harness (scripts/test-db.sh) sobe SÓ um Postgres cru — sem PostgREST,
 * sem HTTP — então não existe um `SupabaseClient` real pra passar a
 * `drainEventLog(admin, ...)` (mesma limitação documentada em
 * webhooks-rls.test.ts). `fakeAdminClient()` abaixo é um double mínimo do
 * shape que `drain.ts` efetivamente usa (`.from().select()/.update()` +
 * filtros `.eq/.lte/.in/.or/.order/.limit`), traduzido pra SQL via o mesmo
 * `sql()` (docker exec psql) que o resto da suíte usa — não testa nada além
 * da lógica do drain em si.
 */

function sqlString(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}

function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return `ARRAY[${v.map((x) => sqlString(String(x))).join(",")}]::text[]`;
  return sqlString(String(v));
}

type FilterOp = "eq" | "neq" | "lte" | "lt" | "in" | "not_in" | "or";
interface Filter {
  op: FilterOp;
  col?: string;
  val?: unknown;
  raw?: string;
}

class FakeQuery implements PromiseLike<{ data: unknown; error: { message: string } | null }> {
  private mode: "select" | "update" | null = null;
  private selectCols = "*";
  private selectAfterUpdate = false;
  private updateData: Record<string, unknown> | null = null;
  private filters: Filter[] = [];
  private orderCol?: string;
  private orderAsc = true;
  private limitN?: number;

  constructor(
    private table: string,
    private antesDoClaim?: () => Promise<void>,
    /** #5927 — roda antes do UPDATE do reaper (o que devolve um preso à fila). */
    private antesDoReaper?: () => Promise<void>,
  ) {}

  select(cols: string): this {
    if (this.mode === "update") {
      this.selectAfterUpdate = true;
      this.selectCols = cols;
      return this;
    }
    this.mode = "select";
    this.selectCols = cols;
    return this;
  }

  update(data: Record<string, unknown>): this {
    this.mode = "update";
    this.updateData = data;
    return this;
  }

  eq(col: string, val: unknown): this {
    this.filters.push({ op: "eq", col, val });
    return this;
  }

  lte(col: string, val: unknown): this {
    this.filters.push({ op: "lte", col, val });
    return this;
  }

  /**
   * `lt` entrou quando o dreno passou a devolver evento preso em `processing`
   * (`.lt("updated_at", agora - 10min)`). Sem este método o dublê estoura com
   * "lt is not a function" e `drainEventLog` aborta ANTES de fazer qualquer
   * coisa — os casos abaixo reprovam todos, acusando a lógica do dreno por um
   * buraco do instrumento. Foi exatamente assim que a regressão apareceu.
   */
  lt(col: string, val: unknown): this {
    this.filters.push({ op: "lt", col, val });
    return this;
  }

  /**
   * `neq` e `not(col, "in", ...)` entraram com o PR #1967, cujo primeiro dreno
   * tirava da consulta as organizações paradas; o filtro saiu (a main usa
   * `naOrgParada` no handler, #1987) e ficam porque só ALARGAM o dublê. Mesmo
   * caso do `lt` acima: sem eles, um dreno que os use estoura no instrumento.
   */
  neq(col: string, val: unknown): this {
    this.filters.push({ op: "neq", col, val });
    return this;
  }

  not(col: string, op: string, raw: string): this {
    if (op !== "in") throw new Error(`fakeAdminClient: unsupported .not() op: ${op}`);
    const vals = raw.replace(/^\(|\)$/g, "").split(",").filter(Boolean);
    this.filters.push({ op: "not_in", col, val: vals });
    return this;
  }

  in(col: string, val: unknown[]): this {
    this.filters.push({ op: "in", col, val });
    return this;
  }

  or(raw: string): this {
    this.filters.push({ op: "or", raw });
    return this;
  }

  order(col: string, opts: { ascending: boolean }): this {
    this.orderCol = col;
    this.orderAsc = opts.ascending;
    return this;
  }

  limit(n: number): this {
    this.limitN = n;
    return this;
  }

  private buildWhere(): string {
    if (!this.filters.length) return "";
    const clauses = this.filters.map((f) => {
      if (f.op === "eq") return `${f.col} = ${sqlLiteral(f.val)}`;
      if (f.op === "neq") return `${f.col} <> ${sqlLiteral(f.val)}`;
      if (f.op === "not_in")
        return `${f.col} not in (${(f.val as unknown[]).map(sqlLiteral).join(",")})`;
      if (f.op === "lte") return `${f.col} <= ${sqlLiteral(f.val)}`;
      if (f.op === "lt") return `${f.col} < ${sqlLiteral(f.val)}`;
      if (f.op === "in") return `${f.col} in (${(f.val as unknown[]).map(sqlLiteral).join(",")})`;
      if (f.op === "or") {
        // Parses PostgREST-style "col.is.null,col.lte.<iso>" (the only shape drain.ts emits).
        const parts = f.raw!.split(",").map((p) => {
          const [col, kind, ...resto] = p.split(".");
          const arg = resto.join("."); // conserva os milissegundos e o Z do ISO
          if (kind === "is" && arg === "null") return `${col} is null`;
          if (kind === "lte") return `${col} <= ${sqlLiteral(arg)}`;
          throw new Error(`fakeAdminClient: unsupported .or() clause: ${p}`);
        });
        return `(${parts.join(" or ")})`;
      }
      throw new Error(`unsupported filter op: ${f.op}`);
    });
    return ` where ${clauses.join(" and ")}`;
  }

  private toSql(): string {
    if (this.mode === "select") {
      let q = `select ${this.selectCols} from public.${this.table}${this.buildWhere()}`;
      if (this.orderCol) q += ` order by ${this.orderCol} ${this.orderAsc ? "asc" : "desc"}`;
      if (this.limitN !== undefined) q += ` limit ${this.limitN}`;
      return q;
    }
    if (this.mode === "update") {
      const setClauses = Object.entries(this.updateData!)
        .map(([k, v]) => `${k} = ${sqlLiteral(v)}`)
        .join(", ");
      let q = `update public.${this.table} set ${setClauses}${this.buildWhere()}`;
      if (this.selectAfterUpdate) q += ` returning ${this.selectCols}`;
      return q;
    }
    throw new Error("fakeAdminClient: no mode set (.select()/.update() not called)");
  }

  private async execute(): Promise<{ data: unknown; error: { message: string } | null }> {
    try {
      if (this.mode === "update" && this.updateData?.status === "processing") {
        await this.antesDoClaim?.();
      }
      if (
        this.mode === "update" &&
        String(this.updateData?.last_error ?? "").startsWith("tentativa não voltou")
      ) {
        await this.antesDoReaper?.();
      }
      const needsRows = this.mode === "select" || this.selectAfterUpdate;
      if (needsRows) {
        // json_agg over a multi-column row inserts line breaks between fields
        // (Postgres row_to_json formatting) — parse the whole trimmed output,
        // not just its last line (lastLine() is for single-line scalars).
        // UPDATE ... RETURNING can't be wrapped as `from (update ...) t` (not
        // valid SQL) — needs a CTE instead.
        const inner = this.toSql();
        const wrapped =
          this.mode === "update"
            ? `with w as (${inner}) select coalesce(json_agg(w), '[]') from w;`
            : `select coalesce(json_agg(t), '[]') from (${inner}) t;`;
        const out = sql(wrapped);
        return { data: JSON.parse(out), error: null };
      }
      sql(`${this.toSql()};`);
      return { data: null, error: null };
    } catch (err) {
      return { data: null, error: { message: (err as Error).message } };
    }
  }

  then<TResult1 = { data: unknown; error: { message: string } | null }, TResult2 = never>(
    onfulfilled?: ((value: { data: unknown; error: { message: string } | null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

function fakeAdminClient(
  antesDoClaim?: () => Promise<void>,
  antesDoReaper?: () => Promise<void>,
): SupabaseClient {
  // Uma intercalação por cliente: o outro dreno termina entre a leitura do lote
  // e o UPDATE do primeiro claim, ambos contra o Postgres real.
  let pendente = antesDoClaim;
  const intercalar = async () => {
    const executar = pendente;
    pendente = undefined;
    await executar?.();
  };
  let reaperPendente = antesDoReaper;
  const intercalarNoReaper = async () => {
    const executar = reaperPendente;
    reaperPendente = undefined;
    await executar?.();
  };
  return {
    from: (table: string) => new FakeQuery(table, intercalar, intercalarNoReaper),
  } as unknown as SupabaseClient;
}

function emitDrainCase(mode: string, eventType = "test.drain_case"): string {
  const out = sql(
    `select public.emit_event('${eventType}', 'test', null, '{"mode":"${mode}"}'::jsonb, '{}'::jsonb, '${GOV_ORG}');`,
  );
  return lastLine(out);
}

function rowState(id: string): {
  status: string;
  attempts: number;
  consumed_by: string[];
  last_error: string | null;
  next_attempt_at: string | null;
} {
  const out = sql(
    `select coalesce(json_agg(t), '[]') from (
       select status, attempts, consumed_by, last_error, next_attempt_at
       from public.event_log where id = '${id}'
     ) t;`,
  );
  const rows = JSON.parse(out);
  if (!rows.length) throw new Error(`event_log row ${id} not found`);
  return rows[0];
}

const calls: string[] = [];
registerHandler({
  key: "test-drain-handler",
  naOrgParada: "roda",
  events: ["test.drain_case"],
  async handle(row: EventRow): Promise<HandlerResult> {
    calls.push(row.id);
    const mode = String(row.payload.mode ?? "ok");
    if (mode === "error") return { consumer_key: "test-drain-handler", status: "error", detail: "boom" };
    if (mode === "retry")
      return {
        consumer_key: "test-drain-handler",
        status: "retry",
        retry_at: new Date(Date.now() + 3600_000).toISOString(),
      };
    return { consumer_key: "test-drain-handler", status: "ok" };
  },
});

// Segundo handler no mesmo event_type "test.drain_multi": um sempre erra,
// outro sempre pede retry (+1h) — cobre o mix retry+error num mesmo tick.
registerHandler({
  key: "test-drain-multi-err",
  naOrgParada: "roda",
  events: ["test.drain_multi"],
  async handle(): Promise<HandlerResult> {
    return { consumer_key: "test-drain-multi-err", status: "error", detail: "multi-boom" };
  },
});
registerHandler({
  key: "test-drain-multi-retry",
  naOrgParada: "roda",
  events: ["test.drain_multi"],
  async handle(): Promise<HandlerResult> {
    return {
      consumer_key: "test-drain-multi-retry",
      status: "retry",
      retry_at: new Date(Date.now() + 3600_000).toISOString(),
    };
  },
});

// Handler isolado no event_type "test.drain_retry_no_backoff": pede retry SEM
// retry_at — cobre o fallback de backoff (senão busy-loop a cada tick).
registerHandler({
  key: "test-drain-retry-no-backoff",
  naOrgParada: "roda",
  events: ["test.drain_retry_no_backoff"],
  async handle(): Promise<HandlerResult> {
    return { consumer_key: "test-drain-retry-no-backoff", status: "retry" };
  },
});

describe("drainEventLog — cron driver genérico do event_log (migration 0037)", () => {
  let idOk: string;
  let idError: string;
  let idDead: string;
  let idRetry: string;
  let idNoHandler: string;
  let idFuture: string;
  let idMulti: string;
  let idRetryNoBackoff: string;

  beforeAll(() => {
    seedGov();
    idOk = emitDrainCase("ok");
    idError = emitDrainCase("error");
    idDead = emitDrainCase("error");
    idRetry = emitDrainCase("retry");
    idNoHandler = emitDrainCase("ok", "test.no_handler");
    idFuture = emitDrainCase("ok");
    idMulti = emitDrainCase("n/a", "test.drain_multi");
    idRetryNoBackoff = emitDrainCase("n/a", "test.drain_retry_no_backoff");

    // Case 3: pré-seta attempts=4 — próximo erro deve levar a status='dead'.
    sql(`update public.event_log set attempts = 4 where id = '${idDead}';`);
    // Case 6: agenda pro futuro — não deve ser tocado neste tick.
    sql(`update public.event_log set next_attempt_at = now() + interval '1 hour' where id = '${idFuture}';`);
  });

  it("processa o batch e devolve um resumo consistente com os estados finais", async () => {
    const summary = await drainEventLog(fakeAdminClient(), { limit: 50 });

    // scanned = ok + error + dead + retry + multi + retry_no_backoff (6);
    // no_handler e future ficam de fora.
    expect(summary.scanned).toBe(6);
    expect(summary.done).toBe(1);
    expect(summary.retried).toBe(3);
    expect(summary.failed).toBe(1);
    expect(summary.dead).toBe(1);
  });

  it("caso 1 — mode=ok: status='done', consumed_by contém a key", () => {
    const row = rowState(idOk);
    expect(row.status).toBe("done");
    expect(row.consumed_by).toContain("test-drain-handler");
  });

  it("caso 2 — mode=error: status='pending', attempts=1, next_attempt_at no futuro (backoff)", () => {
    const row = rowState(idError);
    expect(row.status).toBe("pending");
    expect(row.attempts).toBe(1);
    expect(row.last_error).toContain("boom");
    expect(row.next_attempt_at).not.toBeNull();
    expect(new Date(row.next_attempt_at!).getTime()).toBeGreaterThan(Date.now());
  });

  it("caso 3 — mode=error com attempts=4 pré-setado: status='dead', last_error='...boom'", () => {
    const row = rowState(idDead);
    expect(row.status).toBe("dead");
    expect(row.attempts).toBe(5);
    expect(row.last_error).toContain("boom");
  });

  it("caso 4 — mode=retry: status='pending', attempts INALTERADO (0), next_attempt_at ≈ +1h", () => {
    const row = rowState(idRetry);
    expect(row.status).toBe("pending");
    expect(row.attempts).toBe(0);
    expect(row.next_attempt_at).not.toBeNull();
    const deltaMs = new Date(row.next_attempt_at!).getTime() - Date.now();
    expect(deltaMs).toBeGreaterThan(55 * 60_000);
    expect(deltaMs).toBeLessThan(65 * 60_000);
  });

  it("caso 5 — evento de tipo SEM handler registrado: não é tocado (segue 'pending')", () => {
    const row = rowState(idNoHandler);
    expect(row.status).toBe("pending");
    expect(row.consumed_by).toEqual([]);
    expect(calls).not.toContain(idNoHandler);
  });

  it("caso 6 — next_attempt_at no futuro: não processado neste tick", () => {
    const row = rowState(idFuture);
    expect(row.status).toBe("pending");
    expect(row.consumed_by).toEqual([]);
    expect(calls).not.toContain(idFuture);
  });

  it("caso 7 — dois handlers no mesmo tick (um error, um retry): retry vence mas preserva last_error do erro, sem contar attempt", () => {
    const row = rowState(idMulti);
    expect(row.status).toBe("pending");
    expect(row.attempts).toBe(0);
    expect(row.last_error).toContain("test-drain-multi-err");
    expect(row.last_error).toContain("multi-boom");
    expect(row.next_attempt_at).not.toBeNull();
    const deltaMs = new Date(row.next_attempt_at!).getTime() - Date.now();
    expect(deltaMs).toBeGreaterThan(55 * 60_000);
    expect(deltaMs).toBeLessThan(65 * 60_000);
  });

  it("caso 8 — retry sem retry_at: aplica backoff (não busy-loopa), attempts inalterado", () => {
    const row = rowState(idRetryNoBackoff);
    expect(row.status).toBe("pending");
    expect(row.attempts).toBe(0);
    expect(row.next_attempt_at).not.toBeNull();
    expect(new Date(row.next_attempt_at!).getTime()).toBeGreaterThan(Date.now());
  });

  /**
   * A linha é marcada `processing` ANTES de o handler rodar, e nada no produto
   * a devolvia: handler que não retorna — processo derrubado, OOM, ida a
   * serviço externo sem timeout — deixava o evento preso para SEMPRE.
   * `job_queue` tem reaper desde sempre; o `event_log` não tinha. Medido em
   * 2026-08-26 com o Redis do debounce inalcançável: `status=processing`,
   * `attempts=0`, `consumed_by` vazio, material do tenant nunca preparado.
   */
  it("caso 9 — evento preso em `processing` há mais de 10 min volta para `pending`", async () => {
    const preso = emitDrainCase("ok");
    // O TRIGGER `trg_event_log_touch` (BEFORE UPDATE) reescreve `updated_at =
    // now()` em TODA atualização — é exatamente ele que torna a janela do
    // reaper confiável em produção (a linha carrega o instante do claim), e é
    // ele que impede envelhecer a linha aqui pelo caminho normal. Sem
    // desligá-lo, o UPDATE abaixo grava `now()` e o reaper não acha órfão
    // nenhum: o teste reprovaria o produto por causa do instrumento.
    sql(`
      alter table public.event_log disable trigger trg_event_log_touch;
      update public.event_log
         set status = 'processing', updated_at = now() - interval '30 minutes'
       where id = '${preso}';
      alter table public.event_log enable trigger trg_event_log_touch;
    `);

    await drainEventLog(fakeAdminClient(), { limit: 50 });

    const row = rowState(preso);
    // Voltou para a fila E foi processado no MESMO tique: reclamar depois da
    // seleção faria o evento esperar o próximo, e a espera é o defeito.
    expect(row.status, "o órfão não voltou para a fila").toBe("done");
  });

  it("caso 10 — CONTROLE: `processing` RECENTE não é reclamado", async () => {
    // Sem esta metade, o caso 9 passaria com o dreno reclamando TUDO que está
    // em `processing` — inclusive o evento que outro worker está processando
    // agora, produzindo efeito em dobro no lugar de evento parado.
    const emCurso = emitDrainCase("ok");
    // Aqui o trigger pode agir à vontade: o que se quer É o instante de agora.
    sql(`
      update public.event_log
         set status = 'processing'
       where id = '${emCurso}';
    `);

    await drainEventLog(fakeAdminClient(), { limit: 50 });

    expect(rowState(emCurso).status, "reclamou um evento que estava em curso").toBe("processing");
  });

  /**
   * Tipo de consumidor dedicado fica com o reaper DELE. O `processing` de um
   * `ai_agent.dispatch_requested` pode ser o tick do agent-engine ainda vivo
   * (o turno do cliente já enfileirado, faltando só gravar `done`): recolhê-lo
   * daqui gastava a tentativa e, na última, marcava `dead` com aviso crítico.
   * O preso de tipo tratado ao lado é o controle — sem ele, este caso passaria
   * com o reaper desligado.
   */
  it("caso 11 — preso de tipo SEM handler (consumidor dedicado) não é recolhido; o de tipo tratado sim", async () => {
    // Insert direto: `emit_event` reserva o tipo do despacho para o servidor.
    const dedicado = lastLine(
      sql(`with novo as (
             insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
             values ('${GOV_ORG}', 'ai_agent.dispatch_requested', 'message', gen_random_uuid(), '{}'::jsonb, 'pending')
             returning id)
           select id from novo;`),
    );
    const tratado = emitDrainCase("ok");
    sql(`
      alter table public.event_log disable trigger trg_event_log_touch;
      update public.event_log
         set status = 'processing', updated_at = now() - interval '30 minutes',
             attempts = case when id = '${dedicado}' then 4 else 0 end
       where id in ('${dedicado}', '${tratado}');
      alter table public.event_log enable trigger trg_event_log_touch;
    `);
    const avisosAntes = sql(
      `select count(*) from public.agent_inbox_items where kind = 'event_dead' and organization_id = '${GOV_ORG}';`,
    );

    await drainEventLog(fakeAdminClient(), { limit: 50 });

    const row = rowState(dedicado);
    expect(row.status, "o reaper genérico recolheu o evento de outro consumidor").toBe("processing");
    expect(row.attempts).toBe(4);
    expect(row.last_error).toBeNull();
    expect(
      sql(`select count(*) from public.agent_inbox_items where kind = 'event_dead' and organization_id = '${GOV_ORG}';`),
      "aviso de evento morto aberto para o evento de outro consumidor",
    ).toBe(avisosAntes);
    // controle: o de tipo tratado, preso igual, voltou e foi processado
    expect(rowState(tratado).status, "o reaper deixou de recolher o próprio tipo").toBe("done");
  });

  it.each(["retry", "error"] as const)("claim tardio respeita o %s gravado pelo outro dreno", async (modo) => {
    const tipo = `test.drain_concorrente_${modo}`;
    const chave = `test-drain-concorrente-${modo}`;
    const retryAt = new Date(Date.now() + 60 * 60_000).toISOString();
    let execucoes = 0;
    registerHandler({
      key: chave,
      naOrgParada: "roda",
      events: [tipo],
      async handle() {
        execucoes += 1;
        return { consumer_key: chave, status: modo, retry_at: retryAt, detail: "falha transitória" };
      },
    });
    const id = emitDrainCase("n/a", tipo);
    let estadoAposPrimeiro: ReturnType<typeof rowState> | undefined;
    const atrasado = fakeAdminClient(async () => {
      await drainEventLog(fakeAdminClient(), { limit: 50 });
      estadoAposPrimeiro = rowState(id);
    });

    await drainEventLog(atrasado, { limit: 50 });

    expect(estadoAposPrimeiro?.status).toBe("pending");
    expect(estadoAposPrimeiro?.attempts).toBe(modo === "error" ? 1 : 0);
    expect(new Date(estadoAposPrimeiro!.next_attempt_at!).getTime()).toBeGreaterThan(Date.now());
    expect(execucoes, "o segundo dreno ignorou o prazo futuro gravado pelo primeiro").toBe(1);
    expect(rowState(id), "o claim recusado não deve reescrever o adiamento").toEqual(estadoAposPrimeiro);
  });

  it("a fachada SQL preserva milissegundos e UTC na fronteira do prazo", async () => {
    // Relógio materializado no banco: não congela Date nem os processos psql.
    // Sem conservar `.987Z` no parser do OR, até a igualdade exclui esta linha.
    const id = emitDrainCase("ok");
    const prazo = "2100-03-18T11:00:00.987Z";
    sql(`update public.event_log set next_attempt_at = '${prazo}' where id = '${id}';`);
    const noLimite = (limite: string) => fakeAdminClient()
      .from("event_log")
      .select("id")
      .eq("id", id)
      .or(`next_attempt_at.is.null,next_attempt_at.lte.${limite}`);

    const antes = await noLimite("2100-03-18T11:00:00.986Z");
    expect(antes.error).toBeNull();
    expect(antes.data).toEqual([]);
    const exato = await noLimite(prazo);
    expect(exato.error).toBeNull();
    expect(exato.data).toEqual([{ id }]);
  });
});

/**
 * #5927 — quem perdeu o claim não decide mais nada sobre a linha.
 *
 * Duas portas, as duas contra o Postgres real (com `trg_event_log_touch`, que
 * reescreve `updated_at` em todo UPDATE):
 *   1. o REAPER leu a linha presa, e antes do UPDATE dele outro dreno a devolveu
 *      e a reclamou: o UPDATE só filtrava `status = 'processing'`, tomava o
 *      claim de quem estava vivo e o handler rodava em dobro;
 *   2. o handler passou da janela, o reaper devolveu a linha e outro dreno a
 *      concluiu: o desfecho do lento era gravado só por `id`, e `done` voltava a
 *      `pending` (e o handler rodaria uma terceira vez).
 */
describe("drainEventLog — o desfecho é de quem tem o claim (#5927)", () => {
  /** Linha em `processing` há 11 min, sem passar pelo trigger que reescreve `updated_at`. */
  function envelhecer(id: string): void {
    sql(`
      set session_replication_role = replica;
      update public.event_log
         set status = 'processing', updated_at = now() - interval '11 minutes'
       where id = '${id}';
    `);
  }

  function portao(): { abrir: () => void; aberto: Promise<void> } {
    let abrir!: () => void;
    const aberto = new Promise<void>((r) => (abrir = r));
    return { abrir, aberto };
  }

  beforeAll(() => {
    seedGov();
  });

  it("o reaper que leu a linha presa não toma o claim de quem a reclamou depois", async () => {
    const tipo = "test.drain_dono_reaper";
    const chave = "test-drain-dono-reaper";
    const dentro = portao();
    const solto = portao();
    let execucoes = 0;
    let emCurso = 0;
    let pico = 0;
    registerHandler({
      key: chave,
      naOrgParada: "roda",
      events: [tipo],
      async handle() {
        execucoes += 1;
        emCurso += 1;
        pico = Math.max(pico, emCurso);
        if (execucoes === 1) {
          dentro.abrir();
          await solto.aberto;
        }
        emCurso -= 1;
        return { consumer_key: chave, status: "ok" };
      },
    });
    const id = emitDrainCase("n/a", tipo);
    envelhecer(id);

    // Entre a leitura dos presos e o UPDATE deste reaper, outro dreno devolve a
    // linha, a reclama e fica no handler.
    let outro: Promise<unknown> | undefined;
    const reaperAtrasado = fakeAdminClient(undefined, async () => {
      outro = drainEventLog(fakeAdminClient(), { limit: 50 });
      await dentro.aberto;
    });
    await drainEventLog(reaperAtrasado, { limit: 50 });

    expect(pico, "o handler rodou em dobro: o reaper tomou o claim de quem estava vivo").toBe(1);
    expect(execucoes).toBe(1);
    expect(rowState(id).status).toBe("processing");
    solto.abrir();
    await outro;
    expect(rowState(id).status).toBe("done");
    expect(rowState(id).consumed_by).toContain(chave);
  });

  it("controle: sem outro dreno no meio, o reaper devolve o preso e ele é processado", async () => {
    const tipo = "test.drain_dono_controle";
    const chave = "test-drain-dono-controle";
    let execucoes = 0;
    registerHandler({
      key: chave,
      naOrgParada: "roda",
      events: [tipo],
      async handle() {
        execucoes += 1;
        return { consumer_key: chave, status: "ok" };
      },
    });
    const id = emitDrainCase("n/a", tipo);
    envelhecer(id);

    await drainEventLog(fakeAdminClient(), { limit: 50 });

    expect(execucoes).toBe(1);
    expect(rowState(id).status).toBe("done");
    expect(rowState(id).attempts).toBe(1);
  });

  it("handler mais longo que a janela: o desfecho dele não sobrescreve o de quem concluiu depois", async () => {
    const tipo = "test.drain_dono_lento";
    const chave = "test-drain-dono-lento";
    const dentro = portao();
    const solto = portao();
    let execucoes = 0;
    registerHandler({
      key: chave,
      naOrgParada: "roda",
      events: [tipo],
      async handle() {
        execucoes += 1;
        if (execucoes === 1) {
          dentro.abrir();
          await solto.aberto;
          return { consumer_key: chave, status: "error", detail: "o lento falhou no fim" };
        }
        return { consumer_key: chave, status: "ok" };
      },
    });
    const id = emitDrainCase("n/a", tipo);

    const lento = drainEventLog(fakeAdminClient(), { limit: 50, varrerPresos: false });
    await dentro.aberto;
    envelhecer(id);
    // O reaper devolve, outro dreno reclama e conclui.
    await drainEventLog(fakeAdminClient(), { limit: 50 });
    expect(rowState(id).status).toBe("done");

    solto.abrir();
    await lento;

    expect(execucoes).toBe(2);
    const final = rowState(id);
    expect(final.status, "o desfecho do lento sobrescreveu o done").toBe("done");
    expect(final.consumed_by).toContain(chave);
    expect(final.attempts).toBe(1);
  });

  it.each(["ok", "retry", "error"] as const)(
    "lento (%s) termina com a linha RE-RECLAMADA por outro dreno e ainda processing: a ficha barra o desfecho e ele não entra no resumo",
    async (desfechoDoLento) => {
      const tipo = `test.drain_dono_reclamada_${desfechoDoLento}`;
      const chave = `test-drain-dono-reclamada-${desfechoDoLento}`;
      const lentoDentro = portao();
      const lentoSolto = portao();
      const outroDentro = portao();
      const outroSolto = portao();
      let execucoes = 0;
      registerHandler({
        key: chave,
        naOrgParada: "roda",
        events: [tipo],
        async handle() {
          execucoes += 1;
          if (execucoes === 1) {
            lentoDentro.abrir();
            await lentoSolto.aberto;
            return {
              consumer_key: chave,
              status: desfechoDoLento,
              detail: "o lento terminou depois de perder a posse",
              retry_at: new Date(Date.now() + 3600_000).toISOString(),
            };
          }
          outroDentro.abrir();
          await outroSolto.aberto;
          return { consumer_key: chave, status: "ok" };
        },
      });
      const id = emitDrainCase("n/a", tipo);

      const lento = drainEventLog(fakeAdminClient(), { limit: 50, varrerPresos: false });
      await lentoDentro.aberto;
      envelhecer(id);
      // o reaper devolve e OUTRO dreno reclama: a linha volta a processing, com ficha nova
      const outro = drainEventLog(fakeAdminClient(), { limit: 50 });
      await outroDentro.aberto;
      const antes = rowState(id);
      expect(antes.status).toBe("processing");

      // o lento termina agora, com a linha de outro dono, em processing
      lentoSolto.abrir();
      const resumoDoLento = await lento;
      expect(rowState(id), "o lento gravou por cima de um claim vivo de outro dreno").toEqual(antes);
      expect(resumoDoLento.done, "o lento contou um desfecho que não gravou").toBe(0);
      expect(resumoDoLento.retried).toBe(0);
      expect(resumoDoLento.failed).toBe(0);
      expect(resumoDoLento.dead).toBe(0);

      outroSolto.abrir();
      const resumoDoOutro = await outro;
      expect(resumoDoOutro.done).toBe(1);
      expect(rowState(id).status).toBe("done");
      expect(rowState(id).attempts).toBe(1);
    },
  );
});

