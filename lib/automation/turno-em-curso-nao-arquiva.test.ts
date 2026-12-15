// @vitest-environment node
/**
 * #6168 — A CONVERSA NÃO PODE SER ARQUIVADA POR BAIXO DE UM TURNO EM CURSO.
 *
 * ─── O defeito que este arquivo mede ────────────────────────────────────────
 *
 * O turno da IA chama `crm_move_lead_stage`, o negócio vira `lost` e o gatilho
 * do banco publica `lead.lost`. A regra "negócio perdido → arquivar a conversa"
 * (`archive_conversation`, #5619) roda no dreno do `event_log` — outro worker,
 * em paralelo — e arquiva a conversa com o turno AINDA EM CURSO. A revisão de
 * serviço sobe, a fronteira do turno fica velha e o envio da resposta é
 * recusado com `StaleServiceBoundaryError` (`messages_sent: 0`): o cliente fica
 * sem resposta e a conversa sai da caixa de entrada.
 *
 * ─── O que se exige aqui ────────────────────────────────────────────────────
 *
 * Enquanto houver job de turno EM CURSO para o contato (`job_queue.status =
 * 'running'`), o evento `lead.lost` é ADIADO (`retry`), a conversa continua
 * `open` e o turno termina. Quando o job termina, a mesma passada do dreno
 * arquiva a conversa — a regra não se perde, só espera o atendimento acabar.
 *
 * SABOTAGEM: devolver `null` em `postponeUntil` (isto é, tirar a guarda do
 * turno) faz o primeiro caso reprovar — a conversa é arquivada com o job
 * `running` e o turno morreria de `StaleServiceBoundaryError`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const OUTRO_CONTATO = "22222222-2222-4222-8222-2222222222b2";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const LEAD = "44444444-4444-4444-8444-444444444444";
const REGRA = "55555555-5555-4555-8555-555555555555";
const JOB = "77777777-7777-4777-8777-777777777777";

type Filtro = { coluna: string; op: "eq" | "in" | "gt" | "gte" | "neq"; valor: unknown };

function casa(linha: Linha, filtro: Filtro): boolean {
  const valor = linha[filtro.coluna];
  if (filtro.op === "eq") return valor === filtro.valor;
  if (filtro.op === "neq") return valor !== filtro.valor;
  if (filtro.op === "in") return (filtro.valor as unknown[]).includes(valor);
  return typeof valor === "string" && typeof filtro.valor === "string" && valor >= filtro.valor;
}

/** Dublê mínimo do PostgREST + da RPC do botão Arquivar. */
function bancoFalso(tabelas: Record<string, Linha[]>) {
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const revisoes = new Map<string, number>(
    (tabelas.conversations ?? []).map((l) => [String(l.id), Number(l.service_revision ?? 1)]),
  );

  function consulta(tabela: string) {
    const filtros: Filtro[] = [];
    let limite: number | null = null;
    let inserindo: Linha | null = null;
    let atualizando: Linha | null = null;
    let chaveUnica: string[] | null = null;
    let ignorarDuplicada = false;
    const guardadas = () => (tabelas[tabela] ??= []);
    const casadas = () => guardadas().filter((l) => filtros.every((f) => casa(l, f)));
    async function executar(): Promise<{ data: Linha[]; error: null }> {
      if (inserindo) {
        const jaExiste =
          chaveUnica !== null && guardadas().some((l) => chaveUnica!.every((c) => l[c] === inserindo![c]));
        if (jaExiste && ignorarDuplicada) return { data: [], error: null };
        const linha = { id: `${tabela}-${guardadas().length + 1}`, created_at: new Date().toISOString(), ...inserindo };
        guardadas().push(linha);
        return { data: [linha], error: null };
      }
      if (atualizando) {
        for (const linha of casadas()) Object.assign(linha, atualizando);
        return { data: casadas(), error: null };
      }
      const linhas = casadas();
      return { data: limite === null ? linhas : linhas.slice(0, limite), error: null };
    }
    const q = {
      select: () => q,
      insert: (linha: Linha, opcoes?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
        inserindo = linha;
        chaveUnica = opcoes?.onConflict ? opcoes.onConflict.split(",").map((c) => c.trim()) : null;
        ignorarDuplicada = opcoes?.ignoreDuplicates === true;
        return q;
      },
      upsert: (linha: Linha, opcoes?: { onConflict?: string; ignoreDuplicates?: boolean }) =>
        q.insert(linha, { ignoreDuplicates: true, ...opcoes }),
      update: (linha: Linha) => {
        atualizando = linha;
        return q;
      },
      order: () => q,
      limit: (n: number) => {
        limite = n;
        return q;
      },
      eq: (c: string, v: unknown) => {
        filtros.push({ coluna: c, op: "eq", valor: v });
        return q;
      },
      neq: (c: string, v: unknown) => {
        filtros.push({ coluna: c, op: "neq", valor: v });
        return q;
      },
      in: (c: string, v: unknown[]) => {
        filtros.push({ coluna: c, op: "in", valor: v });
        return q;
      },
      gt: (c: string, v: unknown) => {
        filtros.push({ coluna: c, op: "gt", valor: v });
        return q;
      },
      gte: (c: string, v: unknown) => {
        filtros.push({ coluna: c, op: "gte", valor: v });
        return q;
      },
      maybeSingle: async () => {
        const r = await executar();
        return { data: (r.data ?? [])[0] ?? null, error: null };
      },
      single: async () => {
        const r = await executar();
        return { data: (r.data ?? [])[0] ?? null, error: null };
      },
      then: (ok: (r: { data: Linha[]; error: null }) => unknown) => executar().then(ok),
    };
    return q;
  }

  const cliente = {
    from: consulta,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn !== "fn_service_status") return { data: null, error: { code: "XX000", message: fn } };
      const alvo = guardadas().find(
        (l) => l.id === args.p_conversation && l.organization_id === args.p_org,
      );
      if (!alvo) return { data: null, error: { code: "P0002", message: "service_not_found" } };
      if (alvo.status !== args.p_status) {
        alvo.status = String(args.p_status);
        revisoes.set(String(alvo.id), (revisoes.get(String(alvo.id)) ?? 1) + 1);
      }
      return { data: { ...alvo, service_revision: revisoes.get(String(alvo.id)) ?? 1 }, error: null };
    },
  };

  function guardadas() {
    return (tabelas.conversations ??= []);
  }

  return { cliente: cliente as unknown as SupabaseClient, tabelas, rpcs };
}

function mundo(opcoes: { jobStatus?: string | null; jobDoContato?: string } = {}) {
  const jobStatus = opcoes.jobStatus === undefined ? "running" : opcoes.jobStatus;
  const jobs: Linha[] =
    jobStatus === null
      ? []
      : [
          {
            id: JOB,
            organization_id: ORG,
            contact_id: opcoes.jobDoContato ?? CONTATO,
            kind: "inbound_turn",
            status: jobStatus,
            payload: {},
            run_after: "2026-12-13T23:22:38.000Z",
            attempts: 1,
            locked_by: "worker-1",
            locked_at: "2026-12-13T23:22:38.500Z",
            claim_acquired_at: "2026-12-13T23:22:38.500Z",
          },
        ];
  return bancoFalso({
    organizations: [{ id: ORG, locale: "pt-BR", timezone: "America/Sao_Paulo" }],
    contacts: [
      { id: CONTATO, organization_id: ORG, name: "Maria da Silva", is_blocked: false, is_personal: false },
      { id: OUTRO_CONTATO, organization_id: ORG, name: "João", is_blocked: false, is_personal: false },
    ],
    crm_leads: [
      {
        id: LEAD,
        organization_id: ORG,
        contact_id: CONTATO,
        pipeline_id: "pipe-1",
        stage_id: "stage-perdido",
        status: "lost",
        title: "Orçamento de outubro",
      },
    ],
    crm_pipelines: [],
    conversations: [
      {
        id: CONVERSA,
        organization_id: ORG,
        contact_id: CONTATO,
        status: "open",
        service_revision: 1,
        last_message_at: "2026-12-13T23:22:38.000Z",
        last_inbound_at: "2026-12-13T23:22:38.000Z",
      },
    ],
    job_queue: jobs,
    automation_rules: [
      {
        id: REGRA,
        organization_id: ORG,
        name: "Negócio perdido arquiva a conversa",
        trigger_event: "lead.lost",
        is_active: true,
        conditions: [],
        actions: [{ type: "archive_conversation", config: {} }],
        trigger_config: {},
        run_count: 0,
        created_at: "2026-12-01T00:00:00.000Z",
      },
    ],
    automation_rule_runs: [],
    automation_rule_contact_claims: [],
    calendar_appointments: [],
  });
}

let evento = 0;
function leadPerdido(): Parameters<typeof runAutomationForEvent>[1] {
  evento += 1;
  return {
    id: `00000000-0000-4000-8000-00000000006${evento}`,
    organization_id: ORG,
    event_type: "lead.lost",
    entity_kind: "lead",
    entity_id: LEAD,
    payload: { lead_id: LEAD, contact_id: CONTATO, lost_reason: "Sem resposta" },
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: "2026-12-13T23:23:00.020Z",
  };
}

import { runAutomationForEvent } from "@/lib/automation/engine";
import "@/lib/automation/actions/register-all";

beforeEach(() => {
  evento = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-13T23:23:00.680Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("#6168 — turno em curso segura o arquivamento", () => {
  it("NÃO arquiva com um turno em curso: o turno morreria de StaleServiceBoundaryError e o cliente ficaria sem resposta", async () => {
    const { cliente, tabelas, rpcs } = mundo({ jobStatus: "running" });

    const resultado = await runAutomationForEvent(cliente, leadPerdido());

    // 1. A conversa NÃO foi arquivada por baixo do turno.
    expect(
      (tabelas.conversations ?? [])[0]!.status,
      "a conversa foi arquivada com um turno em curso: o turno morre de StaleServiceBoundaryError e o cliente fica sem resposta",
    ).toBe("open");
    // 2. O evento volta para a fila — a regra não é dada por encerrada.
    expect(resultado, "o evento deveria ser adiado enquanto o turno roda").toMatchObject({
      status: "retry",
    });
    expect(rpcs, "fn_service_status não podia ser chamada com o turno em curso").toHaveLength(0);
    // 3. A aba Atividade diz a VERDADE sobre a espera.
    const run = (tabelas.automation_rule_runs ?? [])[0]!;
    expect(run.status).toBe("adiado");
    const acao = (run.actions_result as Linha[])[0]!;
    expect(acao).toMatchObject({ type: "archive_conversation", status: "postponed" });
    expect((acao.detail as Linha).reason).toBe("turno_em_curso");
    expect(typeof (acao.detail as Linha).retry_at).toBe("string");
  });

  it("quando o turno termina, a mesma passada do dreno arquiva a conversa", async () => {
    const { cliente, tabelas, rpcs } = mundo({ jobStatus: "running" });
    await runAutomationForEvent(cliente, leadPerdido());

    // O turno terminou (o job foi completado pelo worker).
    (tabelas.job_queue ?? [])[0]!.status = "done";

    const resultado = await runAutomationForEvent(cliente, leadPerdido());

    expect(resultado.status).toBe("ok");
    expect(rpcs.filter((r) => r.fn === "fn_service_status")).toHaveLength(1);
    expect(
      (tabelas.conversations ?? [])[0]!.status,
      "com o turno terminado, a regra tem de arquivar — a espera não pode virar perda da regra",
    ).toBe("archived");
    const rastro = (tabelas.event_log ?? []).find((e) => e.event_type === "conversation.archived");
    expect(rastro, "arquivou sem rastro no event_log").toBeTruthy();
  });

  it("CONTROLE: job de OUTRO contato não segura o arquivamento", async () => {
    const { cliente, tabelas } = mundo({ jobStatus: "running", jobDoContato: OUTRO_CONTATO });

    const resultado = await runAutomationForEvent(cliente, leadPerdido());

    expect(resultado.status).toBe("ok");
    expect((tabelas.conversations ?? [])[0]!.status).toBe("archived");
  });

  it("CONTROLE: sem job nenhum, arquiva como sempre arquivou", async () => {
    const { cliente, tabelas } = mundo({ jobStatus: null });

    const resultado = await runAutomationForEvent(cliente, leadPerdido());

    expect(resultado.status).toBe("ok");
    expect((tabelas.conversations ?? [])[0]!.status).toBe("archived");
    expect(((tabelas.automation_rule_runs ?? [])[0]!.actions_result as Linha[])[0]).toMatchObject({
      type: "archive_conversation",
      status: "success",
    });
  });
});
