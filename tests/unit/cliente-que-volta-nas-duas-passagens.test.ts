/**
 * O CLIENTE QUE VOLTA × AS DUAS PORTAS DE PASSAGEM A UMA PESSOA.
 *
 * O repositório tem duas portas que calam a conversa ao passá-la para a equipe,
 * e elas deixam estados DIFERENTES no contato:
 *
 *   - `triggerHandoff` (lib/ai/handoff/orchestrator.ts) cala a conversa e NÃO
 *     toca em `contacts.force_human`;
 *   - `performHumanHandoff` (lib/agent-engine/agent/human-handoff.ts) cala a
 *     conversa E liga `contacts.force_human`.
 *
 * `decidirLiberacaoDaConversa` NÃO olha `force_human` (decisão do William em
 * 17/12: o cliente que volta é um atendimento encerrado que reabre, e a conversa
 * que a IA passou a uma pessoa é justamente o caso típico). Logo a opção do funil
 * devolve a conversa calada pelas DUAS portas. Este arquivo fixa os dois lados, e o estado de
 * cada caso NÃO é digitado à mão: sai do que a porta de verdade escreveu num
 * banco dublê. Se uma das portas mudar o que grava, o caso correspondente muda
 * de resultado aqui, em vez de o limite mudar calado.
 *
 * ─── SABOTAGEM (feita em 17/12, antes do push) ─────────────────────────────
 * - Voltar a pular quando `force_human` está ligado: o caso do
 *   `performHumanHandoff` acusa (`pular` no lugar de `devolver`).
 * - Tirar `"pending"` de `STATUS_ABERTOS` na decisão: o caso do `triggerHandoff`
 *   acusa (`sem_conversa_aberta` no lugar de `devolver`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const CONV = "44444444-4444-4444-8444-444444444444";
const ORG = "22222222-2222-4222-8222-222222222222";
const CONTATO = "66666666-6666-4666-8666-666666666666";
const AGORA = Date.parse("2026-12-17T12:00:00.000Z");

/** A conversa como a IA a atendia, antes de qualquer passagem. */
const ANTES_DA_PASSAGEM = {
  status: "ai_handling",
  assignee_kind: "agent",
  assigned_to_user_id: null,
  bot_silenced_until: null,
};

const escritas: Array<{ tabela: string; payload: Record<string, unknown> }> = [];

vi.mock("@/lib/ai/handoff/aviso-ao-lead", () => ({ avisarLeadDoCrm: vi.fn(async () => ({ avisado: true })) }));
vi.mock("@/lib/ai/elegibilidade/consulta-supabase", () => ({
  decidirElegibilidadeDaConversaViaSupabase: vi.fn(async () => ({
    permite: true,
    motivo: "gate_aberto",
    bloqueioPorAllowlist: false,
  })),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(), isServiceRoleConfigured: () => false }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = {
        select: () => chain,
        update: (payload: Record<string, unknown>) => {
          escritas.push({ tabela, payload });
          return chain;
        },
        insert: () => chain,
        eq: () => chain,
        maybeSingle: () =>
          Promise.resolve({
            data: {
              id: CONV,
              organization_id: ORG,
              contact_id: CONTATO,
              last_handoff_at: null,
              last_handoff_reason: null,
              last_outbound_at: null,
              assigned_to_user_id: null,
              metadata: {},
            },
            error: null,
          }),
        then: (r: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(r),
      };
      return chain;
    },
    rpc: () => Promise.resolve({ error: null }),
    channel: () => ({ send: () => Promise.resolve(), subscribe: () => ({}) }),
  }),
}));
vi.mock("@/lib/atendimento/fronteira-server", () => ({ guardServiceEffect: vi.fn(async () => {}) }));
vi.mock("@/lib/leads/agent-activity", () => ({
  emitAgentActivityForContact: vi.fn(async () => ({ routed: true })),
}));
vi.mock("@/lib/agent-engine/cron/scheduler", () => ({ cancelPendingCronsForLead: vi.fn(async () => {}) }));

import { performHumanHandoff } from "@/lib/agent-engine/agent/human-handoff";
import { triggerHandoff } from "@/lib/ai/handoff/orchestrator";
import { decidirLiberacaoDaConversa } from "@/lib/leads/cliente-que-volta";

beforeEach(() => {
  escritas.length = 0;
});

const decidir = (
  conversa: typeof ANTES_DA_PASSAGEM | Record<string, unknown>,
  contato: { ai_opt_out: boolean },
) =>
  decidirLiberacaoDaConversa({
    opcaoLigada: true,
    negocio: { source: "retomada", status: "open" },
    contato,
    conversa: conversa as never,
    agora: AGORA,
  });

describe("cliente que volta, conforme a porta que calou a conversa", () => {
  it("passagem pelo triggerHandoff: a trava do contato não é ligada e a retomada DEVOLVE", async () => {
    const r = await triggerHandoff({
      conversationId: CONV,
      organizationId: ORG,
      reason: "requested_human",
      origem: "legado_pedido",
    });
    expect(r.triggered).toBe(true);

    const naConversa = escritas.find((e) => e.tabela === "conversations")?.payload;
    if (!naConversa) throw new Error("a passagem não escreveu na conversa");
    const travaLigada = escritas.some((e) => e.tabela === "contacts" && e.payload.force_human === true);
    expect(travaLigada).toBe(false);

    const depois = { ...ANTES_DA_PASSAGEM, ...naConversa };
    expect(depois.status).toBe("pending");
    expect(depois.bot_silenced_until).toBe("infinity");
    expect(decidir(depois, { ai_opt_out: false })).toEqual({ acao: "devolver" });
  });

  it("passagem pelo performHumanHandoff: a trava do contato é ligada e a retomada DEVOLVE do mesmo jeito", async () => {
    const chamadas: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        chamadas.push({ sql, params });
        return { rows: [], rowCount: 0 };
      }),
    };
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: () => log };

    await performHumanHandoff(
      db as never,
      { tenantId: ORG, leadId: CONTATO, conversationId: CONV },
      { reason: "requested_human", conversationSummary: "resumo", log: log as never } as never,
    );

    const travaLigada = chamadas.some((c) => /update contacts\s+set force_human = true/i.test(c.sql));
    expect(travaLigada).toBe(true);
    const naConversa = chamadas.find((c) => /update conversations/i.test(c.sql));
    if (!naConversa) throw new Error("a passagem não escreveu na conversa");
    // A cláusula move `ai_handling` para `pending`; o silêncio é o 3º parâmetro.
    expect(naConversa.sql).toMatch(/when status = 'ai_handling' then 'pending'/);
    expect(naConversa.sql).toMatch(/bot_silenced_until = \$3/);

    const depois = { ...ANTES_DA_PASSAGEM, status: "pending", bot_silenced_until: naConversa.params[2] };
    expect(depois.bot_silenced_until).toBe("infinity");
    expect(decidir(depois, { ai_opt_out: false })).toEqual({ acao: "devolver" });
    // A marca MANUAL "sempre atendimento humano" continua barrando, qualquer que seja a porta.
    expect(decidir(depois, { ai_opt_out: true })).toEqual({ acao: "pular", motivo: "contato_sempre_humano" });
  });
});
