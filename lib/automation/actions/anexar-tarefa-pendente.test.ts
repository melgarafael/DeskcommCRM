import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Db, Parametros } from "@/lib/db";
import type { ActionCtx } from "@/lib/automation/types";

// O banco é injetado pela porta: o teste vê o SQL e os PARÂMETROS que a regra
// manda, em vez de imitar o SDK que não existe mais (#3715).
const ambiente = vi.hoisted(() => ({
  banco: null as unknown,
  pool: null as unknown,
}));

vi.mock("@/lib/db", () => ({ portaDaAplicacao: () => ambiente.banco }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({
  getRequestPool: vi.fn(() => ambiente.pool),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
// Push de verdade gravaria em `web_push_subscriptions` no meio do teste.
vi.mock("@/lib/notifications/web_push", () => ({
  enviarPushAoUsuario: vi.fn(async () => undefined),
}));

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { audit } from "@/lib/audit";
import { getAction } from "@/lib/automation/actions";
import { criarTarefaInterna } from "@/lib/tarefas/criar-tarefa";
import "@/lib/automation/actions/create-task";

const ORG = "aaaaaaaa-0000-4000-8000-00000000000a";
const LEAD = "bbbbbbbb-0000-4000-8000-00000000000b";
const DONO = "99999999-0000-4000-8000-000000000009";
const PENDENTE = "dddddddd-0000-4000-8000-00000000000d";
const NOVA = "eeeeeeee-0000-4000-8000-00000000000e";

type Via = "porta" | "transacao";
type Escrita = { sql: string; parametros: readonly unknown[]; via: Via };

class BancoFalso implements Db {
  readonly escritas: Escrita[] = [];
  readonly liberacoes: Array<Error | undefined> = [];
  conexoes = 0;

  constructor(private readonly pendente: { id: string; assigned_to: string | null } | null = null) {}

  /** Resposta crua de cada SQL, usada tanto pela porta quanto pelo cliente da transação. */
  responder(sql: string, _parametros: readonly unknown[]): unknown[] {
    if (/^\s*insert into crm_tasks/im.test(sql)) return [{ id: NOVA }];
    if (sql.includes("from crm_leads")) {
      return [
        {
          id: LEAD,
          title: "Revisar proposta",
          contact_id: null,
          owner_user_id: DONO,
        },
      ];
    }
    if (sql.includes("from contacts")) return [];
    if (/^\s*select[\s\S]*from crm_tasks/im.test(sql)) return this.pendente ? [this.pendente] : [];
    return [];
  }

  async query<T>(sql: string, parametros: readonly unknown[] = []): Promise<T[]> {
    this.escritas.push({ sql, parametros, via: "porta" });
    return this.responder(sql, parametros) as T[];
  }

  async queryOne<T>(sql: string, parametros: readonly unknown[] = []): Promise<T | null> {
    this.escritas.push({ sql, parametros, via: "porta" });
    return (this.responder(sql, parametros)[0] ?? null) as T | null;
  }

  /** O UPDATE que anexa texto à tarefa existente. */
  anexos(): Escrita[] {
    return this.escritas.filter((e) => /^\s*update crm_tasks/im.test(e.sql));
  }

  /** Os INSERTs de tarefa nova. */
  criadas(): Escrita[] {
    return this.escritas.filter((e) => /^\s*insert into crm_tasks/im.test(e.sql));
  }

  /** Os SELECTs de tarefa pendente. */
  procuras(): Escrita[] {
    return this.escritas.filter((e) => /^\s*select[\s\S]*from crm_tasks/im.test(e.sql));
  }

  /** As queries que rodaram no cliente da transação, em ordem. */
  transacao(): Escrita[] {
    return this.escritas.filter((e) => e.via === "transacao");
  }

  atividades(): readonly Parametros[] {
    return this.escritas
      .filter((e) => e.sql.includes("crm_lead_activities"))
      .map((e) => e.parametros);
  }
}

class ClienteFalso {
  constructor(private readonly banco: BancoFalso) {}

  async query<T>(sql: string, parametros: readonly unknown[] = []): Promise<{ rows: T[] }> {
    this.banco.escritas.push({ sql, parametros, via: "transacao" });
    if (/^\s*(begin|commit|rollback)\b/i.test(sql) || sql.includes("pg_advisory_xact_lock")) {
      return { rows: [] as T[] };
    }
    return { rows: this.banco.responder(sql, parametros) as T[] };
  }

  release(erro?: Error) {
    this.banco.liberacoes.push(erro);
  }
}

class PoolFalso {
  constructor(private readonly banco: BancoFalso) {}

  async connect() {
    this.banco.conexoes += 1;
    return new ClienteFalso(this.banco);
  }
}

function comBanco(pendente: { id: string; assigned_to: string | null } | null = null): BancoFalso {
  const db = new BancoFalso(pendente);
  ambiente.banco = db;
  ambiente.pool = new PoolFalso(db);
  return db;
}

function normalizar(sql: string): string {
  return sql.replace(/\s+/g, " ").trim().toLowerCase();
}

function pedido(extra: Record<string, unknown> = {}) {
  return {
    organizationId: ORG,
    titulo: "Ligar para o cliente",
    venceEmDias: 1,
    atribuirA: "dono_do_lead" as const,
    prioridade: "high" as const,
    leadId: LEAD,
    origem: "automation:regra-2",
    agora: new Date("2026-11-28T12:00:00.000Z"),
    ...extra,
  };
}

/** Índice das colunas do INSERT de atividade, na ordem de `atividade.ts`. */
const COLUNA = { type: 3, payload: 11 } as const;

describe("#5357 — anexar à tarefa pendente do mesmo negócio", () => {
  beforeEach(() => {
    vi.mocked(audit).mockClear();
    vi.mocked(getRequestPool).mockClear();
    ambiente.banco = null;
    ambiente.pool = null;
    // O anexo carimba o dia real no texto (`[AAAA-MM-DD]`). O caso da AÇÃO não
    // passa `agora`, então o relógio é fixado aqui: sem isso o teste vale só no
    // dia em que foi escrito, e a borda do dia 28/11 vira falha sem regressão.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("⭐ com a opção ligada, a segunda origem NÃO vira segunda tarefa", async () => {
    const db = comBanco({ id: PENDENTE, assigned_to: DONO });

    const resultado = await criarTarefaInterna(db, pedido({ anexarAoTarefaPendente: true }));

    expect(resultado).toEqual({
      ok: true,
      tarefa_id: PENDENTE,
      assigned_to: DONO,
      anexada: true,
    });
    expect(db.criadas(), "a fila voltou a receber a mesma linha para o mesmo negócio").toHaveLength(
      0,
    );

    const anexos = db.anexos();
    expect(anexos).toHaveLength(1);
    // A origem de CADA anexo tem de sobrar no texto: sem ela o operador não
    // sabe qual regra escreveu qual parágrafo.
    expect(anexos[0]!.parametros[2]).toBe("[2026-11-28] automation:regra-2: Ligar para o cliente");
    expect(anexos[0]!.parametros[1]).toBe(ORG);
    expect(anexos[0]!.parametros[0]).toBe(PENDENTE);

    // A linha do tempo diz que a tarefa CRESCEU, não que nasceu outra.
    const atividades = db.atividades();
    expect(atividades).toHaveLength(1);
    expect(atividades[0]![COLUNA.type]).toBe("task_attached");
    expect(atividades[0]![COLUNA.payload]).toMatchObject({ origem: "automation:regra-2" });

    // Audit de atualização, com a origem do anexo — nunca `created`.
    expect(vi.mocked(audit).mock.calls.map((c) => c[0].action)).toEqual(["crm_task.updated"]);
    expect(vi.mocked(audit).mock.calls[0]![0].metadata).toMatchObject({
      origem: "automation:regra-2",
      anexada_a: PENDENTE,
    });
  });

  it("com pendente existente, busca e anexo ficam na mesma transação sob a trava", async () => {
    const db = comBanco({ id: PENDENTE, assigned_to: DONO });

    await criarTarefaInterna(db, pedido({ anexarAoTarefaPendente: true }));

    const eventos = db.transacao();
    const sqls = eventos.map((e) => normalizar(e.sql));
    expect(sqls[0]).toBe("begin");
    expect(sqls[1]).toContain("pg_advisory_xact_lock");
    expect(eventos[1]!.parametros).toEqual([LEAD]);
    expect(sqls[2]).toContain("from crm_tasks");
    expect(sqls[3]).toContain("update crm_tasks");
    expect(sqls[4]).toBe("commit");
    expect(db.anexos()).toHaveLength(1);
    expect(db.anexos()[0]!.via).toBe("transacao");
    expect(db.conexoes).toBe(1);
    expect(db.liberacoes).toEqual([undefined]);
  });

  it("⭐ busca, trava e insert correm na mesma transação, no mesmo cliente do pool", async () => {
    const db = comBanco();

    const resultado = await criarTarefaInterna(db, pedido({ anexarAoTarefaPendente: true }));

    expect(resultado).toEqual({ ok: true, tarefa_id: NOVA, assigned_to: DONO });
    expect(db.conexoes).toBe(1);
    expect(db.liberacoes).toEqual([undefined]);

    const eventos = db.transacao();
    const sqls = eventos.map((e) => normalizar(e.sql));
    expect(sqls[0]).toBe("begin");
    expect(sqls[1]).toContain("pg_advisory_xact_lock");
    expect(eventos[1]!.parametros).toEqual([LEAD]);
    expect(sqls[2]).toContain("from crm_tasks");
    expect(sqls[3]).toContain("insert into crm_tasks");
    expect(sqls[4]).toBe("commit");

    // Nada da busca nem do insert escapa para a porta solta durante a opção ligada.
    expect(db.procuras().every((e) => e.via === "transacao")).toBe(true);
    expect(db.criadas().every((e) => e.via === "transacao")).toBe(true);
  });

  it("a busca da pendente só considera tarefa avulsa (plano, recorrência e demanda nulos)", async () => {
    const db = comBanco({ id: PENDENTE, assigned_to: DONO });

    await criarTarefaInterna(db, pedido({ anexarAoTarefaPendente: true }));

    const procura = db.procuras();
    expect(procura).toHaveLength(1);
    const sql = normalizar(procura[0]!.sql);
    expect(sql).toContain("plan_id is null");
    expect(sql).toContain("recurrence_source_id is null");
    expect(sql).toContain("demanda_id is null");
  });

  it("sem a opção (padrão), cria tarefa nova e nem procura pendente — comportamento antigo intacto", async () => {
    const db = comBanco({ id: PENDENTE, assigned_to: DONO });

    const resultado = await criarTarefaInterna(db, pedido());

    expect(resultado).toEqual({ ok: true, tarefa_id: NOVA, assigned_to: DONO });
    expect(db.anexos()).toHaveLength(0);
    expect(db.procuras(), "o padrão não pode custar uma consulta nova por tarefa").toHaveLength(0);
    expect(db.criadas()).toHaveLength(1);
    expect(db.atividades()[0]![COLUNA.type]).toBe("task_created");
    expect(vi.mocked(audit).mock.calls.map((c) => c[0].action)).toEqual(["crm_task.created"]);
    expect(db.conexoes).toBe(0);
    expect(getRequestPool).not.toHaveBeenCalled();
  });

  it("⭐ a AÇÃO lê a opção da regra e devolve `anexada` no detalhe", async () => {
    const db = comBanco({ id: PENDENTE, assigned_to: DONO });

    const resultado = await getAction("create_task")!.execute(ctx(), {
      titulo: "Ligar",
      vence_em_dias: 1,
      atribuir_a: "dono_do_lead",
      prioridade: "high",
      anexar_a_pendente: true,
    });

    expect(resultado).toEqual({
      type: "create_task",
      status: "success",
      detail: { task_id: PENDENTE, assigned_to: DONO, anexada: true },
    });
    expect(db.criadas()).toHaveLength(0);
    expect(db.anexos()[0]!.parametros[2]).toBe("[2026-11-28] automation:rule-1: Ligar");
  });

  it("`anexar_a_pendente` só liga com `true` booleano — string de importação não muda o padrão", async () => {
    const db = comBanco({ id: PENDENTE, assigned_to: DONO });

    const resultado = await getAction("create_task")!.execute(ctx(), {
      titulo: "Ligar",
      vence_em_dias: 1,
      atribuir_a: "dono_do_lead",
      prioridade: "high",
      anexar_a_pendente: "true",
    });

    expect(resultado).toEqual({
      type: "create_task",
      status: "success",
      detail: { task_id: NOVA, assigned_to: DONO },
    });
    expect(db.criadas()).toHaveLength(1);
    expect(db.anexos()).toHaveLength(0);
  });
});

function ctx(): ActionCtx {
  return {
    admin: {} as ActionCtx["admin"],
    organizationId: ORG,
    ruleId: "rule-1",
    ruleName: "Regra",
    requestId: "evt-1",
    event: {
      id: "evt-1",
      organization_id: ORG,
      event_type: "lead.created",
      entity_kind: "crm_lead",
      entity_id: LEAD,
      payload: {},
      metadata: {},
      consumed_by: [],
      attempts: 0,
    },
    context: { lead: { id: LEAD } },
  };
}
