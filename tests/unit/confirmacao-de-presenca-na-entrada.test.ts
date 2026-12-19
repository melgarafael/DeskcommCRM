import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EntradaDeMensagem } from "@/lib/channels/pos-entrada";
import { botoesDoLembrete, payloadDaPresenca } from "@/lib/agenda/confirmacao-de-presenca";

/**
 * #5147 — O TOQUE NO BOTÃO DO LEMBRETE NÃO DEIXA DEMANDA ÓRFÃ.
 *
 * A mensagem do botão já reabriu a conversa no banco (`fn_service_inbound`,
 * gatilho `trg_demanda_abre_no_inbound`): a conversa está `open`, revisão 8,
 * com uma demanda nova em `current_demanda_id`. O que `pos-entrada` faz daqui:
 *
 *   - "Confirmo": grava `confirmada`, avança o follow-up, reencerra a conversa
 *     e fecha a demanda que o toque abriu (mesma porta da nota #4023), e NÃO
 *     pede o turno do agente — a IA não acorda para responder "Confirmo";
 *   - "Não vou poder ir": grava `recusada`, avança o follow-up e deixa o
 *     atendimento seguir o caminho normal; a demanda fica aberta com a equipe;
 *   - toque repetido da mesma resposta não grava de novo, mas também não cai
 *     no agente: se já estava confirmada, a conversa reaberta por um lembrete
 *     seguinte volta a encerrar.
 *
 * ─── SABOTAGEM ──────────────────────────────────────────────────────────────
 *   - voltar o `return` para qualquer resposta capturada: o caso do "Não vou
 *     poder ir" acusa (follow-up e turno não andam);
 *   - tirar o `return` do "Confirmo": o caso acusa (o turno do agente é pedido
 *     e a IA acorda);
 *   - tirar `acelerarFollowupDoInbound` do ramo "Confirmo": o caso acusa;
 *   - não reencerrar no `resposta_repetida` confirmada: o caso do toque
 *     repetido acusa (demanda aberta órfã).
 */

const audit = vi.fn<(registro: Record<string, unknown>) => Promise<void>>(async () => {});
const garantirLeadDaConversa = vi.fn(async () => ({ criado: true, leadId: "lead-1" }) as never);
const acelerarFollowupDoInbound = vi.fn(async () => {});
const drenarEventosDoInbound = vi.fn(async () => {});

vi.mock("@/lib/audit", () => ({
  audit: (registro: Record<string, unknown>) => audit(registro),
}));
vi.mock("@/lib/leads/encerramento", () => ({
  encerraDemanda: vi.fn(async () => ({ lead: {}, jaEstava: false })),
}));
vi.mock("@/lib/leads/nascimento-do-lead", () => ({
  garantirLeadDaConversa: (...a: unknown[]) => garantirLeadDaConversa(...(a as [])),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/dev/kick-local-pipeline", () => ({
  acelerarFollowupDoInbound: (...a: unknown[]) => acelerarFollowupDoInbound(...(a as [])),
  drenarEventosDoInbound: (...a: unknown[]) => drenarEventosDoInbound(...(a as [])),
}));
vi.mock("@/lib/escalacao/numero-interno-de-aviso", () => ({
  ehContatoDoNumeroInterno: vi.fn(async () => false),
}));

const ORG = "org-1";
const CONTATO = "contato-1";
const CONVERSA = "conversa-1";
const MENSAGEM = "msg-do-cliente";
const COMPROMISSO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REVISAO_REABERTA = 8;
const PRAZO_DO_LEMBRETE = "2026-12-17T15:00:00.000Z";

let estadoDePresenca = "aguardando";
let episodioReaberto: Array<{ id: string }> = [{ id: MENSAGEM }];
let rpcChamadas: Array<{ nome: string; args: Record<string, unknown> }> = [];
let atualizacoesDePresenca: Array<Record<string, unknown>> = [];

interface Elo {
  eq(coluna: string, valor: unknown): Elo;
  neq(coluna: string, valor: unknown): Elo;
  gt(coluna: string, valor: unknown): Elo;
  gte(coluna: string, valor: unknown): Elo;
  lte(coluna: string, valor: unknown): Elo;
  in(coluna: string, valor: unknown): Elo;
  is(coluna: string, valor: unknown): Elo;
  not(coluna: string, op: string, valor: unknown): Elo;
  order(coluna: string, opcoes?: unknown): Elo;
  limit(n: number): Elo;
  select(colunas?: string): Elo;
  maybeSingle(): Promise<{ data: unknown; error: null }>;
  then(resolve: (v: { data: unknown; error: null }) => void): Promise<void>;
}

function elo(unica: () => unknown, lista: (filtros: Record<string, unknown>) => unknown[]): Elo {
  const filtros: Record<string, unknown> = {};
  const q: Elo = {
    eq: (coluna, valor) => {
      filtros[coluna] = valor;
      return q;
    },
    neq: () => q,
    gt: (coluna, valor) => {
      filtros[`${coluna}>`] = valor;
      return q;
    },
    gte: () => q,
    lte: () => q,
    in: (coluna, valor) => {
      filtros[coluna] = valor;
      return q;
    },
    is: () => q,
    not: () => q,
    order: () => q,
    limit: () => q,
    select: () => q,
    async maybeSingle() {
      return { data: unica(), error: null };
    },
    then(resolve) {
      return Promise.resolve({ data: lista(filtros), error: null }).then(resolve);
    },
  };
  return q;
}

const admin = {
  from(tabela: string) {
    return {
      select: (colunas?: string) =>
        elo(
          () => {
            if (tabela === "calendar_appointments") {
              return {
                id: COMPROMISSO,
                organization_id: ORG,
                contact_id: CONTATO,
                status: "confirmed",
                starts_at: PRAZO_DO_LEMBRETE,
                presence_confirmation: estadoDePresenca,
              };
            }
            if (tabela === "conversations" && colunas?.includes("current_demanda_id")) {
              return {
                status: "open",
                service_revision: REVISAO_REABERTA,
                current_demanda_id: "demanda-do-toque",
              };
            }
            if (tabela === "demandas") {
              return { id: "demanda-do-toque", revision: 1, fechada_em: null };
            }
            if (tabela === "contacts") return { is_personal: false };
            if (tabela === "channel_sessions") return { metadata: {} };
            return null;
          },
          (filtros) => {
            if (tabela !== "messages") return [];
            if (filtros.service_revision === REVISAO_REABERTA) return episodioReaberto;
            return [];
          },
        ),
      update(payload: Record<string, unknown>) {
        if (tabela === "calendar_appointments") {
          const filtros: Record<string, unknown> = {};
          const q: Elo = {
            eq: (coluna, valor) => {
              filtros[coluna] = valor;
              return q;
            },
            neq: () => q,
            gt: () => q,
            gte: () => q,
            lte: () => q,
            in: (coluna, valor) => {
              filtros[coluna] = valor;
              return q;
            },
            is: () => q,
            not: () => q,
            order: () => q,
            limit: () => q,
            select: () => q,
            async maybeSingle() {
              const ganhou = estadoDePresenca === filtros.presence_confirmation;
              if (ganhou && typeof payload.presence_confirmation === "string") {
                estadoDePresenca = payload.presence_confirmation;
                atualizacoesDePresenca.push(payload);
              }
              return { data: ganhou ? { id: COMPROMISSO } : null, error: null };
            },
            then(resolve) {
              return Promise.resolve({ data: [], error: null }).then(resolve);
            },
          };
          return q;
        }
        return elo(
          () => null,
          () => [],
        );
      },
    };
  },
  async rpc(nome: string, args: Record<string, unknown>) {
    rpcChamadas.push({ nome, args });
    return { data: null, error: null };
  },
} as never;

const ENTRADA: EntradaDeMensagem = {
  organizationId: ORG,
  contactId: CONTATO,
  conversationId: CONVERSA,
  messageId: MENSAGEM,
  channelSessionId: "sessao-1",
  texto: "Confirmo",
  nomeDoContato: "Cliente",
  requestId: "req-5147",
  origem: "canal_de_teste",
};

async function rodar(sobre: Partial<EntradaDeMensagem> = {}) {
  const { aplicarEfeitosPosEntrada } = await import("@/lib/channels/pos-entrada");
  await aplicarEfeitosPosEntrada(admin, { ...ENTRADA, ...sobre });
}

const turnosPedidos = () =>
  rpcChamadas.filter((c) => c.args.p_event_type === "ai_agent.dispatch_requested");
const reencerramentos = () => rpcChamadas.filter((c) => c.nome === "fn_service_status");
const demandasEncerradas = () => rpcChamadas.filter((c) => c.nome === "fn_demanda_encerrar");
const acoesAuditadas = () => audit.mock.calls.map(([registro]) => registro.action);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-16T15:00:00.000Z"));
  estadoDePresenca = "aguardando";
  episodioReaberto = [{ id: MENSAGEM }];
  rpcChamadas = [];
  atualizacoesDePresenca = [];
  audit.mockClear();
  garantirLeadDaConversa.mockClear();
  acelerarFollowupDoInbound.mockClear();
  drenarEventosDoInbound.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('#5147 — "Confirmo" no lembrete não deixa demanda órfã nem acorda a IA', () => {
  it("⭐ grava confirmada, reencerra a conversa, fecha a demanda do toque, avança o follow-up e NÃO pede o turno do agente", async () => {
    await rodar({ buttonPayload: payloadDaPresenca(COMPROMISSO, "sim") });

    expect(estadoDePresenca).toBe("confirmada");
    expect(atualizacoesDePresenca).toEqual([
      expect.objectContaining({ presence_confirmation: "confirmada" }),
    ]);
    expect(reencerramentos(), "a conversa reaberta pelo toque volta a encerrar").toEqual([
      {
        nome: "fn_service_status",
        args: {
          p_org: ORG,
          p_conversation: CONVERSA,
          p_status: "closed",
          p_expected: REVISAO_REABERTA,
        },
      },
    ]);
    expect(demandasEncerradas(), "a demanda que o toque abriu fecha com a conversa").toEqual([
      expect.objectContaining({
        args: expect.objectContaining({
          p_demanda: "demanda-do-toque",
          p_expected: 1,
          p_desfecho: "nao_procede",
        }),
      }),
    ]);
    expect(acoesAuditadas()).toContain("demanda.encerrada");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "demanda.encerrada",
        metadata: expect.objectContaining({
          motivo: "confirmacao_de_presenca",
          actor_id: "confirmacao-de-presenca",
        }),
      }),
    );
    expect(acelerarFollowupDoInbound, "o follow-up anda mesmo no Confirmo").toHaveBeenCalledTimes(1);
    expect(garantirLeadDaConversa, "Confirmo não faz nascer negócio").not.toHaveBeenCalled();
    expect(turnosPedidos(), "o agente NÃO acorda para responder Confirmo").toHaveLength(0);
    expect(drenarEventosDoInbound).not.toHaveBeenCalled();
  });

  it('⭐ "Não vou poder ir" grava recusada e deixa a demanda aberta com a equipe: o atendimento segue', async () => {
    await rodar({
      texto: "Não vou poder ir",
      buttonPayload: payloadDaPresenca(COMPROMISSO, "nao"),
    });

    expect(estadoDePresenca).toBe("recusada");
    expect(atualizacoesDePresenca).toEqual([
      expect.objectContaining({ presence_confirmation: "recusada" }),
    ]);
    expect(reencerramentos(), "a conversa não é encerrada na recusa").toHaveLength(0);
    expect(demandasEncerradas(), "a demanda fica aberta com a equipe").toHaveLength(0);
    expect(acoesAuditadas()).not.toContain("demanda.encerrada");
    expect(acelerarFollowupDoInbound, "o follow-up não é pulado na recusa").toHaveBeenCalledTimes(1);
    expect(turnosPedidos(), "o atendimento normal segue").toHaveLength(1);
    expect(garantirLeadDaConversa, "o caminho normal abre o negócio").toHaveBeenCalledTimes(1);
  });

  it("⭐ toque repetido de Confirmo não grava duas vezes, mas reencerra a conversa reaberta pelo lembrete seguinte", async () => {
    estadoDePresenca = "confirmada";

    await rodar({ buttonPayload: payloadDaPresenca(COMPROMISSO, "sim") });

    expect(atualizacoesDePresenca, "o CAS não reescreve a mesma resposta").toHaveLength(0);
    expect(reencerramentos(), "a conversa reaberta pelo degrau seguinte volta a encerrar").toHaveLength(1);
    expect(demandasEncerradas(), "a demanda do toque repetido também fecha").toHaveLength(1);
    expect(acelerarFollowupDoInbound).toHaveBeenCalledTimes(1);
    expect(turnosPedidos(), "toque repetido não acorda o agente").toHaveLength(0);
  });

  it("Confirmo depois de um episódio com outra mensagem não fecha a conversa de verdade (guarda da #4023)", async () => {
    episodioReaberto = [{ id: "msg-obrigado" }, { id: MENSAGEM }];

    await rodar({ buttonPayload: payloadDaPresenca(COMPROMISSO, "sim") });

    expect(reencerramentos()).toHaveLength(0);
    expect(demandasEncerradas()).toHaveLength(0);
    expect(acelerarFollowupDoInbound).toHaveBeenCalledTimes(1);
    expect(turnosPedidos()).toHaveLength(0);
  });
});
