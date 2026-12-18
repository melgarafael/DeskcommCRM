import type { SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { createAdminClient } from "@/lib/supabase/admin";
import { getAction } from "@/lib/automation/actions";
import { ensureConversation } from "@/lib/automation/start-conversation";
import type { ActionCtx } from "@/lib/automation/types";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { recalculaScoreDoLead } from "@/lib/leads/score-writer";
import "@/lib/automation/actions/register-all";
import { GOV_ORG, GOV_PIPELINE, GOV_STAGE, GOV_VIEWER, seedGov, sql, lastLine } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

/**
 * Task 11 (spec webhooks/automação 2026-07-17) — ação send_whatsapp_message +
 * ensureConversation + throttle anti-banimento.
 *
 * Mesmo double de admin client dos harnesses irmãos (automation-actions-crud):
 * o Postgres efêmero não tem PostgREST. Aqui o double precisa de MAIS shape
 * que os irmãos porque `sendMessageHandler` faz um select com embed
 * PostgREST-style (`contacts:contact_id(...)`, `channel_sessions:channel_session_id(...)`)
 * — `buildSelectSql()` traduz esses embeds em subqueries `jsonb_build_object`
 * mapeadas por FK->tabela (EMBED_TABLE). `createAdminClient` é mockado (mesmo
 * padrão de automation-actions-crud.test.ts) pra que o `audit()` interno do
 * handler reuse a MESMA instância de double — sem isso ele abriria um client
 * real contra a URL fake do vitest.db.config.ts (falha rápida, engolida, mas
 * suja o console). WAHA não está configurado no ambiente (sem WAHA_API_KEY) —
 * `sendMessageHandler` cai no ramo `queued_reason='waha_not_configured'`, o
 * que prova o caminho inteiro (throttle → ensureConversation → insert →
 * "envio") sem rede.
 */

function sqlString(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}

function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return `ARRAY[${v.map((x) => sqlString(String(x))).join(",")}]::text[]`;
  if (typeof v === "object") return `${sqlString(JSON.stringify(v))}::jsonb`;
  return sqlString(String(v));
}

type QResult = { data: unknown; error: { message: string; code?: string } | null };
type RowResult = {
  data: Record<string, unknown> | null;
  error: { message: string; code?: string } | null;
};

type FilterOp = "eq" | "in" | "gt";
interface Filter {
  op: FilterOp;
  col: string;
  val: unknown;
}

/** FK -> tabela referenciada, só o suficiente pro embed que sendMessageHandler usa. */
const EMBED_TABLE: Record<string, string> = {
  contact_id: "contacts",
  channel_session_id: "channel_sessions",
};

/**
 * Double mínimo de um PostgrestQueryBuilder: select (com embed PostgREST-style
 * `alias:fk_col(cols)`) / insert / update, eq/in/gt, order/limit, maybeSingle/single.
 *
 * `gt` entrou com a fatia #3286: a leitura de compromissos
 * (`protecaoAgendaSupabase`) pagina por KEYSET (`.order("id").limit(500)` +
 * `.gt("id", after)`) para não confiar no `max_rows` do PostgREST, e o dublê
 * não conhecia o método — a página não-vazia chamava `query.gt` inexistente, o
 * `catch` da produção devolvia `leitura_indisponivel` e a ação terminava
 * `failed` por um motivo que não era o do teste. Só apareceu quando um caso
 * passou a rodar a ação com compromisso SEMEADO no banco (nenhum caso anterior
 * chegava à segunda página).
 */
class FakeQuery implements PromiseLike<QResult> {
  private mode: "select" | "update" | "insert" | null = null;
  private selectCols = "*";
  private selectAfterMutation = false;
  private mutationData: Record<string, unknown> | null = null;
  private filters: Filter[] = [];
  private orderCol?: string;
  private orderAsc = true;
  private limitN?: number;

  constructor(private table: string) {}

  select(cols: string): this {
    if (this.mode === "insert" || this.mode === "update") {
      this.selectAfterMutation = true;
      this.selectCols = cols;
      return this;
    }
    this.mode = "select";
    this.selectCols = cols;
    return this;
  }

  insert(data: Record<string, unknown>): this {
    this.mode = "insert";
    this.mutationData = data;
    return this;
  }

  update(data: Record<string, unknown>): this {
    this.mode = "update";
    this.mutationData = data;
    return this;
  }

  eq(col: string, val: unknown): this {
    this.filters.push({ op: "eq", col, val });
    return this;
  }

  in(col: string, vals: unknown[]): this {
    this.filters.push({ op: "in", col, val: vals });
    return this;
  }

  gt(col: string, val: unknown): this {
    this.filters.push({ op: "gt", col, val });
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

  async maybeSingle(): Promise<RowResult> {
    const { data, error } = await this.execute();
    if (error) return { data: null, error };
    const rows = (data as Array<Record<string, unknown>>) ?? [];
    return { data: rows[0] ?? null, error: null };
  }

  async single(): Promise<RowResult> {
    const { data, error } = await this.execute();
    if (error) return { data: null, error };
    const rows = (data as Array<Record<string, unknown>>) ?? [];
    if (rows.length !== 1)
      return { data: null, error: { message: `expected 1 row, got ${rows.length}` } };
    return { data: rows[0]!, error: null };
  }

  then<TResult1 = QResult, TResult2 = never>(
    onfulfilled?: ((value: QResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }

  private buildWhere(prefix: string): string {
    if (!this.filters.length) return "";
    const clauses = this.filters.map((f) => {
      if (f.op === "in") {
        const vals = (f.val as unknown[]).map(sqlLiteral).join(", ");
        return `${prefix}${f.col} in (${vals})`;
      }
      if (f.op === "gt") return `${prefix}${f.col} > ${sqlLiteral(f.val)}`;
      return `${prefix}${f.col} = ${sqlLiteral(f.val)}`;
    });
    return ` where ${clauses.join(" and ")}`;
  }

  /** Split top-level da lista de colunas (respeitando parênteses) — distingue coluna
   *  plana de embed PostgREST-style `alias:fk_col(col1, col2, ...)`. */
  private parseCols(): {
    plain: string[];
    embeds: Array<{ alias: string; fk: string; cols: string[] }>;
  } {
    const plain: string[] = [];
    const embeds: Array<{ alias: string; fk: string; cols: string[] }> = [];
    const parts: string[] = [];
    let depth = 0;
    let cur = "";
    for (const ch of this.selectCols) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) {
        parts.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) parts.push(cur);
    for (const raw of parts) {
      const p = raw.trim();
      const m = /^(\w+):(\w+)\(([^)]+)\)$/.exec(p);
      if (m) {
        embeds.push({ alias: m[1]!, fk: m[2]!, cols: m[3]!.split(",").map((c) => c.trim()) });
      } else if (p) {
        plain.push(p);
      }
    }
    return { plain, embeds };
  }

  private buildSelectSql(): string {
    const { plain, embeds } = this.parseCols();
    const alias = "b";
    const parts: string[] = [];
    if (!plain.length && !embeds.length) {
      parts.push(`${alias}.*`);
    } else {
      for (const c of plain) parts.push(`${alias}.${c}`);
      for (const e of embeds) {
        const refTable = EMBED_TABLE[e.fk];
        if (!refTable) throw new Error(`FakeQuery: sem mapeamento de embed pra fk ${e.fk}`);
        const objFields = e.cols.map((c) => `${sqlString(c)}, r.${c}`).join(", ");
        parts.push(
          `(select jsonb_build_object(${objFields}) from public.${refTable} r where r.id = ${alias}.${e.fk}) as ${e.alias}`,
        );
      }
    }
    let q = `select ${parts.join(", ")} from public.${this.table} ${alias}${this.buildWhere(`${alias}.`)}`;
    if (this.orderCol) q += ` order by ${alias}.${this.orderCol} ${this.orderAsc ? "asc" : "desc"}`;
    if (this.limitN !== undefined) q += ` limit ${this.limitN}`;
    return q;
  }

  private toSql(): string {
    if (this.mode === "select") return this.buildSelectSql();
    if (this.mode === "update") {
      const setClauses = Object.entries(this.mutationData!)
        .map(([k, v]) => `${k} = ${sqlLiteral(v)}`)
        .join(", ");
      let q = `update public.${this.table} set ${setClauses}${this.buildWhere("")}`;
      if (this.selectAfterMutation) q += ` returning ${this.selectCols}`;
      return q;
    }
    if (this.mode === "insert") {
      const entries = Object.entries(this.mutationData!).filter(([, v]) => v !== undefined);
      const cols = entries.map(([k]) => k).join(", ");
      const vals = entries.map(([, v]) => sqlLiteral(v)).join(", ");
      let q = `insert into public.${this.table} (${cols}) values (${vals})`;
      if (this.selectAfterMutation) q += ` returning ${this.selectCols}`;
      return q;
    }
    throw new Error("fakeAdminClient: no mode set (.select()/.update()/.insert() not called)");
  }

  private async execute(): Promise<QResult> {
    try {
      const needsRows = this.mode === "select" || this.selectAfterMutation;
      if (needsRows) {
        const inner = this.toSql();
        const wrapped =
          this.mode === "select"
            ? `select coalesce(json_agg(t), '[]') from (${inner}) t;`
            : `with w as (${inner}) select coalesce(json_agg(w), '[]') from w;`;
        const out = sql(wrapped);
        return { data: JSON.parse(out || "[]"), error: null };
      }
      sql(`${this.toSql()};`);
      return { data: null, error: null };
    } catch (err) {
      const stderr = (err as { stderr?: string }).stderr ?? (err as Error).message;
      return { data: null, error: { message: stderr } };
    }
  }
}

/**
 * O DUBLE DEVOLVE `code`, COMO O POSTGREST DEVOLVE.
 *
 * O `error` montado a partir do stderr do psql só trazia `message`, e isso
 * mudava o DESFECHO medido: `serviceForEvent` (lib/atendimento/origem.ts:114)
 * engole `PT409`/`40001` como origem obsoleta, e sem o `code` a recusa
 * `service_event_origin_unsupported` subia crua — o run terminava `failed`
 * com o texto do psql em vez do `service_boundary_stale` que a produção
 * mostra (é o desfecho que a #4018 mediu em Atividade). A tabela espelha o
 * `using errcode` de `fn_service_event_origin`; dublê sem `code` mede um
 * produto que não existe.
 */
const ERRCODE_DA_RESOLUCAO: Record<string, string> = {
  // Na definição vigente de `fn_service_event_origin`, `service_stale` e
  // `service_origin_cycle` também saem com PT409 (0540); `serviceForEvent`
  // ainda aceita `40001`, o código antigo, e trata os dois do mesmo jeito.
  service_event_origin_unsupported: "PT409",
  service_origin_cycle: "PT409",
  service_stale: "PT409",
  service_event_not_found: "P0002",
  service_scope_mismatch: "23503",
  service_channel_mismatch: "23503",
};

function erroDaResolucao(error: unknown): { message: string; code?: string } {
  const texto = String(error);
  const nome = Object.keys(ERRCODE_DA_RESOLUCAO).find((n) => texto.includes(n));
  return { message: texto, ...(nome ? { code: ERRCODE_DA_RESOLUCAO[nome] } : {}) };
}

interface EmitEventParams {
  p_event_type: string;
  p_entity_kind: string;
  p_entity_id: string | null;
  p_payload: unknown;
  p_metadata: unknown;
  p_organization_id: string;
}

function fakeAdminClient(): SupabaseClient {
  return {
    from: (table: string) => new FakeQuery(table),
    rpc: (name: string, params: Record<string, unknown>): Promise<QResult> => {
      return (async () => {
        if (name === "fn_service_boundary" || name === "fn_service_event_origin") {
          try {
            const expression =
              name === "fn_service_boundary"
                ? `public.fn_service_boundary(${sqlLiteral(params.p_org)}::uuid,${sqlLiteral(params.p_conversation)}::uuid)`
                : `public.fn_service_event_origin(${sqlLiteral(params.p_org)}::uuid,${sqlLiteral(params.p_event)}::uuid,${sqlLiteral(params.p_contact)}::uuid,${sqlLiteral(params.p_session)}::uuid)`;
            return { data: JSON.parse(sql(`select ${expression};`)), error: null };
          } catch (error) {
            return { data: null, error: erroDaResolucao(error) };
          }
        }
        if (name === "fn_service_begin") {
          try {
            const out = sql(
              `select public.fn_service_begin(p_org => ${sqlLiteral(params.p_org)}::uuid, p_contact => ${sqlLiteral(params.p_contact)}::uuid, p_session => ${sqlLiteral(params.p_session)}::uuid);`,
            );
            return { data: JSON.parse(out), error: null };
          } catch (error) {
            return { data: null, error: { message: String(error) } };
          }
        }
        if (name !== "emit_event") throw new Error(`fakeAdminClient: unsupported rpc ${name}`);
        const p = params as unknown as EmitEventParams;
        try {
          sql(
            `select public.emit_event(${sqlString(p.p_event_type)}, ${sqlString(p.p_entity_kind)}, ${
              p.p_entity_id ? sqlString(p.p_entity_id) : "null"
            }, ${sqlString(JSON.stringify(p.p_payload))}::jsonb, ${sqlString(
              JSON.stringify(p.p_metadata),
            )}::jsonb, ${sqlString(p.p_organization_id)});`,
          );
          return { data: null, error: null };
        } catch (err) {
          return { data: null, error: { message: (err as Error).message } };
        }
      })();
    },
  } as unknown as SupabaseClient;
}

const admin = fakeAdminClient();
vi.mocked(createAdminClient).mockReturnValue(admin);

function rows(query: string): Array<Record<string, unknown>> {
  const out = sql(`select coalesce(json_agg(t), '[]') from (${query}) t;`);
  return JSON.parse(out || "[]");
}

// Namespace próprio (44444444-) — reusa GOV_ORG (seedado por seedGov()).
const SESSION_ID = "44444444-2222-4000-8000-000000000001";
const CONTACT_ID = "44444444-3333-4000-8000-000000000001";
const CONTATO_QUE_PASSA = { id: CONTACT_ID, is_blocked: false, phone_number: "+5511999990001" };
const CONTACT_BLOCKED_ID = "44444444-3333-4000-8000-000000000002";
const RULE_ID = "44444444-1111-4000-8000-000000000001";

beforeAll(() => {
  seedGov();
  sql(`
    do $t11$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status, daily_message_limit)
        values ('${SESSION_ID}', '${GOV_ORG}', 'gov-inv-t11', '\\x00'::bytea, 'WORKING', 300);
    exception when unique_violation then null; end $t11$;
    insert into public.contacts (id, organization_id, display_name, name, phone_number, is_blocked)
      values ('${CONTACT_ID}', '${GOV_ORG}', 'Gov Invariant Contact T11', 'Ana', '+5511999990001', false)
      on conflict do nothing;
    insert into public.contacts (id, organization_id, display_name, name, phone_number, is_blocked)
      values ('${CONTACT_BLOCKED_ID}', '${GOV_ORG}', 'Gov Invariant Contact T11 Blocked', 'Bloqueado', '+5511999990002', true)
      on conflict do nothing;
  `);
});

afterEach(() => {
  vi.useRealTimers();
});

function baseCtx(overrides: Partial<ActionCtx> = {}): ActionCtx {
  return {
    admin,
    organizationId: GOV_ORG,
    ruleId: RULE_ID,
    ruleName: "Automação de teste",
    event: {
      id: lastLine(
        sql(`select public.emit_event('contact.tag_added','contact','${CONTACT_ID}',
      jsonb_build_object('service_origin',jsonb_build_object('kind','command','observed',public.fn_service_observe_command('${GOV_ORG}','${CONTACT_ID}'))),'{}','${GOV_ORG}');`),
      ),
    } as unknown as EventRow,
    context: {},
    requestId: "test-request-id",
    ...overrides,
  };
}

/**
 * `emit_event` SEM `service_origin` injetada — como o cron do aniversário e o
 * handler da Agenda chamam. O carimbo é responsabilidade DO SERVIDOR (#2326).
 */
function emitirSemOrigem(
  tipo: string,
  kind: string,
  id: string,
  payload: Record<string, unknown> = {},
): string {
  return lastLine(
    sql(
      `select public.emit_event(${sqlString(tipo)},${sqlString(kind)},${sqlString(id)},${sqlString(
        JSON.stringify(payload),
      )}::jsonb,'{}'::jsonb,${sqlString(GOV_ORG)});`,
    ),
  );
}

describe("ensureConversation (Task 11)", () => {
  it("1. idempotente: acha a conversa aberta existente em vez de duplicar", async () => {
    const id1 = await ensureConversation(admin, GOV_ORG, CONTACT_ID, SESSION_ID);
    const id2 = await ensureConversation(admin, GOV_ORG, CONTACT_ID, SESSION_ID);
    expect(id2).toBe(id1);

    const found = rows(
      `select id from public.conversations where organization_id = '${GOV_ORG}' and contact_id = '${CONTACT_ID}' and channel_session_id = '${SESSION_ID}'`,
    );
    expect(found.length).toBe(1);
  });
});

describe("send_whatsapp_message — execute (Task 11)", () => {
  it("2. janela aberta (10h): envia, message row com body renderizado do template", async () => {
    vi.setSystemTime(new Date("2026-07-17T10:00:00"));
    const executor = getAction("send_whatsapp_message")!;
    const ctx = baseCtx({
      context: {
        contact: { id: CONTACT_ID, is_blocked: false, phone_number: "+5511999990001", name: "Ana" },
      },
    });
    const result = await executor.execute(ctx, {
      channel_session_id: SESSION_ID,
      template: "Oi {{contact.name}}",
    });

    // ⚠️ ESTA ASSERÇÃO DIZIA `success`, E ERA ELA QUE CODIFICAVA O DEFEITO.
    //
    // O próprio caso já sabia que a mensagem NÃO tinha saído — ele afirmava
    // `queued_reason: "waha_not_configured"` na linha seguinte. Ou seja: o
    // invariante congelava "a automação chama de sucesso uma mensagem que
    // ficou na fila", que é exatamente o que um usuário relatou em 2026-08-24
    // (aba Atividade com ✓ verde, cliente sem receber nada).
    //
    // `postponed` é o desfecho honesto para `queued`: não saiu AINDA, e pode
    // sair — o watchdog resgata `sent_via='ai'` em `queued` quando o canal
    // volta. `failed` seria a mentira oposta, e faria quem lê desistir de uma
    // mensagem que está a caminho.
    //
    // O que a mudança NÃO afrouxa: a mensagem continua sendo criada, com o
    // corpo renderizado, e o motivo continua sendo cobrado — abaixo, na chave
    // `reason`, que é onde `desfechoDoEnvio` o publica.
    expect(result.status).toBe("postponed");
    expect(result.detail?.reason).toBe("waha_not_configured");
    const messageId = String(result.detail?.message_id);
    expect(messageId).toBeTruthy();

    const found = rows(
      `select body, direction, type, contact_id from public.messages where id = '${messageId}'`,
    );
    expect(found.length).toBe(1);
    expect(found[0]!.body).toBe("Oi Ana");
    expect(found[0]!.direction).toBe("outbound");
    expect(found[0]!.type).toBe("text");
    expect(found[0]!.contact_id).toBe(CONTACT_ID);
  });
});

describe("send_whatsapp_message — postponeUntil (Task 11)", () => {
  it("3. fora da janela (23h no fuso do TENANT): adia pra 7h de amanhã", async () => {
    // ⚠️ INSTANTE ABSOLUTO (com `Z`), e as asserções no fuso do TENANT.
    //
    // Era `new Date("2026-07-17T23:00:00")` — sem `Z` —, que o JS lê no fuso do
    // PROCESSO, mais `next.getHours()`, idem. Isso casava enquanto a janela era
    // avaliada com `new Date().getHours()` do servidor. Mas essa era justamente
    // a metade errada: a janela passou a ser avaliada no fuso da ORGANIZAÇÃO
    // (`channel_knobs.timezone`, default America/Sao_Paulo), que é o conserto —
    // num contêiner em UTC, "7h-22h" do servidor virava 4h-19h de Brasília.
    //
    // Consequência medida no CI (runner em UTC): 23:00 sem `Z` = 20:00 em São
    // Paulo = DENTRO da janela, e `postponeUntil` devolvia null. O teste passava
    // na minha máquina (BRT) e falhava no CI — pelo fuso, não pelo código.
    //
    // 2026-07-18T02:00:00Z é 23:00 de 17/07 em São Paulo, em qualquer máquina.
    vi.setSystemTime(new Date("2026-07-18T02:00:00Z"));
    const executor = getAction("send_whatsapp_message")!;
    // Contato que PASSA na guarda (#4467): a guarda vem antes da espera, e um
    // contexto sem contato não tem o que esperar — `postponeUntil` devolve null
    // e o execute o pula com `no_contact`. Sem ele, este caso mediria a guarda,
    // não a janela.
    const until = await executor.postponeUntil!(baseCtx({ context: { contact: CONTATO_QUE_PASSA } }), {
      channel_session_id: SESSION_ID,
      template: "x",
    });
    expect(until).not.toBeNull();
    const noFusoDoTenant = new Date(until!).toLocaleString("pt-BR", {
      timeZone: "America/Sao_Paulo",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    // 18/07 às 07:00 — a abertura seguinte. O `proximaAberturaDaJanela` soma
    // jitter de até 800ms, que não muda o minuto.
    expect(noFusoDoTenant).toContain("18/07");
    expect(noFusoDoTenant).toContain("07:00");
  });

  it("4. limite diário atingido: adia pra 7h de amanhã (daily_limit)", async () => {
    // Instante ABSOLUTO dentro da janela do tenant (13:00Z = 10:00 em São
    // Paulo). Era `"2026-07-17T10:00:00"` sem `Z`, lido no fuso do PROCESSO:
    // em Asia/Tokyo isso cai às 22:00 de São Paulo do dia anterior — FORA da
    // janela —, então a checagem de janela vencia e este caso reprovava com
    // `expected 19 to be 7`. Medido rodando com TZ=Asia/Tokyo.
    //
    // ⚠️ O QUE ESTE CASO NÃO PROVA, e é maior que ele: `channel_session_warmup`
    // NÃO TEM ESCRITOR no produto — `grep -rn channel_session_warmup app/ lib/
    // workers/ scripts/` devolve só o LEITOR (`lib/automation/throttle.ts`) e
    // este `insert`, que é do próprio teste. O contador que o pacing de verdade
    // usa é `pacing_ledger` (escrito em `lib/agent-engine/pacing/store.ts`).
    // Ou seja: `sent` é sempre 0 em produção e o cap diário da automação NUNCA
    // dispara — um controle que não controla. Este caso exercita o leitor
    // contra uma tabela semeada à mão, e é isso que ele prova.
    //
    // E `checkDailyLimit` ainda calcula "hoje" em UTC e a volta com `setHours`
    // no fuso do PROCESSO — o mesmo defeito de fuso que a janela acabou de
    // deixar de ter. Não foi consertado aqui porque ligar a automação ao
    // `pacing_ledger` muda comportamento anti-ban real e é frente própria; a
    // asserção abaixo congela o comportamento ATUAL, não o desejado.
    vi.setSystemTime(new Date("2026-07-17T13:00:00Z"));
    sql(`
      insert into public.channel_session_warmup (channel_session_id, organization_id, day, messages_sent)
        values ('${SESSION_ID}', '${GOV_ORG}', '2026-07-17', 300)
        on conflict do nothing;
    `);
    const executor = getAction("send_whatsapp_message")!;
    // Contato que PASSA na guarda (#4467): a guarda vem antes da espera, e um
    // contexto sem contato não tem o que esperar — `postponeUntil` devolve null
    // e o execute o pula com `no_contact`. Sem ele, este caso mediria a guarda,
    // não a janela.
    const until = await executor.postponeUntil!(baseCtx({ context: { contact: CONTATO_QUE_PASSA } }), {
      channel_session_id: SESSION_ID,
      template: "x",
    });
    expect(until).not.toBeNull();
    const next = new Date(until!);
    expect(next.getHours()).toBe(7);
    expect(next.getDate()).toBe(18);
  });
});

describe("send_whatsapp_message — contato bloqueado (Task 11)", () => {
  it("5. contato bloqueado: skipped, zero mensagens inseridas", async () => {
    vi.setSystemTime(new Date("2026-07-17T10:00:00"));
    const before = rows(
      `select id from public.messages where contact_id = '${CONTACT_BLOCKED_ID}'`,
    ).length;
    const executor = getAction("send_whatsapp_message")!;
    const ctx = baseCtx({
      context: {
        contact: {
          id: CONTACT_BLOCKED_ID,
          is_blocked: true,
          phone_number: "+5511999990002",
          name: "Bloqueado",
        },
      },
    });
    const result = await executor.execute(ctx, {
      channel_session_id: SESSION_ID,
      template: "Oi {{contact.name}}",
    });

    expect(result.status).toBe("skipped");
    expect(result.detail?.reason).toBe("contact_blocked");
    const after = rows(
      `select id from public.messages where contact_id = '${CONTACT_BLOCKED_ID}'`,
    ).length;
    expect(after).toBe(before);
  });
});

/**
 * Gate fixo de RECUSA de consentimento — código, não `conditions` declarativas.
 *
 * O que ele bloqueia é a recusa REGISTRADA (`consent.marketing.declined_at`,
 * gravada pela ingestão do Respondi), e não a simples ausência de concessão.
 * A razão está medida no cabeçalho de `lib/automation/guarda-do-contato.ts`: o
 * DEFAULT da coluna `contacts.consent` já é `granted_at: null`, então todo
 * contato do produto nasce indistinguível de uma recusa — e nenhuma tela deste
 * produto concede consentimento. Um gate por ausência desligaria a automação de
 * WhatsApp de toda instalação que não usa o formulário do Respondi.
 */
describe("send_whatsapp_message — gate de recusa de consentimento (achado 2026-08-25)", () => {
  it("6. sem objeto consent (o contato nascido do default): PASSA do gate", async () => {
    vi.setSystemTime(new Date("2026-07-17T10:00:00"));
    const executor = getAction("send_whatsapp_message")!;
    const ctx = baseCtx({
      context: {
        contact: { id: CONTACT_ID, is_blocked: false, phone_number: "+5511999990001", name: "Ana" },
      },
    });
    const result = await executor.execute(ctx, {
      channel_session_id: SESSION_ID,
      template: "Oi {{contact.name}}",
    });

    // "Passa do gate" não é "entregou": este harness roda SEM WAHA de propósito
    // (caso 2 acima), e todo envio termina `postponed`/`waha_not_configured`.
    expect(result.status).not.toBe("skipped");
    expect(result.status).toBe("postponed");
    expect(result.detail?.reason).toBe("waha_not_configured");
  });

  it("6b. granted_at null explícito, SEM declined_at: PASSA — é o default da coluna", async () => {
    vi.setSystemTime(new Date("2026-07-17T10:00:00"));
    const executor = getAction("send_whatsapp_message")!;
    const ctx = baseCtx({
      context: {
        contact: {
          id: CONTACT_ID,
          is_blocked: false,
          phone_number: "+5511999990001",
          name: "Ana",
          consent: { marketing: { granted_at: null, source: null, version: null } },
        },
      },
    });
    const result = await executor.execute(ctx, {
      channel_session_id: SESSION_ID,
      template: "Oi {{contact.name}}",
    });

    expect(result.status).toBe("postponed");
    expect(result.detail?.reason).toBe("waha_not_configured");
  });

  it("7. recusa registrada (declined_at): skipped consent_declined, zero mensagens", async () => {
    vi.setSystemTime(new Date("2026-07-17T10:00:00"));
    const before = rows(`select id from public.messages where contact_id = '${CONTACT_ID}'`).length;
    const executor = getAction("send_whatsapp_message")!;
    const ctx = baseCtx({
      context: {
        contact: {
          id: CONTACT_ID,
          is_blocked: false,
          phone_number: "+5511999990001",
          name: "Ana",
          consent: {
            marketing: {
              granted_at: null,
              declined_at: "2026-07-10T00:00:00Z",
              source: "webhook:respondi",
              version: null,
            },
          },
        },
      },
    });
    const result = await executor.execute(ctx, {
      channel_session_id: SESSION_ID,
      template: "Oi {{contact.name}}",
    });

    expect(result.status).toBe("skipped");
    expect(result.detail?.reason).toBe("consent_declined");
    const after = rows(`select id from public.messages where contact_id = '${CONTACT_ID}'`).length;
    expect(after).toBe(before);
  });

  it("8. consentimento concedido: passa do gate", async () => {
    vi.setSystemTime(new Date("2026-07-17T10:00:00"));
    const executor = getAction("send_whatsapp_message")!;
    const ctx = baseCtx({
      context: {
        contact: {
          id: CONTACT_ID,
          is_blocked: false,
          phone_number: "+5511999990001",
          name: "Ana",
          consent: {
            marketing: {
              granted_at: "2026-08-01T00:00:00Z",
              source: "webhook:respondi",
              version: "9FiY9mrO",
            },
          },
        },
      },
    });
    const result = await executor.execute(ctx, {
      channel_session_id: SESSION_ID,
      template: "Oi {{contact.name}}",
    });

    // Este caso não prova entrega — prova só que o gate deixou passar. Escrito
    // como `toBe("success")` antes de o arquivo ter rodado contra banco real:
    // a asserção nunca foi exercitada e congelava um desfecho impossível neste
    // harness.
    expect(result.status).toBe("postponed");
    expect(result.detail?.reason).toBe("waha_not_configured");
  });
});

/**
 * #2326 — a ação de WhatsApp disparada por `contact.birthday` ou por um dos
 * seis `appointment.*` nunca enviava: o evento não ganhava `service_origin` no
 * carimbo do servidor (`emit_event`) e `fn_service_event_origin` recusava o tipo
 * com `service_event_origin_unsupported` (40001), que `serviceForEvent` engole
 * como origem obsoleta — o run terminava `failed` com `service_boundary_stale`.
 *
 * As duas pontas leem agora a mesma tabela `(tipo, entidade) → contato`
 * (`fn_service_event_contact`), e estes dois casos provam os dois caminhos: o
 * aniversário dispara a AÇÃO inteira e os seis `appointment.*` resolvem a
 * FRONTEIRA. Sem o conserto da 0551, os dois reprovam — o primeiro com
 * `failed`/`service_boundary_stale` e o segundo com
 * `service_event_origin_unsupported`.
 */
describe("send_whatsapp_message — gatilhos de aniversário e de agenda (#2326)", () => {
  it("9. contact.birthday sem origem: emit_event carimba e a ação envia (não morre em service_boundary_stale)", async () => {
    // 13:00Z = 10:00 em São Paulo: dentro da janela do canal.
    vi.setSystemTime(new Date("2026-07-17T13:00:00Z"));
    await ensureConversation(admin, GOV_ORG, CONTACT_ID, SESSION_ID);

    const eventoId = emitirSemOrigem("contact.birthday", "contact", CONTACT_ID, {
      local_date: "2026-07-17",
    });

    const executor = getAction("send_whatsapp_message")!;
    const result = await executor.execute(
      baseCtx({
        event: { id: eventoId } as unknown as EventRow,
        context: {
          contact: {
            id: CONTACT_ID,
            is_blocked: false,
            phone_number: "+5511999990001",
            name: "Ana",
          },
        },
      }),
      { channel_session_id: SESSION_ID, template: "Feliz aniversário, {{contact.name}}!" },
    );

    // O desfecho do defeito era `failed` com `service_boundary_stale`.
    expect(result.status).toBe("postponed");
    expect(result.detail?.reason).toBe("waha_not_configured");
    const mensagemId = String(result.detail?.message_id);
    expect(mensagemId).toBeTruthy();
    const encontradas = rows(
      `select body, direction, contact_id from public.messages where id = '${mensagemId}'`,
    );
    expect(encontradas.length).toBe(1);
    expect(encontradas[0]!.body).toBe("Feliz aniversário, Ana!");
    expect(encontradas[0]!.direction).toBe("outbound");
    expect(encontradas[0]!.contact_id).toBe(CONTACT_ID);
  });

  it("10. os seis appointment.* resolvem a fronteira de origem (sem service_event_origin_unsupported)", async () => {
    vi.setSystemTime(new Date("2026-07-17T13:00:00Z"));
    await ensureConversation(admin, GOV_ORG, CONTACT_ID, SESSION_ID);
    const compromissoId = "44444444-5555-4000-8000-000000000001";
    sql(`
      insert into public.calendar_appointments (id, organization_id, contact_id, title, starts_at, ends_at)
        values ('${compromissoId}', '${GOV_ORG}', '${CONTACT_ID}', 'Compromisso T11',
                now() + interval '30 days', now() + interval '30 days 1 hour')
        on conflict (id) do nothing;
    `);

    for (const tipo of [
      "created",
      "confirmed",
      "rescheduled",
      "cancelled",
      "completed",
      "no_show",
    ]) {
      const eventoId = emitirSemOrigem(
        `appointment.${tipo}`,
        "calendar_appointment",
        compromissoId,
        { appointment_id: compromissoId },
      );
      const fronteira = JSON.parse(
        sql(
          `select public.fn_service_event_origin(${sqlString(GOV_ORG)}::uuid, ${sqlString(
            eventoId,
          )}::uuid, ${sqlString(CONTACT_ID)}::uuid, ${sqlString(SESSION_ID)}::uuid);`,
        ),
      ) as { conversation_id?: string };
      expect(fronteira.conversation_id, `appointment.${tipo} não resolveu a conversa`).toBeTruthy();
    }
  });
});

/**
 * #3286 — a ação de WhatsApp disparada pelo gatilho de DATA DO FUNIL
 * (`lead.date_field_due`, entidade `crm_lead`) nunca enviava, e é o MESMO
 * defeito do #2326 num tipo que ficou de fora do conserto da 0551: o evento
 * nasce pelo cron `app/api/v1/cron/lead-date-field-due` sem `service_origin`
 * (correto — origem é campo do servidor), e o par `(tipo, entidade)` não estava
 * na tabela que as duas pontas leem (`fn_service_event_contact`). O evento
 * nascia sem carimbo E `fn_service_event_origin` recusava o tipo com
 * `service_event_origin_unsupported` (40001) — que `serviceForEvent` engole
 * como origem obsoleta —, então o run terminava `failed` com
 * `service_boundary_stale`.
 *
 * O caso 11 exercita a AÇÃO inteira (carimbo + `serviceForAutomation` +
 * `sendMessageHandler`); o 12 mede a tabela de pares direto, e é ele quem prova
 * que o par novo entrou SEM afrouxar os que já funcionavam (`contact.birthday`,
 * `contact.tag_added`, `appointment.created`) nem os desconhecidos.
 *
 * Sem a linha da migration 0743, o caso 11 termina `failed` e o 12 acusa
 * `suportado=false` no par novo.
 */
describe("send_whatsapp_message — gatilho de data do funil (#3286)", () => {
  // Namespace próprio (44444444-), ao lado do que o arquivo já usa.
  const PIPELINE_ID = "44444444-8888-4000-8000-000000000001";
  const STAGE_ID = "44444444-8888-4000-8000-000000000002";
  const LEAD_ID = "44444444-8888-4000-8000-000000000003";
  const COMPROMISSO_ID = "44444444-5555-4000-8000-000000000003";
  /**
   * Contato PRÓPRIO desta fatia, de propósito: o caso 10 semeia um compromisso
   * ATIVO para o contato do arquivo, e um compromisso ativo faz a proteção da
   * agenda adiar a cobrança (`AgendaDeferredError`) — o que mascararia a medida
   * (o desfecho seria `failed` por outro motivo). O contato desta fatia não tem
   * compromisso ativo nenhum, então o que o caso 11 mede é a fronteira de
   * SERVIÇO, que é o defeito da issue.
   */
  const CONTACT_T11 = "44444444-9999-4000-8000-000000000001";

  /** Semeia o contato, o funil + negócio e o compromisso usado como par de controle. */
  function semearNegocio(): void {
    sql(`
      insert into public.contacts (id, organization_id, display_name, name, phone_number, is_blocked)
        values ('${CONTACT_T11}', '${GOV_ORG}', 'Contato T11 (data do funil)', 'Ana', '+5511977770001', false)
        on conflict (id) do nothing;
      insert into public.crm_pipelines (id, organization_id, name, slug)
        values ('${PIPELINE_ID}', '${GOV_ORG}', 'Funil T11', 'funil-t11')
        on conflict (id) do nothing;
      insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
        values ('${STAGE_ID}', '${GOV_ORG}', '${PIPELINE_ID}', 'Véspera do embarque', 'vespera-t11', 1000)
        on conflict (id) do nothing;
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, custom_fields)
        values ('${LEAD_ID}', '${GOV_ORG}', '${PIPELINE_ID}', '${STAGE_ID}', '${CONTACT_T11}', 'Negócio T11', '{"data_inicio":"2026-07-18"}'::jsonb)
        on conflict (id) do nothing;
      -- Compromisso do contato do ARQUIVO (não do contato desta fatia): serve de
      -- par calendar_appointment para o caso 12 sem entrar na proteção da agenda
      -- do contato medido no caso 11.
      insert into public.calendar_appointments (id, organization_id, contact_id, title, starts_at, ends_at)
        values ('${COMPROMISSO_ID}', '${GOV_ORG}', '${CONTACT_ID}', 'Compromisso T11 (controle)',
                now() + interval '30 days', now() + interval '30 days 1 hour')
        on conflict (id) do nothing;
    `);
  }

  /** `(tipo, entidade) → contato` como o banco resolve — a MESMA tabela das duas pontas. */
  function par(
    tipo: string,
    kind: string,
    id: string,
  ): { suportado: boolean; contact_id: string | null } {
    return rows(
      `select suportado, contact_id from public.fn_service_event_contact(
         '${GOV_ORG}'::uuid, ${sqlString(tipo)}, ${sqlString(kind)}, ${sqlString(id)}::uuid)`,
    )[0] as { suportado: boolean; contact_id: string | null };
  }

  it("11. lead.date_field_due sem origem: emit_event carimba e a ação envia (não morre em service_boundary_stale)", async () => {
    // 13:00Z = 10:00 em São Paulo: dentro da janela do canal.
    vi.setSystemTime(new Date("2026-07-17T13:00:00Z"));
    semearNegocio();
    await ensureConversation(admin, GOV_ORG, CONTACT_T11, SESSION_ID);

    // O cron emite SEM `service_origin` — o carimbo é responsabilidade do servidor.
    const eventoId = emitirSemOrigem("lead.date_field_due", "crm_lead", LEAD_ID, {
      rule_id: RULE_ID,
      pipeline_id: PIPELINE_ID,
      campo: "data_inicio",
      dias: 1,
      local_date: new Date("2026-07-17T13:00:00Z").toISOString().slice(0, 10),
      date: "2026-07-18",
    });

    // O carimbo resolveu o par novo: o evento nasce COM origem.
    const carimbo = rows(
      `select payload->'service_origin'->>'kind' as kind from public.event_log where id = '${eventoId}'`,
    );
    expect(carimbo[0]?.kind, "o emit_event não carimbou o par novo").toBe("command");

    const executor = getAction("send_whatsapp_message")!;
    const result = await executor.execute(
      baseCtx({
        event: { id: eventoId } as unknown as EventRow,
        context: {
          contact: {
            id: CONTACT_T11,
            is_blocked: false,
            phone_number: "+5511977770001",
            name: "Ana",
          },
        },
      }),
      { channel_session_id: SESSION_ID, template: "Falta 1 dia, {{contact.name}}!" },
    );

    // O desfecho do defeito era `failed` com `service_boundary_stale`.
    expect(result.status, JSON.stringify(result)).toBe("postponed");
    expect(result.detail?.reason).toBe("waha_not_configured");
    const mensagemId = String(result.detail?.message_id);
    expect(mensagemId).toBeTruthy();
    const encontradas = rows(
      `select body, direction, contact_id from public.messages where id = '${mensagemId}'`,
    );
    expect(encontradas.length).toBe(1);
    expect(encontradas[0]!.body).toBe("Falta 1 dia, Ana!");
    expect(encontradas[0]!.direction).toBe("outbound");
    expect(encontradas[0]!.contact_id).toBe(CONTACT_T11);
  });

  it("12. o par (tipo, entidade) reconhece o novo e mantém os antigos — desconhecido segue recusado", () => {
    semearNegocio();

    // O NOVO: o gatilho de data do funil, entidade crm_lead.
    expect(par("lead.date_field_due", "crm_lead", LEAD_ID)).toMatchObject({
      suportado: true,
      contact_id: CONTACT_T11,
    });

    // Os que já funcionavam seguem reconhecidos (nenhum foi afrouxado nem perdido).
    expect(par("contact.birthday", "contact", CONTACT_T11)).toMatchObject({
      suportado: true,
      contact_id: CONTACT_T11,
    });
    expect(par("contact.tag_added", "contact", CONTACT_T11)).toMatchObject({
      suportado: true,
      contact_id: CONTACT_T11,
    });
    expect(par("appointment.created", "calendar_appointment", COMPROMISSO_ID)).toMatchObject({
      suportado: true,
      contact_id: CONTACT_ID,
    });
    expect(par("lead.created", "crm_lead", LEAD_ID)).toMatchObject({
      suportado: true,
      contact_id: CONTACT_T11,
    });

    // E o reconhecimento NÃO foi afrouxado: tipo desconhecido e `entity_kind`
    // incompatível continuam recusados (o ramo `else` da função).
    expect(par("lead.date_field_due", "contact", CONTACT_T11).suportado).toBe(false);
    expect(par("lead.silent_for", "crm_lead", LEAD_ID).suportado).toBe(false);
  });
});

/**
 * #4018 — a ação de WhatsApp disparada pelo gatilho "lead parado N dias na
 * mesma etapa" (`lead.stage_stale`, entidade `crm_lead`). É a MESMA classe do
 * #3286, e a migration 0743 deixou este tipo nomeado como pendente: o evento
 * nasce pela varredura `app/api/v1/cron/lead-time-triggers` sem
 * `service_origin` (correto — origem é campo do servidor) e o par
 * `(tipo, entidade)` não estava na tabela que as duas pontas leem
 * (`fn_service_event_contact`). O run terminava `partial`, com a ação de envio
 * em `failed`/`service_boundary_stale`.
 *
 * O caso 13 exercita a AÇÃO inteira (carimbo + `serviceForAutomation` +
 * `sendMessageHandler`) — é o desfecho que a issue mede em Atividade. Sem a
 * linha da 9206, ele termina `failed` com `service_boundary_stale`.
 *
 * ⚠️ O AGRAVANTE que a issue aponta fica FORA desta onda, de propósito: o laço
 * de ações do motor (`lib/automation/engine.ts:740-777`) faz `continue` depois
 * de uma ação falhar, então o `add_tag` que vem depois do envio marca o contato
 * como se a mensagem tivesse ido. Isso é decisão de desenho separada e este
 * caso NÃO a exercita.
 */
describe("send_whatsapp_message — gatilho de etapa parada (#4018)", () => {
  const PIPELINE_4018 = "44444444-bbbb-4000-8000-000000000001";
  const STAGE_4018 = "44444444-bbbb-4000-8000-000000000002";
  const LEAD_4018 = "44444444-bbbb-4000-8000-000000000003";
  /** Contato PRÓPRIO: sem compromisso ativo, para a proteção da agenda não mascarar a medida. */
  const CONTACT_4018 = "44444444-cccc-4000-8000-000000000001";

  function semearNegocioParado(): void {
    sql(`
      insert into public.contacts (id, organization_id, display_name, name, phone_number, is_blocked)
        values ('${CONTACT_4018}', '${GOV_ORG}', 'Contato #4018 (etapa parada)', 'Ana', '+5511955550123', false)
        on conflict (id) do nothing;
      insert into public.crm_pipelines (id, organization_id, name, slug)
        values ('${PIPELINE_4018}', '${GOV_ORG}', 'Funil #4018', 'funil-4018')
        on conflict (id) do nothing;
      insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
        values ('${STAGE_4018}', '${GOV_ORG}', '${PIPELINE_4018}', 'Parado há 3 dias', 'parado-4018', 1000)
        on conflict (id) do nothing;
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title)
        values ('${LEAD_4018}', '${GOV_ORG}', '${PIPELINE_4018}', '${STAGE_4018}', '${CONTACT_4018}', 'Negócio #4018')
        on conflict (id) do nothing;
    `);
  }

  it("13. lead.stage_stale sem origem: emit_event carimba e a ação envia (não morre em service_boundary_stale)", async () => {
    // 13:00Z = 10:00 em São Paulo: dentro da janela do canal.
    vi.setSystemTime(new Date("2026-07-17T13:00:00Z"));
    semearNegocioParado();
    const conversa = await ensureConversation(admin, GOV_ORG, CONTACT_4018, SESSION_ID);

    // A varredura emite SEM `service_origin` — o carimbo é do servidor.
    const eventoId = emitirSemOrigem("lead.stage_stale", "crm_lead", LEAD_4018, {
      rule_id: RULE_ID,
      dias: 3,
      ancora: new Date("2026-07-14T13:00:00Z").toISOString(),
      etapa_desde: new Date("2026-07-14T13:00:00Z").toISOString(),
    });

    const executor = getAction("send_whatsapp_message")!;
    const result = await executor.execute(
      baseCtx({
        event: { id: eventoId } as unknown as EventRow,
        context: {
          contact: {
            id: CONTACT_4018,
            is_blocked: false,
            phone_number: "+5511955550123",
            name: "Ana",
          },
        },
      }),
      { channel_session_id: SESSION_ID, template: "Seu negócio está parado há 3 dias, {{contact.name}}!" },
    );

    // O desfecho do defeito era `failed` com `service_boundary_stale`.
    expect(result.status, JSON.stringify(result)).not.toBe("failed");
    expect(result.detail?.reason).toBe("waha_not_configured");

    // O carimbo GRAVADO (valor, não existência).
    const carimbo = rows(
      `select payload->'service_origin'->>'kind' as kind,
              payload->'service_origin'->'observed'->>'contact_id' as contact_id,
              payload->'service_origin'->'observed'->>'default_session_id' as session_id
         from public.event_log where id = '${eventoId}'`,
    )[0] as { kind: string; contact_id: string; session_id: string };
    expect(carimbo?.kind, "o emit_event não carimbou o par novo").toBe("command");
    expect(carimbo?.contact_id).toBe(CONTACT_4018);
    expect(carimbo?.session_id).toBe(SESSION_ID);
    // O carimbo aponta a conversa que a ação vai usar.
    expect(
      rows(
        `select 1 from public.event_log e
          where e.id = '${eventoId}'
            and e.payload->'service_origin'->'observed'->'destinations' @> jsonb_build_array(
              jsonb_build_object('channel_session_id', '${SESSION_ID}',
                'observed', jsonb_build_object('conversation_id', '${conversa}')))`,
      ).length,
      "o carimbo não aponta a conversa do contato",
    ).toBe(1);

    const mensagemId = String(result.detail?.message_id);
    expect(mensagemId).toBeTruthy();
    const encontradas = rows(
      `select body, direction, contact_id from public.messages where id = '${mensagemId}'`,
    );
    expect(encontradas.length).toBe(1);
    expect(encontradas[0]!.direction).toBe("outbound");
    expect(encontradas[0]!.contact_id).toBe(CONTACT_4018);
  });
});

/**
 * A ação de WhatsApp disparada pelo gatilho "quando o cliente responder a nota
 * de 1 a 5" (`satisfaction.rated`, entidade `contact`). O produto emite o fato
 * pelo servidor (`lib/atendimento/satisfacao.ts`), com a chave de serviço e
 * sem `service_origin` — origem é campo do servidor. O par `(tipo, entidade)`
 * não estava na tabela que as duas pontas leem (`fn_service_event_contact`):
 * sem ele o `emit_event` não carimba a origem, `fn_service_event_origin` recusa
 * com `PT409` e a ação termina `failed` com `service_boundary_stale`.
 *
 * O caso 14 exercita a AÇÃO inteira (carimbo + `serviceForAutomation` +
 * `sendMessageHandler`). Sem a migration 9642, ele termina `failed`. Os dois
 * CONTROLES provam que o `else` não foi afrouxado: a entidade errada e um tipo
 * vizinho desconhecido seguem recusados.
 */
describe("send_whatsapp_message — gatilho de nota recebida (satisfaction.rated)", () => {
  /** Contato PRÓPRIO: sem compromisso ativo, para a proteção da agenda não mascarar a medida. */
  const CONTACT_NOTA = "44444444-dddd-4000-8000-000000000001";
  const PEDIDO_NOTA = "44444444-dddd-4000-8000-000000000002";

  function semearContatoDaNota(): void {
    sql(`
      insert into public.contacts (id, organization_id, display_name, name, phone_number, is_blocked)
        values ('${CONTACT_NOTA}', '${GOV_ORG}', 'Contato da nota recebida', 'Ana', '+5511944440142', false)
        on conflict (id) do nothing;
    `);
  }

  function par(
    tipo: string,
    kind: string,
    id: string,
  ): { suportado: boolean; contact_id: string | null } {
    return rows(
      `select suportado, contact_id from public.fn_service_event_contact(
         '${GOV_ORG}'::uuid, ${sqlString(tipo)}, ${sqlString(kind)}, ${sqlString(id)}::uuid)`,
    )[0] as { suportado: boolean; contact_id: string | null };
  }

  it("14. satisfaction.rated sem origem: emit_event carimba e a ação envia (não morre em service_boundary_stale)", async () => {
    // 13:00Z = 10:00 em São Paulo: dentro da janela do canal.
    vi.setSystemTime(new Date("2026-07-17T13:00:00Z"));
    semearContatoDaNota();
    const conversa = await ensureConversation(admin, GOV_ORG, CONTACT_NOTA, SESSION_ID);

    // Como o produto emite: servidor, entidade contato, sem `service_origin`.
    const eventoId = emitirSemOrigem("satisfaction.rated", "contact", CONTACT_NOTA, {
      nota: 5,
      conversa_id: conversa,
      pedido_id: PEDIDO_NOTA,
    });

    const executor = getAction("send_whatsapp_message")!;
    const result = await executor.execute(
      baseCtx({
        event: { id: eventoId } as unknown as EventRow,
        context: {
          contact: {
            id: CONTACT_NOTA,
            is_blocked: false,
            phone_number: "+5511944440142",
            name: "Ana",
          },
        },
      }),
      { channel_session_id: SESSION_ID, template: "Obrigado pela nota, {{contact.name}}!" },
    );

    // O desfecho do defeito era `failed` com `service_boundary_stale`.
    expect(result.status, JSON.stringify(result)).not.toBe("failed");
    expect(result.detail?.reason).toBe("waha_not_configured");

    // O carimbo GRAVADO (valor, não existência).
    const carimbo = rows(
      `select payload->'service_origin'->>'kind' as kind,
              payload->'service_origin'->'observed'->>'contact_id' as contact_id,
              payload->'service_origin'->'observed'->>'default_session_id' as session_id
         from public.event_log where id = '${eventoId}'`,
    )[0] as { kind: string; contact_id: string; session_id: string };
    expect(carimbo?.kind, "o emit_event não carimbou o par novo").toBe("command");
    expect(carimbo?.contact_id).toBe(CONTACT_NOTA);
    expect(carimbo?.session_id).toBe(SESSION_ID);
    // O carimbo aponta a conversa que a ação vai usar.
    expect(
      rows(
        `select 1 from public.event_log e
          where e.id = '${eventoId}'
            and e.payload->'service_origin'->'observed'->'destinations' @> jsonb_build_array(
              jsonb_build_object('channel_session_id', '${SESSION_ID}',
                'observed', jsonb_build_object('conversation_id', '${conversa}')))`,
      ).length,
      "o carimbo não aponta a conversa do contato",
    ).toBe(1);

    const mensagemId = String(result.detail?.message_id);
    expect(mensagemId).toBeTruthy();
    const encontradas = rows(
      `select body, direction, contact_id from public.messages where id = '${mensagemId}'`,
    );
    expect(encontradas.length).toBe(1);
    expect(encontradas[0]!.body).toBe("Obrigado pela nota, Ana!");
    expect(encontradas[0]!.direction).toBe("outbound");
    expect(encontradas[0]!.contact_id).toBe(CONTACT_NOTA);

    // O par novo resolve o PRÓPRIO contato.
    expect(par("satisfaction.rated", "contact", CONTACT_NOTA)).toMatchObject({
      suportado: true,
      contact_id: CONTACT_NOTA,
    });
    // CONTROLES: o `else` não foi afrouxado.
    // (a) o mesmo tipo com a entidade errada segue recusado;
    expect(par("satisfaction.rated", "crm_lead", CONTACT_NOTA).suportado).toBe(false);
    // (b) um tipo vizinho desconhecido, com a entidade certa, segue recusado.
    expect(par("satisfaction.answered", "contact", CONTACT_NOTA).suportado).toBe(false);
  });
});

/**
 * #5354 — a ação de WhatsApp disparada pelo gatilho "a faixa da nota de chance
 * de compra mudou" (`lead.score_band_changed`, entidade `crm_lead`). O evento é
 * emitido pelo próprio escritor da nota (`lib/leads/score-writer.ts`) com
 * `entity_kind='crm_lead'` e SEM `service_origin` — pela razão certa: origem é
 * campo do SERVIDOR. O par `(lead.score_band_changed, crm_lead)` não estava na
 * tabela que as duas pontas leem (`fn_service_event_contact`), e o escritor
 * usava `insert into event_log` direto (que pula o carimbo mesmo com o par).
 *
 * O caso 15 exercita o caminho INTEIRO: `recalculaScoreDoLead` grava uma faixa
 * nova, `emit_event` carimba a origem pelo par novo, `serviceForAutomation`
 * resolve e `sendMessageHandler` envia. Sem a migration 9744 ou voltando ao
 * insert direto, o run termina `failed`/`service_boundary_stale`.
 */
describe("send_whatsapp_message — gatilho da faixa da nota (#5354)", () => {
  const CONTACT_BANDA = "44444444-eeee-4000-8000-000000000001";
  const LEAD_BANDA = "44444444-eeee-4000-8000-000000000002";
  const PORTA = process.env.TEST_DB_PORT ?? "54329";
  let pool: pg.Pool;

  function par(
    tipo: string,
    kind: string,
    id: string,
  ): { suportado: boolean; contact_id: string | null } {
    return rows(
      `select suportado, contact_id from public.fn_service_event_contact(
         '${GOV_ORG}'::uuid, ${sqlString(tipo)}, ${sqlString(kind)}, ${sqlString(id)}::uuid)`,
    )[0] as { suportado: boolean; contact_id: string | null };
  }

  beforeAll(async () => {
    seedGov();
    sql(`
      insert into public.contacts (id, organization_id, display_name, name, phone_number, is_blocked)
        values ('${CONTACT_BANDA}', '${GOV_ORG}', 'Contato da faixa da nota', 'Ana', '+5511999990199', false)
        on conflict (id) do nothing;
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status)
        values ('${LEAD_BANDA}', '${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', '${CONTACT_BANDA}', 'Negócio da faixa', 'open')
        on conflict (id) do nothing;
      insert into public.lead_state (organization_id, contact_id, qualification) values
        ('${GOV_ORG}', '${CONTACT_BANDA}', '{"budget":"10k","authority":"dono","need":"sim","timeline":"mes"}'::jsonb)
        on conflict (organization_id, contact_id) do update set qualification = excluded.qualification;
      insert into public.lead_checkpoints (organization_id, contact_id, commitments, objections)
        select '${GOV_ORG}', '${CONTACT_BANDA}', '["ligar terca","mandar proposta"]'::jsonb, '[]'::jsonb
         where not exists (select 1 from public.lead_checkpoints
                            where organization_id = '${GOV_ORG}' and contact_id = '${CONTACT_BANDA}');
    `);
    pool = new pg.Pool({
      connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORTA}/postgres`,
      max: 2,
    });
    // Controle positivo do instrumento: o pool tem de estar no MESMO banco que
    // o helper psql, senão tudo passaria medindo outro banco.
    const { rows: confere } = await pool.query<{ n: string }>(
      `select count(*)::text as n from public.crm_leads where id = $1`,
      [LEAD_BANDA],
    );
    if (confere[0]?.n !== "1") {
      throw new Error(`o pool não está no mesmo banco que o helper psql (porta ${PORTA})`);
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  it("15. lead.score_band_changed emitido pelo escritor: emit_event carimba e a ação envia (não morre em service_boundary_stale)", async () => {
    vi.setSystemTime(new Date("2026-07-17T13:00:00Z"));
    const conversa = await ensureConversation(admin, GOV_ORG, CONTACT_BANDA, SESSION_ID);

    // Primeira nota: nasce com uma faixa. O valor importa só para forçar a
    // mudança na chamada seguinte.
    const primeira = await recalculaScoreDoLead(pool, GOV_ORG, LEAD_BANDA);
    expect(primeira.gravou, `o escritor recusou: ${primeira.motivo ?? "sem motivo"}`).toBe(true);
    const faixaAtual = rows(
      `select ai_probability_band as banda from public.crm_lead_scores where lead_id = '${LEAD_BANDA}'`,
    )[0]!.banda as string;
    expect(["frio", "morno", "quente"]).toContain(faixaAtual);

    // Força a faixa gravada para outra: o próximo recálculo É uma mudança. A
    // nota acompanha a faixa forçada porque `crm_lead_scores_band_coherence`
    // exige que as duas digam a mesma coisa.
    const faixaAnterior = faixaAtual === "quente" ? "frio" : "quente";
    const notaForcada = faixaAnterior === "frio" ? 20 : 90;
    sql(
      `update public.crm_lead_scores
          set ai_probability = ${notaForcada}, ai_probability_band = '${faixaAnterior}'
        where lead_id = '${LEAD_BANDA}';`,
    );
    const antes = rows(
      `select id from public.event_log
        where organization_id = '${GOV_ORG}' and event_type = 'lead.score_band_changed'
          and entity_id = '${LEAD_BANDA}'`,
    );

    const segunda = await recalculaScoreDoLead(pool, GOV_ORG, LEAD_BANDA);
    expect(segunda.gravou).toBe(true);

    const depois = rows(
      `select id, payload from public.event_log
        where organization_id = '${GOV_ORG}' and event_type = 'lead.score_band_changed'
          and entity_id = '${LEAD_BANDA}'`,
    );
    const novos = depois.filter((e) => !antes.some((a) => a.id === e.id));
    expect(novos, "o escritor não emitiu o evento da mudança de faixa").toHaveLength(1);
    const eventoId = String(novos[0]!.id);
    const payload = novos[0]!.payload as Record<string, unknown>;
    expect(payload.band_anterior).toBe(faixaAnterior);
    expect(payload.band_nova).toBe(faixaAtual);

    // O par novo entrou na tabela única — é dele que o carimbo e a resolução vivem.
    expect(
      par("lead.score_band_changed", "crm_lead", LEAD_BANDA),
      "o par novo não foi reconhecido",
    ).toEqual({
      suportado: true,
      contact_id: CONTACT_BANDA,
    });

    const executor = getAction("send_whatsapp_message")!;
    const result = await executor.execute(
      baseCtx({
        event: { id: eventoId } as unknown as EventRow,
        context: {
          contact: {
            id: CONTACT_BANDA,
            is_blocked: false,
            phone_number: "+5511999990199",
            name: "Ana",
          },
        },
      }),
      { channel_session_id: SESSION_ID, template: "A nota esquentou, {{contact.name}}!" },
    );

    // O desfecho do defeito era `failed` com `service_boundary_stale`.
    expect(result.status, JSON.stringify(result)).not.toBe("failed");
    expect(result.detail?.reason).toBe("waha_not_configured");

    const carimbo = rows(
      `select payload->'service_origin'->>'kind' as kind,
              payload->'service_origin'->'observed'->>'contact_id' as contact_id
         from public.event_log where id = '${eventoId}'`,
    )[0] as { kind: string; contact_id: string } | undefined;
    expect(carimbo?.kind, "o emit_event não carimbou o par novo").toBe("command");
    expect(carimbo?.contact_id).toBe(CONTACT_BANDA);

    // A outra ponta — a resolução — aceita o evento em vez de recusar com PT409.
    const fronteira = JSON.parse(
      lastLine(
        sql(
          `select public.fn_service_event_origin('${GOV_ORG}'::uuid,'${eventoId}'::uuid,'${CONTACT_BANDA}'::uuid,null);`,
        ),
      ),
    ) as { conversation_id?: string };
    expect(fronteira.conversation_id).toBe(conversa);

    const mensagemId = String(result.detail?.message_id);
    expect(mensagemId).toBeTruthy();
    const encontradas = rows(
      `select body, direction, contact_id from public.messages where id = '${mensagemId}'`,
    );
    expect(encontradas).toHaveLength(1);
    expect(encontradas[0]!.body).toBe("A nota esquentou, Ana!");
    expect(encontradas[0]!.direction).toBe("outbound");
    expect(encontradas[0]!.contact_id).toBe(CONTACT_BANDA);
  });

  it("15b. CONTROLE: lead.score_band_changed é reservado ao servidor — viewer não emite", () => {
    let erro: string | null = null;
    try {
      sql(`
        begin;
        set local role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${GOV_VIEWER}"}', true) is not null;
        select public.emit_event('lead.score_band_changed', 'crm_lead', '${LEAD_BANDA}'::uuid,
          '{}'::jsonb, '{}'::jsonb, '${GOV_ORG}'::uuid);
        rollback;`);
    } catch (err) {
      erro = motivoDoErro(err);
    }
    expect(erro, "um viewer emitiu lead.score_band_changed SEM erro").not.toBeNull();
    expect(erro).toContain("reserved_message_received");
  });
});
