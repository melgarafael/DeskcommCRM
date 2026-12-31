import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EstadoCalculado } from "@/lib/leads/risk-seed";
import { observaTravessias } from "@/lib/leads/risk-worker";

/**
 * O RADAR LÊ OS ESTADOS GRAVADOS INTEIROS, não só os primeiros 1.000.
 *
 * O PostgREST corta toda resposta em `max_rows` (1000) sem erro. O observador
 * lia `crm_lead_risk_states` sem `.range()`: com 1.485 estados gravados, os
 * ~485 que ficavam de fora pareciam "novos" e o esfriamento deles era regravado
 * a CADA rodada (medido em produção: ~1.600 `lead_cooled`/hora, rodada de 15 min).
 *
 * O dublê abaixo corta em 1.000 como o PostgREST faz — sem a paginação, este
 * teste volta a ver as travessias repetidas.
 */

const ORG = "00000000-0000-4000-8000-000000000001";
const AGORA = new Date("2026-12-15T16:00:00Z");
const TOTAL = 1500;
const MAX_ROWS = 1000;

vi.mock("@/lib/env", () => ({ env: { INTERNAL_CRON_SECRET: "x", INTERNAL_SECRET: "" } }));
const logado = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: logado }));
vi.mock("@/lib/leads/reactivation", () => ({
  propoeReativacao: async () => {
    throw new Error("sem travessia, sem proposta");
  },
  venceReativacoes: async () => ({ vencidas: 0, itensDeCaixa: 0, falhasDeAtividade: 0 }),
  encerraPropostaDeReativacao: async () => false,
}));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: async () => {
    throw new Error("nenhuma atividade deve ser emitida: nada mudou de bucket");
  },
}));

const ids = Array.from({ length: TOTAL }, (_, i) => `lead-${String(i).padStart(5, "0")}`);
let estados: EstadoCalculado[] = [];
vi.mock("@/lib/leads/risk-seed", () => ({ calculaBucketsAtuais: async () => estados }));

let pedidos: Array<[number, number]> = [];
function adminDuble(gravados: Array<{ lead_id: string; bucket: string }>) {
  // `.in()` é opcional no dublê de propósito: uma leitura da org inteira (sem
  // lote de ids) também é atendida, e a sabotagem reprova pelo número, não por
  // método ausente.
  const consulta = (opts: { count?: string } | undefined, linhas: typeof gravados) => ({
    in: (_col: string, lote: string[]) => {
      const doLote = new Set(lote);
      return consulta(
        opts,
        linhas.filter((g) => doLote.has(g.lead_id)),
      );
    },
    order: () => ({
      range: async (de: number, ate: number) => {
        pedidos.push([de, ate]);
        const fim = Math.min(ate, de + MAX_ROWS - 1);
        return {
          data: linhas.slice(de, fim + 1),
          error: null,
          count: opts?.count ? linhas.length : null,
        };
      },
    }),
  });
  return {
    from(tabela: string) {
      if (tabela !== "crm_lead_risk_states") throw new Error(`tabela não modelada: ${tabela}`);
      return {
        select: (_c: string, opts?: { count?: string }) => ({
          eq: () => consulta(opts, gravados),
        }),
        upsert: async () => {
          throw new Error("nada mudou: nenhuma gravação esperada");
        },
      };
    },
  };
}

beforeEach(() => {
  pedidos = [];
  estados = ids.map((leadId) => ({
    leadId,
    contactId: null,
    bucket: "esfriando" as never,
    since: AGORA,
    coldHours: 72,
  }));
});

describe("observador de risco: mais de 1.000 estados gravados", () => {
  it("⛔ lê todas as páginas e não trata os além do milésimo como novos", async () => {
    const gravados = ids.map((lead_id) => ({ lead_id, bucket: "esfriando" }));
    const r = await observaTravessias(adminDuble(gravados) as never, ORG, AGORA);
    expect(pedidos.length).toBeGreaterThan(1);
    expect(r.avaliados).toBe(TOTAL);
    expect(r.travessias).toBe(0);
    expect(r.esfriaram).toBe(0);
  });

  it("⛔ o histórico de negócios fechados não entra na conta da leitura", async () => {
    // `crm_lead_risk_states` só cresce: ganho/perda não apaga a linha. Uma
    // leitura da org inteira com teto de páginas cairia em `truncado` e o radar
    // lançaria erro em TODA rodada. Lida por id, só os abertos pesam.
    const fechados = Array.from({ length: 60_000 }, (_, i) => ({
      lead_id: `fechado-${i}`,
      bucket: "critico",
    }));
    const gravados = [...fechados, ...ids.map((lead_id) => ({ lead_id, bucket: "esfriando" }))];
    const r = await observaTravessias(adminDuble(gravados) as never, ORG, AGORA);
    expect(r.avaliados).toBe(TOTAL);
    expect(r.travessias).toBe(0);
  });
});
