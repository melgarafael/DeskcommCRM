import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

/**
 * A FILA CHEIA NÃO ESCONDE A CONVERSA NOVA.
 *
 * O worker REAL roda sobre um `event_log` em memória que filtra, ordena e corta
 * de verdade. As conversas antigas foram devolvidas à IA: cada uma volta para a
 * fila cinco minutos depois, com o `created_at` de sempre. São 700, mais do que
 * as 500 que cabem em cinco rodadas de 100.
 */
vi.mock("@/lib/env", () => ({ env: {} }));
const cliente = vi.hoisted(() => ({ atual: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => cliente.atual }));
vi.mock("@/lib/routing/qualificacao-da-ia", async (original) => ({
  ...(await original<typeof Qualificacao>()),
  lerQualificacaoDaIA: async () => true,
}));

import type * as Qualificacao from "@/lib/routing/qualificacao-da-ia";
import { intercalarFilas } from "@/lib/routing/fila-da-rodada";
import { marcaDeRetomada } from "@/lib/routing/retomada-da-ia";
import { runRoutingWorker } from "@/lib/routing/worker";

const ORG = "11111111-1111-4111-8111-111111111111";
const INICIO = new Date("2026-12-21T12:00:00.000Z");
const MINUTO = 60_000;
const idDe = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const NOVA = idDe(999_999);

type Linha = Record<string, unknown>;

class Consulta implements PromiseLike<{ data: unknown; error: { message: string } | null }> {
  private filtros: Array<(l: Linha) => boolean> = [];
  private ordens: Array<{ campo: string; sinal: number; nulosPrimeiro: boolean }> = [];
  private teto = Infinity;
  private dados: Linha | null = null;
  private uma = false;
  constructor(
    private readonly banco: Banco,
    private readonly tabela: string,
  ) {}
  select() {
    return this;
  }
  update(dados: Linha) {
    this.dados = dados;
    return this;
  }
  eq(campo: string, valor: unknown) {
    this.filtros.push((l) => l[campo] === valor);
    return this;
  }
  lte(campo: string, valor: string) {
    this.filtros.push((l) => l[campo] != null && String(l[campo]) <= valor);
    return this;
  }
  or(expressao: string) {
    const limite = expressao.split("next_attempt_at.lte.")[1]!;
    this.filtros.push((l) => l.next_attempt_at == null || String(l.next_attempt_at) <= limite);
    return this;
  }
  in() {
    return this;
  }
  order(campo: string, o?: { ascending?: boolean; nullsFirst?: boolean }) {
    const crescente = o?.ascending !== false;
    this.ordens.push({
      campo,
      sinal: crescente ? 1 : -1,
      nulosPrimeiro: o?.nullsFirst ?? !crescente,
    });
    return this;
  }
  limit(n: number) {
    this.teto = n;
    return this;
  }
  maybeSingle() {
    this.uma = true;
    return this;
  }
  then<A, B>(
    ok?: ((v: { data: unknown; error: { message: string } | null }) => A | PromiseLike<A>) | null,
    falha?: ((e: unknown) => B | PromiseLike<B>) | null,
  ) {
    return Promise.resolve(this.executar()).then(ok, falha);
  }
  private executar() {
    if (this.tabela !== "event_log") return { data: this.banco.fixo(this.tabela, this.filtros), error: null };
    const linhas = this.banco.eventos.filter((l) => this.filtros.every((f) => f(l)));
    if (this.dados) {
      for (const l of linhas) {
        Object.assign(l, this.dados, { updated_at: new Date().toISOString() });
        if (this.dados.status === "processing") this.banco.reclamadas.push(String(l.id));
      }
      const copia = linhas.map((l) => ({ ...l }));
      return { data: this.uma ? (copia[0] ?? null) : copia, error: null };
    }
    if (this.ordens[0]?.campo === "updated_at" && this.ordens[0].sinal === -1 && this.banco.leituraExtraFalha)
      return { data: null, error: { message: "falha do banco" } };
    linhas.sort((a, b) => {
      for (const { campo, sinal, nulosPrimeiro } of this.ordens) {
        const [x, y] = [a[campo], b[campo]];
        if (x === y) continue;
        if (x == null) return nulosPrimeiro ? -1 : 1;
        if (y == null) return nulosPrimeiro ? 1 : -1;
        return String(x) < String(y) ? -sinal : sinal;
      }
      return 0;
    });
    this.banco.leituras += 1;
    return { data: linhas.slice(0, this.teto).map((l) => ({ ...l })), error: null };
  }
}

class Banco {
  eventos: Linha[] = [];
  reclamadas: string[] = [];
  leituras = 0;
  leituraExtraFalha = false;
  from(tabela: string) {
    return new Consulta(this, tabela);
  }
  fixo(tabela: string, filtros: Array<(l: Linha) => boolean>) {
    if (tabela === "organizations") return { settings: { routing: { mode: "round_robin" } } };
    if (tabela !== "conversations") return null;
    const evento = this.eventos.find((e) => filtros.every((f) => f({ id: e.id, organization_id: ORG })));
    return {
      id: evento?.id,
      organization_id: ORG,
      contact_id: "contato",
      channel_session_id: null,
      assigned_to_user_id: null,
      status: "open",
      metadata: { ia_retomada: marcaDeRetomada("pessoa", INICIO) },
      last_inbound_at: null,
      sector_id: null,
      last_handoff_at: null,
    };
  }
  pedir(id: string, criadoEm: Date) {
    this.eventos.push({
      id,
      organization_id: ORG,
      event_type: "conversation.routing_requested",
      status: "pending",
      attempts: 0,
      consumed_by: [],
      created_at: criadoEm.toISOString(),
      updated_at: criadoEm.toISOString(),
      next_attempt_at: null,
      payload: { organization_id: ORG, conversation_id: id },
      metadata: {},
    });
  }
}

let banco: Banco;
async function rodada(minuto: number, opcoes: { batchSize?: number; timeBudgetMs?: number } = {}) {
  vi.setSystemTime(new Date(INICIO.getTime() + minuto * MINUTO));
  banco.reclamadas = [];
  const resumo = await runRoutingWorker({ now: new Date(), ...opcoes });
  return { resumo, reclamadas: [...banco.reclamadas] };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  banco = new Banco();
  cliente.atual = banco;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const encher = (total: number) => {
  for (let n = 0; n < total; n += 1) banco.pedir(idDe(n), new Date(INICIO.getTime() - (total - n) * 1000));
};

describe("rodada do roteamento com a fila cheia", () => {
  it("a conversa nova é lida na primeira rodada, e nenhuma das antigas fica para trás", async () => {
    encher(700);
    const vistas = new Set<string>();
    let rodadaDaNova: number | null = null;
    for (let minuto = 0; minuto < 15; minuto += 1) {
      if (minuto === 2) banco.pedir(NOVA, new Date(INICIO.getTime() + 2 * MINUTO - 1000));
      const { resumo, reclamadas } = await rodada(minuto);
      expect(resumo.errors).toEqual([]);
      expect(reclamadas.length).toBeLessThanOrEqual(100);
      reclamadas.forEach((id) => vistas.add(id));
      if (rodadaDaNova === null && reclamadas.includes(NOVA)) rodadaDaNova = minuto;
    }
    expect(rodadaDaNova).toBe(2);
    expect(vistas.size).toBe(701);
  });

  it("fila que cabe no lote: uma leitura só e a ordem de chegada", async () => {
    encher(5);
    const { resumo, reclamadas } = await rodada(0, { batchSize: 10 });
    expect(reclamadas).toEqual([0, 1, 2, 3, 4].map(idDe));
    expect(resumo.queue_saturated).toBe(false);
    // A dos abandonados e a da fila.
    expect(banco.leituras).toBe(2);
  });

  it("a leitura extra falhou: distribui os mais antigos e registra o erro", async () => {
    encher(8);
    banco.leituraExtraFalha = true;
    const { resumo, reclamadas } = await rodada(0, { batchSize: 4 });
    expect(reclamadas).toHaveLength(4);
    expect(resumo.errors).toEqual(["event_log_fair_pull_failed"]);
  });

  it("acabou o tempo: para de reclamar, e o resto continua pendente", async () => {
    encher(5);
    let relogio = 0;
    // Cada consulta do relógio custa 1 s: a 1ª abre a rodada.
    vi.spyOn(performance, "now").mockImplementation(() => (relogio += 1000));
    const { resumo, reclamadas } = await rodada(0, { timeBudgetMs: 3000 });
    expect(reclamadas).toHaveLength(2);
    expect(resumo.time_budget_exhausted).toBe(true);
    expect(banco.eventos.filter((e) => e.status === "processing")).toHaveLength(0);
    expect(banco.eventos.filter((e) => e.next_attempt_at === null)).toHaveLength(3);
  });
});

describe("intercalarFilas", () => {
  const fila = (nome: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${nome}${i}` }));
  const ids = (l: { id: string }[]) => l.map((x) => x.id);

  it("uma vaga de cada fila, a partir da fase", () => {
    const filas = [fila("a", 9), fila("b", 9), fila("c", 9)];
    expect(ids(intercalarFilas(filas, 4))).toEqual(["a0", "b0", "c0", "a1"]);
    expect(ids(intercalarFilas(filas, 1, 1))).toEqual(["b0"]);
    expect(ids(intercalarFilas(filas, 1, 2))).toEqual(["c0"]);
  });
  it("não repete pedido e entrega as vagas de quem acabou", () => {
    const a = fila("a", 4);
    expect(ids(intercalarFilas([a, a, a], 10)).sort()).toEqual(["a0", "a1", "a2", "a3"]);
    expect(ids(intercalarFilas([[], a, []], 3))).toEqual(["a0", "a1", "a2"]);
    expect(intercalarFilas([[], [], []], 3)).toEqual([]);
  });
});
