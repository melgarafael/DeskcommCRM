import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Db, Parametros } from "@/lib/db";
import type { ActionCtx } from "@/lib/automation/types";

// O banco é injetado pela porta: o teste vê o SQL e os PARÂMETROS que a regra
// manda, em vez de imitar o SDK que não existe mais (#3715).
const ambiente = vi.hoisted(() => ({ banco: null as unknown }));

vi.mock("@/lib/db", () => ({ portaDaAplicacao: () => ambiente.banco }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
// Push de verdade gravaria em `web_push_subscriptions` no meio do teste.
vi.mock("@/lib/notifications/web_push", () => ({
  enviarPushAoUsuario: vi.fn(async () => undefined),
}));

import { audit } from "@/lib/audit";
import { getAction } from "@/lib/automation/actions";
import { criarTarefaInterna } from "@/lib/tarefas/criar-tarefa";
import "@/lib/automation/actions/create-task";

const ORG = "aaaaaaaa-0000-4000-8000-00000000000a";
const LEAD = "bbbbbbbb-0000-4000-8000-00000000000b";
const DONO = "99999999-0000-4000-8000-000000000009";
const PENDENTE = "dddddddd-0000-4000-8000-00000000000d";
const NOVA = "eeeeeeee-0000-4000-8000-00000000000e";

type Escrita = { sql: string; parametros: readonly unknown[] };

class BancoFalso implements Db {
  readonly escritas: Escrita[] = [];

  constructor(private readonly pendente: { id: string; assigned_to: string | null } | null = null) {}

  async query<T>(sql: string, parametros: readonly unknown[] = []): Promise<T[]> {
    this.escritas.push({ sql, parametros });
    if (/^\s*insert into crm_tasks/im.test(sql)) return [{ id: NOVA }] as T[];
    return [];
  }

  async queryOne<T>(sql: string, parametros: readonly unknown[] = []): Promise<T | null> {
    this.escritas.push({ sql, parametros });
    if (sql.includes("from crm_leads")) {
      return {
        id: LEAD,
        title: "Revisar proposta",
        contact_id: null,
        owner_user_id: DONO,
      } as T;
    }
    if (sql.includes("from contacts")) return null;
    // A procura da pendente (#5357) — só existe quando a opção está ligada.
    if (sql.includes("from crm_tasks")) return (this.pendente as T | null) ?? null;
    return null;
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

  atividades(): readonly Parametros[] {
    return this.escritas
      .filter((e) => e.sql.includes("crm_lead_activities"))
      .map((e) => e.parametros);
  }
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
    ambiente.banco = null;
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
    const db = new BancoFalso({ id: PENDENTE, assigned_to: DONO });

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

  it("sem a opção (padrão), cria tarefa nova e nem procura pendente — comportamento antigo intacto", async () => {
    const db = new BancoFalso({ id: PENDENTE, assigned_to: DONO });

    const resultado = await criarTarefaInterna(db, pedido());

    expect(resultado).toEqual({ ok: true, tarefa_id: NOVA, assigned_to: DONO });
    expect(db.anexos()).toHaveLength(0);
    expect(db.procuras(), "o padrão não pode custar uma consulta nova por tarefa").toHaveLength(0);
    expect(db.criadas()).toHaveLength(1);
    expect(db.atividades()[0]![COLUNA.type]).toBe("task_created");
    expect(vi.mocked(audit).mock.calls.map((c) => c[0].action)).toEqual(["crm_task.created"]);
  });

  it("⭐ a AÇÃO lê a opção da regra e devolve `anexada` no detalhe", async () => {
    const db = new BancoFalso({ id: PENDENTE, assigned_to: DONO });
    ambiente.banco = db;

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
    const db = new BancoFalso({ id: PENDENTE, assigned_to: DONO });
    ambiente.banco = db;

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
