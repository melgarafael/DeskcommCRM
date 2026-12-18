import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const contatos = vi.hoisted(() => ({ encontrarOuCriarContato: vi.fn() }));
const funil = vi.hoisted(() => ({ garantirNegocioDaReserva: vi.fn() }));
const atividades = vi.hoisted(() => ({ emitLeadActivity: vi.fn() }));

vi.mock("@/lib/contacts/encontrar-ou-criar", () => contatos);
vi.mock("@/lib/hotelaria/funil", () => ({
  garantirNegocioDaReserva: funil.garantirNegocioDaReserva,
  tituloDoNegocio: (nome: string, chegada: string, saida: string) => `${nome} · ${chegada}–${saida}`,
}));
vi.mock("@/lib/leads/activity-emitter", () => atividades);

import { LIMITE_DE_FALHAS, REF_DA_PROPRIEDADE, REF_DA_RESERVA } from "@/lib/hotelaria/avisos";
import { processarEntrega, type PropriedadeLida } from "@/lib/hotelaria/ingestao";
import type { Mapeamento } from "@/lib/hotelaria/mapeamento";

// ─── Dublê do banco ──────────────────────────────────────────────────────────
// Registra cada chamada da RPC e imita o que importa dela: inserção com
// conflito, troca condicionada pela `updated_at` EXATA (texto com microssegundos,
// como o PostgREST devolve) e o `reserva_id` carimbado em cada evento.

type Linha = Record<string, unknown>;
type ChamadaDaRpc = { p_org: string; p_propriedade: string; p_reserva: Linha; p_esperado: string | null; p_eventos: Linha[] };

class Consulta implements PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> {
  op: "select" | "insert" | "update" = "select";
  filtros: Array<[string, unknown]> = [];
  dados: Linha | null = null;
  constructor(private banco: BancoFalso, readonly tabela: string) {}
  select() { return this; }
  eq(coluna: string, valor: unknown) { this.filtros.push([coluna, valor]); return this; }
  is(coluna: string, valor: unknown) { this.filtros.push([coluna, valor]); return this; }
  limit() { return this; }
  insert(linha: Linha) { this.op = "insert"; this.dados = linha; return this; }
  update(patch: Linha) { this.op = "update"; this.dados = patch; return this; }
  maybeSingle() {
    return this.banco.executar(this).then((r) => ({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error }));
  }
  then<A, B>(ok?: ((v: { data: unknown; error: { message: string; code?: string } | null }) => A | PromiseLike<A>) | null, falha?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return this.banco.executar(this).then(ok, falha);
  }
}

class BancoFalso {
  tabelas: Record<string, Linha[]> = { hotelaria_recebimentos: [], hotelaria_reservas: [], hotelaria_propriedades: [], agent_inbox_items: [] };
  rpcs: ChamadaDaRpc[] = [];
  eventosEmitidos: Linha[] = [];
  conflitosForcados = 0;
  falharInsercaoDoRecibo: ((linha: Linha) => boolean) | null = null;
  private relogio = 0;

  from(tabela: string) { return new Consulta(this, tabela); }

  private casa(linha: Linha, filtros: Array<[string, unknown]>) {
    return filtros.every(([c, v]) => (v === null ? linha[c] === null || linha[c] === undefined : linha[c] === v));
  }

  async executar(q: Consulta): Promise<{ data: unknown; error: { message: string; code?: string } | null }> {
    const linhas = (this.tabelas[q.tabela] ??= []);
    if (q.op === "select") return { data: linhas.filter((l) => this.casa(l, q.filtros)).map((l) => ({ ...l })), error: null };
    if (q.op === "update") {
      for (const l of linhas.filter((x) => this.casa(x, q.filtros))) Object.assign(l, q.dados);
      return { data: null, error: null };
    }
    const nova: Linha = { id: `${q.tabela}-${linhas.length + 1}`, ...q.dados };
    if (q.tabela === "hotelaria_recebimentos") {
      if (this.falharInsercaoDoRecibo?.(nova)) throw new Error("conexão caiu");
      if ((nova.estado === "recusado") !== (nova.chave === null || nova.chave === undefined)) {
        return { data: null, error: { message: "hotelaria_recebimentos_chave_so_sem_recusa", code: "23514" } };
      }
      if (nova.estado === "processado" && linhas.some((l) => l.estado === "processado" && l.chave === nova.chave && l.propriedade_id === nova.propriedade_id)) {
        return { data: null, error: { message: "duplicate key", code: "23505" } };
      }
    }
    linhas.push(nova);
    return { data: null, error: null };
  }

  private carimbo() {
    this.relogio += 1;
    return `2026-12-10T10:00:00.${String(123400 + this.relogio).padStart(6, "0")}+00:00`;
  }

  async rpc(nome: string, args: ChamadaDaRpc) {
    expect(nome).toBe("fn_hotelaria_gravar_reserva");
    this.rpcs.push(structuredClone(args));
    if (this.conflitosForcados > 0) {
      this.conflitosForcados -= 1;
      return { data: { conflito: true }, error: null };
    }
    const reservas = this.tabelas.hotelaria_reservas!;
    const gravada = reservas.find((r) => r.propriedade_id === args.p_propriedade && r.external_id === args.p_reserva.external_id);
    let linha: Linha;
    if (args.p_esperado === null) {
      if (gravada) return { data: { conflito: true }, error: null };
      linha = { id: `reserva-${reservas.length + 1}`, organization_id: args.p_org, propriedade_id: args.p_propriedade, ...args.p_reserva, updated_at: this.carimbo() };
      reservas.push(linha);
    } else {
      // A troca condicionada do banco: igualdade EXATA com o que está gravado.
      if (!gravada || gravada.updated_at !== args.p_esperado) return { data: { conflito: true }, error: null };
      Object.assign(gravada, args.p_reserva, { updated_at: this.carimbo() });
      linha = gravada;
    }
    for (const e of args.p_eventos) this.eventosEmitidos.push({ ...e, payload: { ...(e.payload as Linha), reserva_id: linha.id } });
    return { data: { reserva_id: linha.id, updated_at: linha.updated_at }, error: null };
  }
}

// ─── Cenário ─────────────────────────────────────────────────────────────────

const ORG = "11111111-1111-4111-8111-111111111111";
const PROP = "22222222-2222-4222-8222-222222222222";

const mapeamento: Mapeamento = {
  campos: {
    id_externo: { caminho: "id" },
    status: { caminho: "status" },
    chegada: { caminho: "checkin" },
    saida: { caminho: "checkout" },
    "hospede.nome": { caminho: "guest.name" },
    "hospede.telefone": { caminho: "guest.phone" },
    "hospede.email": { caminho: "guest.email" },
    quarto: { caminho: "room" },
    atualizado_em: { caminho: "updated" },
  },
  status: { confirmed: "confirmada", in_house: "hospedada", canceled: "cancelada" },
};

function propriedade(extra: Partial<PropriedadeLida> = {}): PropriedadeLida {
  return {
    id: PROP,
    organization_id: ORG,
    nome: "Pousada do Farol",
    fuso: "America/Sao_Paulo",
    adaptador: "universal",
    mapeamento,
    funil_id: null,
    etapa_por_status: {},
    falhas_seguidas: 0,
    capturando_amostra: false,
    channel_session_id: null,
    ...extra,
  };
}

function entrega(extra: Record<string, unknown> = {}) {
  return {
    id: "R-100",
    status: "confirmed",
    checkin: "2026-12-20",
    checkout: "2026-12-23",
    guest: { name: "Maria Souza", phone: "+5511987654321", email: "maria@example.com" },
    room: "12",
    ...extra,
  };
}

let banco: BancoFalso;
const admin = () => banco as unknown as SupabaseClient;
const processar = (payload: unknown, prop = propriedade()) =>
  processarEntrega(admin(), { propriedade: prop, origem: "webhook", payload, requestId: "req-1" });

beforeEach(() => {
  banco = new BancoFalso();
  banco.tabelas.hotelaria_propriedades!.push({ id: PROP, organization_id: ORG, falhas_seguidas: 0 });
  contatos.encontrarOuCriarContato.mockReset().mockImplementation(async (_a: unknown, _o: string, p: { telefone: string | null; email: string | null }) =>
    p.telefone || p.email ? { id: "contato-1", criado: true } : { id: null, criado: false });
  funil.garantirNegocioDaReserva.mockReset().mockResolvedValue(null);
  atividades.emitLeadActivity.mockReset().mockResolvedValue({ ok: true });
});

describe("processarEntrega", () => {
  it("entrega repetida não emite segundo evento", async () => {
    const r1 = await processar(entrega());
    const r2 = await processar(entrega());
    expect(banco.rpcs).toHaveLength(1);
    expect(banco.rpcs[0]!.p_eventos.map((e) => e.tipo)).toEqual(["hotelaria.reserva_confirmada"]);
    expect(r1.recibos.map((r) => r.estado)).toEqual(["processado"]);
    expect(r2.recibos.map((r) => r.estado)).toEqual(["repetido"]);
    expect(r2.recibos[0]!.reserva_id).toBe("reserva-1");
    expect(banco.eventosEmitidos).toHaveLength(1);
    // A repetida ainda reconcilia o card (idempotente).
    expect(funil.garantirNegocioDaReserva).toHaveBeenCalledTimes(2);
  });

  it("falha depois da gravação não perde o evento nem o duplica", async () => {
    banco.falharInsercaoDoRecibo = (l) => l.estado === "processado";
    await expect(processar(entrega())).rejects.toThrow();
    banco.falharInsercaoDoRecibo = null;
    const r2 = await processar(entrega());
    expect(banco.rpcs).toHaveLength(2);
    expect(banco.rpcs[1]!.p_eventos).toEqual([]);
    expect(r2.recibos.map((r) => r.estado)).toEqual(["processado"]);
    expect(banco.eventosEmitidos).toHaveLength(1);
  });

  it("repassa o updated_at gravado, intacto (microssegundos), como p_esperado", async () => {
    await processar(entrega({ updated: "2026-12-01T10:00:00Z" }));
    const lido = banco.tabelas.hotelaria_reservas![0]!.updated_at as string;
    expect(lido).toMatch(/\.\d{6}\+00:00$/);
    const r = await processar(entrega({ status: "in_house", updated: "2026-12-02T10:00:00Z" }));
    expect(banco.rpcs[1]!.p_esperado).toBe(lido);
    expect(r.recibos.map((x) => x.estado)).toEqual(["processado"]);
    expect(banco.rpcs[1]!.p_eventos.map((e) => e.tipo)).toEqual(["hotelaria.checkin"]);
  });

  it("volta inteira: gravar → ler → atualizar três vezes seguidas, sem conflito", async () => {
    const estados: string[] = [];
    for (const [status, updated] of [["confirmed", "2026-12-01T10:00:00Z"], ["in_house", "2026-12-02T10:00:00Z"], ["canceled", "2026-12-03T10:00:00Z"]]) {
      const r = await processar(entrega({ status, updated }));
      estados.push(r.recibos[0]!.estado);
    }
    expect(estados).toEqual(["processado", "processado", "processado"]);
    expect(banco.rpcs.every((c) => c.p_esperado === null || /\.\d{6}\+00:00$/.test(c.p_esperado))).toBe(true);
    expect(banco.tabelas.hotelaria_reservas![0]!.status).toBe("cancelada");
  });

  it("evento atrasado vira desatualizado e não toca a reserva", async () => {
    await processar(entrega({ status: "in_house", updated: "2026-12-02T10:00:00Z" }));
    const antes = structuredClone(banco.tabelas.hotelaria_reservas![0]);
    const r = await processar(entrega({ status: "confirmed", updated: "2026-12-01T10:00:00Z" }));
    expect(r.recibos).toEqual([{ external_id: "R-100", estado: "desatualizado", reserva_id: "reserva-1" }]);
    expect(banco.rpcs).toHaveLength(1);
    expect(banco.tabelas.hotelaria_reservas![0]).toEqual(antes);
    const recibo = banco.tabelas.hotelaria_recebimentos!.at(-1)!;
    expect(recibo).toMatchObject({ estado: "desatualizado", erro: "versao_antiga" });
  });

  it("sem telefone e sem e-mail: reserva gravada sem contato, sem evento, aviso aberto", async () => {
    const r = await processar(entrega({ guest: { name: "Maria Souza" } }));
    expect(r.recibos.map((x) => x.estado)).toEqual(["processado"]);
    expect(banco.rpcs[0]!.p_reserva.contact_id).toBeNull();
    expect(banco.rpcs[0]!.p_eventos).toEqual([]);
    const avisos = banco.tabelas.agent_inbox_items!;
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatchObject({
      kind: "other",
      severity: "warn",
      status: "open",
      ref_kind: REF_DA_RESERVA,
      ref_id: "reserva-1",
      title: "Reserva sem telefone nem e-mail do hóspede",
      body: "Ninguém consegue falar com Maria Souza (reserva R-100). Peça ao hotel para cadastrar um contato no sistema de reservas.",
    });
    // A mesma reserva de novo (outra versão): o aviso não duplica.
    await processar(entrega({ guest: { name: "Maria Souza" }, room: "14" }));
    expect(banco.tabelas.agent_inbox_items).toHaveLength(1);
  });

  it("três traduções falhas seguidas abrem UM aviso; a quarta não abre outro", async () => {
    const quebrada = entrega({ checkin: undefined });
    let falhas = 0;
    for (let i = 0; i < 4; i++) {
      const r = await processar(quebrada, propriedade({ falhas_seguidas: falhas }));
      expect(r.http).toBe(422);
      expect(r.recibos).toEqual([{ external_id: null, estado: "recusado", reserva_id: null }]);
      expect(r.erros).toEqual([{ indice: 0, campo: "chegada", motivo: "obrigatório" }]);
      falhas = banco.tabelas.hotelaria_propriedades![0]!.falhas_seguidas as number;
      expect(falhas).toBe(i + 1);
      expect(banco.tabelas.agent_inbox_items).toHaveLength(i + 1 >= LIMITE_DE_FALHAS ? 1 : 0);
    }
    const aviso = banco.tabelas.agent_inbox_items![0]!;
    expect(aviso).toMatchObject({ ref_kind: REF_DA_PROPRIEDADE, ref_id: PROP, title: "O hotel Pousada do Farol não está conseguindo enviar reservas" });
    expect(aviso.body).toContain("chegada: obrigatório");
    expect(aviso.body).toContain("Abra Hotelaria › Hotéis › Pousada do Farol › Tradutor para ver o campo que faltou. O aviso some sozinho na próxima reserva aceita.");
    expect(banco.rpcs).toHaveLength(0);
    expect(banco.tabelas.hotelaria_recebimentos!.map((x) => x.chave ?? null)).toEqual([null, null, null, null]);
  });

  it("um recibo recusado por reserva com erro, não um por campo", async () => {
    const prop = propriedade({ mapeamento: { ...mapeamento, lista: "reservas" } });
    const r = await processar({ reservas: [entrega({ checkin: undefined, checkout: undefined }), entrega(), entrega({ id: undefined })] }, prop);
    expect(r.http).toBe(422);
    expect(r.recibos).toHaveLength(2);
    expect(banco.tabelas.hotelaria_recebimentos!.map((x) => x.erro)).toEqual(["chegada: obrigatório; saida: obrigatório", "id_externo: obrigatório"]);
  });

  it("sucesso zera falhas_seguidas e resolve o aviso", async () => {
    banco.tabelas.hotelaria_propriedades![0]!.falhas_seguidas = 5;
    banco.tabelas.agent_inbox_items!.push({ id: "aviso-1", organization_id: ORG, ref_kind: REF_DA_PROPRIEDADE, ref_id: PROP, status: "open" });
    const r = await processar(entrega(), propriedade({ falhas_seguidas: 5 }));
    expect(r.http).toBe(200);
    const prop = banco.tabelas.hotelaria_propriedades![0]!;
    expect(prop.falhas_seguidas).toBe(0);
    expect(prop.ultimo_recebimento_em).toEqual(expect.any(String));
    expect(banco.tabelas.agent_inbox_items![0]!.status).toBe("resolved");
  });

  it("o payload do evento não carrega nome, telefone nem e-mail", async () => {
    await processar(entrega());
    const evento = banco.rpcs[0]!.p_eventos[0]!;
    expect(evento.contact_id).toBe("contato-1");
    expect(Object.keys(evento.payload as Linha)).toEqual(["reserva_id", "propriedade_id", "status", "chegada", "saida", "quarto", "tipo_de_quarto"]);
    const texto = JSON.stringify(banco.eventosEmitidos);
    for (const pii of ["Maria", "+5511987654321", "maria@example.com"]) expect(texto).not.toContain(pii);
    // O banco carimba o id da linha gravada.
    expect(banco.eventosEmitidos[0]!.payload).toMatchObject({ reserva_id: "reserva-1", propriedade_id: PROP, status: "confirmada" });
  });

  it("CAS perdido duas vezes vira recusado sem somar falha", async () => {
    banco.conflitosForcados = 2;
    const r = await processar(entrega());
    expect(banco.rpcs).toHaveLength(2);
    expect(r.http).toBe(200);
    expect(r.recibos).toEqual([{ external_id: "R-100", estado: "recusado", reserva_id: null }]);
    expect(banco.tabelas.hotelaria_recebimentos![0]).toMatchObject({ estado: "recusado", erro: "conflito_de_gravacao", chave: null });
    expect(banco.tabelas.hotelaria_propriedades![0]!.falhas_seguidas).toBe(0);
    expect(banco.eventosEmitidos).toHaveLength(0);
  });

  it("CAS perdido uma vez: relê e grava na segunda", async () => {
    banco.conflitosForcados = 1;
    const r = await processar(entrega());
    expect(banco.rpcs).toHaveLength(2);
    expect(r.recibos.map((x) => x.estado)).toEqual(["processado"]);
    expect(banco.eventosEmitidos).toHaveLength(1);
  });

  it("contato que tem canal mas não pôde ser resolvido não vira reserva sem evento: a entrega falha e é reprocessável", async () => {
    contatos.encontrarOuCriarContato.mockResolvedValueOnce({ id: null, criado: false });
    await expect(processar(entrega())).rejects.toThrow();
    expect(banco.rpcs).toHaveLength(0);
  });

  it("linha do tempo do card: recebida na criação, status e datas depois", async () => {
    funil.garantirNegocioDaReserva.mockResolvedValue("lead-1");
    await processar(entrega({ updated: "2026-12-01T10:00:00Z" }));
    await processar(entrega({ status: "in_house", checkout: "2026-12-24", updated: "2026-12-02T10:00:00Z" }));
    const tipos = atividades.emitLeadActivity.mock.calls.map((c) => c[1].type);
    expect(tipos).toEqual(["hotelaria_reserva_recebida", "hotelaria_status_mudou", "hotelaria_datas_mudaram"]);
    const status = atividades.emitLeadActivity.mock.calls[1]![1];
    expect(status).toMatchObject({ leadId: "lead-1", sourceModule: "hotelaria", reason: "Confirmada → Hospedada", contactId: "contato-1" });
    for (const [, a] of atividades.emitLeadActivity.mock.calls) expect(JSON.stringify(a)).not.toContain("Maria");
  });

  it("canônico (API): valida contra o contrato sem tradutor", async () => {
    const r = await processarEntrega(admin(), {
      propriedade: propriedade({ mapeamento: {} }),
      origem: "api",
      canonico: true,
      requestId: "req-2",
      payload: { id_externo: "A-1", status: "hospedada", chegada: "2026-12-20", saida: "2026-12-21", hospede: { nome: "João", email: "joao@example.com" } },
    });
    expect(r.recibos.map((x) => x.estado)).toEqual(["processado"]);
    expect(banco.rpcs[0]!.p_eventos.map((e) => e.tipo)).toEqual(["hotelaria.checkin"]);
    expect(banco.rpcs[0]!.p_reserva).toMatchObject({ external_id: "A-1", status: "hospedada", currency: "BRL" });
  });
});
