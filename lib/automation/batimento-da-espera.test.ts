// @vitest-environment node
/**
 * A RECHECAGEM DA ESPERA GRAVA O BATIMENTO NA MESMA LINHA (#5278).
 *
 * O #5099 consolidou a espera: uma regra que adia o mesmo evento fica com UMA
 * linha (`created_at` = desde quando espera, `retry_at` = próxima volta). O que
 * faltava era o BATIMENTO: sem ele, a lista ordenada por `created_at` afunda a
 * espera longa e ainda viva atrás das execuções novas.
 *
 * O que este arquivo prova, no motor de verdade:
 *
 *   1. a primeira passagem grava a espera com `last_seen_at` (a linha nasce
 *      vista agora — sem isso a execução nova cairia para o fim da lista);
 *   2. ⭐ a RECHECAGEM faz UPDATE na MESMA linha: `last_seen_at` avança,
 *      `created_at` NÃO muda e nenhuma linha nova nasce — a espera consolidada
 *      do #5099 continua uma por regra e evento;
 *   3. a ação não executa enquanto a espera corre (nada chegou ao cliente).
 *
 * O dublê é mínimo e guarda o que o motor grava; o filtro por JSON path
 * (`actions_result->0->detail->>reason`) é aplicado como o PostgREST aplica,
 * que é o que faz a segunda passagem ENCONTRAR a espera da primeira.
 *
 *     pnpm vitest run lib/automation/batimento-da-espera.test.ts
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { registerAction } from "@/lib/automation/actions";
import { runAutomationForEvent } from "@/lib/automation/engine";
import type { EventRow } from "@/lib/event-log/dispatcher";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const LEAD = "33333333-3333-4333-8333-333333333333";
const REGRA = "44444444-4444-4444-8444-444444444444";
const EVENTO = "55555555-5555-4555-8555-555555555555";
/** A próxima volta que a ação pede — o `retry_at` da linha de espera. */
const RETRY_AT = "2026-12-01T12:00:00.000Z";
/** O evento nasceu antes da espera; a linha de espera nunca é mais velha que ele. */
const EVENTO_EM = "2026-11-01T09:00:00.000Z";

let execucoes = 0;
registerAction({
  type: "acao_da_espera",
  async postponeUntil() {
    return RETRY_AT;
  },
  async execute() {
    execucoes += 1;
    return { type: "acao_da_espera", status: "success" };
  },
});

type Linha = Record<string, unknown>;
type Filtro = { coluna: string; op: "eq" | "gte" | "in"; valor: unknown };

/** O filtro do PostgREST, aplicado como o banco aplicaria. */
function casa(linha: Linha, filtro: Filtro): boolean {
  // O motor busca a espera pelo motivo gravado no JSON, não por uma coluna:
  // `actions_result->0->detail->>reason`. Sem traduzir isto, a segunda passagem
  // não encontraria a linha da primeira e o teste mediria um INSERT.
  if (filtro.coluna === "actions_result->0->detail->>reason") {
    const primeiro = (linha.actions_result as Array<{ detail?: { reason?: unknown } }> | null)?.[0];
    return primeiro?.detail?.reason === filtro.valor;
  }
  const valor = linha[filtro.coluna];
  if (filtro.op === "eq") return valor === filtro.valor;
  if (filtro.op === "in") return (filtro.valor as unknown[]).includes(valor);
  // `gte`: as datas do teste são ISO em UTC, então comparar texto é comparar
  // instante.
  return typeof valor === "string" && typeof filtro.valor === "string" && valor >= filtro.valor;
}

function bancoFalso(tabelas: Record<string, Linha[]>) {
  let inseridos = 0;
  let atualizados = 0;
  function consulta(tabela: string) {
    const filtros: Filtro[] = [];
    let limite: number | null = null;
    let inserindo: Linha | null = null;
    let atualizando: Linha | null = null;
    const guardadas = () => tabelas[tabela] ?? [];
    const casadas = () => guardadas().filter((l) => filtros.every((f) => casa(l, f)));
    async function executar() {
      if (inserindo) {
        inseridos += 1;
        // `created_at` e `last_seen_at` têm o mesmo instante na criação: é o
        // primeiro batimento da linha.
        const linha = {
          id: `run-${inseridos}`,
          created_at: new Date().toISOString(),
          ...inserindo,
        };
        (tabelas[tabela] ??= []).push(linha);
        return { data: [linha], error: null };
      }
      if (atualizando) {
        atualizados += 1;
        const alvo = casadas();
        for (const linha of alvo) Object.assign(linha, atualizando);
        return { data: alvo, error: null };
      }
      const linhas = casadas();
      return { data: limite === null ? linhas : linhas.slice(0, limite), error: null };
    }
    const q = {
      select: () => q,
      insert: (linha: Linha) => {
        inserindo = linha;
        return q;
      },
      update: (linha: Linha) => {
        atualizando = linha;
        return q;
      },
      // O motor ordena a busca da espera por `created_at asc` para reaproveitar
      // a mais antiga; com uma linha só no teste, a ordem não muda o resultado.
      order: () => q,
      limit: (n: number) => {
        limite = n;
        return q;
      },
      eq: (coluna: string, valor: unknown) => {
        filtros.push({ coluna, op: "eq", valor });
        return q;
      },
      gte: (coluna: string, valor: unknown) => {
        filtros.push({ coluna, op: "gte", valor });
        return q;
      },
      in: (coluna: string, valor: unknown[]) => {
        filtros.push({ coluna, op: "in", valor });
        return q;
      },
      maybeSingle: async () => {
        const r = await executar();
        return { data: ((r.data ?? []) as Linha[])[0] ?? null, error: null };
      },
      then: (ok: (r: { data: Linha[]; error: null }) => unknown) => executar().then(ok),
    };
    return q;
  }
  return {
    cliente: { from: consulta } as unknown as SupabaseClient,
    tabelas,
    contadores: () => ({ inseridos, atualizados }),
  };
}

function mundo() {
  return bancoFalso({
    automation_rules: [
      {
        id: REGRA,
        organization_id: ORG,
        trigger_event: "lead.created",
        is_active: true,
        name: "Aviso que espera a janela do número",
        conditions: [],
        actions: [{ type: "acao_da_espera", config: {} }],
        trigger_config: {},
      },
    ],
    crm_leads: [{ id: LEAD, organization_id: ORG, contact_id: CONTATO }],
    contacts: [{ id: CONTATO, organization_id: ORG, is_personal: false }],
    automation_rule_runs: [],
  });
}

function evento(): EventRow {
  return {
    id: EVENTO,
    organization_id: ORG,
    event_type: "lead.created",
    entity_kind: "crm_lead",
    entity_id: LEAD,
    payload: { lead_id: LEAD },
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: EVENTO_EM,
  } as EventRow;
}

beforeEach(() => {
  execucoes = 0;
});

describe("a espera consolidada ganha batimento sem virar duas linhas (#5278)", () => {
  it("a primeira passagem grava a espera já vista agora", async () => {
    const { cliente, tabelas } = mundo();
    const antes = Date.now();

    const desfecho = await runAutomationForEvent(cliente, evento());

    expect(desfecho).toEqual({
      consumer_key: "automation-rules",
      status: "retry",
      retry_at: RETRY_AT,
    });
    const linhas = tabelas.automation_rule_runs!;
    expect(linhas).toHaveLength(1);
    expect(linhas[0]!.status).toBe("adiado");
    // Sem batimento na criação, a execução nova cairia para o fim da lista
    // ordenada por `last_seen_at` — o defeito que a coluna corrige.
    const visto = Date.parse(String(linhas[0]!.last_seen_at));
    expect(visto).toBeGreaterThanOrEqual(antes);
    expect(execucoes, "a ação não pode rodar enquanto a espera corre").toBe(0);
  });

  it("⭐ a rechecagem atualiza last_seen_at na MESMA linha, sem tocar created_at", async () => {
    const { cliente, tabelas } = mundo();

    await runAutomationForEvent(cliente, evento());

    // A espera começou há quase um mês e foi vista naquele dia: é o estado que
    // a lista por `created_at` mostrava como "parada".
    const espera = tabelas.automation_rule_runs![0]!;
    const idOriginal = espera.id;
    espera.created_at = "2026-11-01T09:00:05.000Z";
    espera.last_seen_at = "2026-11-01T09:00:05.000Z";

    const antes = Date.now();
    const desfecho = await runAutomationForEvent(cliente, evento());
    const depois = Date.now();

    expect(desfecho.status).toBe("retry");
    // UMA linha por regra e evento — a espera consolidada do #5099 não regride.
    const linhas = tabelas.automation_rule_runs!;
    expect(linhas, "a rechecagem criou linha nova").toHaveLength(1);
    expect(linhas[0]!.id).toBe(idOriginal);
    // O `created_at` continua contando desde quando a regra espera...
    expect(linhas[0]!.created_at).toBe("2026-11-01T09:00:05.000Z");
    // ...e o batimento avançou para AGORA, na mesma escrita do retry_at.
    const visto = Date.parse(String(linhas[0]!.last_seen_at));
    expect(visto).toBeGreaterThanOrEqual(antes);
    expect(visto).toBeLessThanOrEqual(depois);
    expect(linhas[0]!.actions_result).toEqual([
      expect.objectContaining({
        type: "acao_da_espera",
        status: "postponed",
        detail: expect.objectContaining({ retry_at: RETRY_AT }),
      }),
    ]);
    expect(execucoes).toBe(0);
  });
});
