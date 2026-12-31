import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { tabelasEmMemoria } from "@/tests/helpers/tabelas-em-memoria";

import type { CobrancaLida, Instrumento, SituacaoNoGateway } from "./adaptadores/porta";

/** O serviço inteiro contra um gateway de mentira e tabelas que guardam o que se grava. */
const h = vi.hoisted(() => ({
  auditorias: [] as { action: string; metadata: Record<string, unknown> }[],
  ganhos: [] as string[],
  atividades: [] as { type: string; reason: string }[],
  avisos: [] as { titulo: string }[],
}));
vi.mock("@/lib/audit", () => ({ audit: async (a: (typeof h.auditorias)[number]) => void h.auditorias.push(a) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("./confirmar", () => ({ moverParaGanho: async (_: unknown, r: { lead_id: string | null }) => (h.ganhos.push(String(r.lead_id)), { moveu: true }) }));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: async (_: unknown, a: (typeof h.atividades)[number]) => (h.atividades.push(a), { ok: true }) }));
vi.mock("./avisos", () => ({ avisarSobreConta: async () => {}, avisarSobreCobranca: async (_: unknown, _o: string, _i: string, a: { titulo: string }) => void h.avisos.push(a) }));
vi.mock("./conta", () => ({ contaAtiva: async () => CONTA.linha, contaPorId: async () => CONTA.linha, abrirConta: () => CONTA, contasEmUso: async () => [CONTA.linha], conferirConta: async () => ({ lida: false }), aposentarAviso: async () => false, nomeDaConta: () => "Conta" }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));

import { ErroDoProvedor } from "@/lib/erro-do-provedor";
import { ehCodigoPix } from "@/lib/messaging/codigo-pix";

import { darBaixa } from "./baixa";
import { cancelarCobranca } from "./cancelar";
import { cobrancaParaTela, type Cobranca } from "./cobranca";
import { criarCobranca, prazoValido, resolverCriando, CARENCIA_DO_CRIANDO_MS, type PedidoDaCobranca } from "./cobrar";
import { conferirCobranca } from "./conferir";
import type { ContaAberta } from "./conta";
import { rodadaDePagamentos } from "./rodada";

const ORG = "org-1";
const PIX = "000201PIX";

/** O gateway: guarda as cobranças que "existem" do lado de lá. */
const la = new Map<string, CobrancaLida>();
let aoCriar: () => void;
let aoCancelar: (ref: string) => void;
const lida = (over: Partial<CobrancaLida> = {}): CobrancaLida => ({
  provedorRef: "pay_1", referencia: "REF", situacao: "pendente", cobradoCents: 15_000, pagoCents: 0, estornadoCents: 0, pagamentos: [], pagoNoDia: null, venceNoDia: "2026-12-30", ...over,
});
const instrumento = {
  id: "pix_cobranca",
  minimoCents: 500,
  faltaDoPagador: async (_: unknown, p: { documento: string | null }) => (p.documento ? null : "documento"),
  criarCobranca: async (_: unknown, p: { referencia: string; valorCents: number }) => {
    const nova = lida({ provedorRef: `pay_${la.size + 1}`, referencia: p.referencia, cobradoCents: p.valorCents });
    aoCriar();
    la.set(nova.provedorRef, nova);
    return { ...nova, linkUrl: "https://pague/1", pixCopiaECola: PIX };
  },
  buscarPorReferencia: async (_: unknown, r: string) => [...la.values()].filter((c) => c.referencia === r),
  lerCobranca: async (_: unknown, ref: string) => la.get(ref) ?? null,
  lerMeiosDePagar: async () => ({ linkUrl: "https://pague/1", pixCopiaECola: PIX }),
  cancelarCobranca: async (_: unknown, ref: string) => {
    aoCancelar(ref);
    const c = la.get(ref)!;
    if (c.situacao === "paga") return { cancelada: false, lida: c };
    la.set(ref, { ...c, situacao: "cancelada" });
    return { cancelada: true };
  },
} as unknown as Instrumento;
const CONTA = { linha: { id: "conta-1", organization_id: "org-1", provider: "asaas", mode: "producao", is_active: true, prontidao: null, prontidao_em: new Date().toISOString() }, adaptador: { instrumentos: { pix_cobranca: instrumento } }, ctx: {} } as unknown as ContaAberta;

let banco: ReturnType<typeof tabelasEmMemoria>;
const admin = () => banco.cliente as unknown as SupabaseClient;
const linhas = () => banco.tabelas.pagamento_recebimentos as unknown as Cobranca[];
const hoje = () => new Date().toISOString().slice(0, 10);
const pedido = (over: Partial<PedidoDaCobranca> = {}): PedidoDaCobranca => ({
  organizationId: ORG, conversationId: "conv-1", contactId: "contato-1", valorCents: 15_000, descricao: "Consulta", venceEm: hoje(), documento: "24971563792",
  chaveDeIdempotencia: "chave-1", origem: "pessoa", criadoPorUserId: "user-1", ator: { type: "user", id: "user-1" }, requestId: "req", ...over,
});
const eventos = () => banco.rpcs.map((r) => r.args.p_event_type);
/** Só os que viram aviso: o que a própria equipe fez sai marcado, e serve ao follow-up e às automações. */
const pelaEquipe = () => banco.rpcs.filter((r) => (r.args.p_payload as { pela_equipe?: boolean }).pela_equipe).map((r) => r.args.p_event_type);
const noGateway = (situacao: SituacaoNoGateway, pagoCents = 0) => la.set("pay_1", { ...la.get("pay_1")!, situacao, pagoCents, pagamentos: pagoCents ? ["pay_1"] : [] });

beforeEach(() => {
  la.clear();
  aoCriar = () => {};
  aoCancelar = () => {};
  for (const lista of Object.values(h)) lista.length = 0;
  banco = tabelasEmMemoria(
    {
      organizations: [{ id: ORG, timezone: "UTC" }],
      contacts: [{ id: "contato-1", organization_id: ORG, name: "Maria", display_name: null, is_anonymized: false }],
      crm_leads: [{ id: "lead-1", organization_id: ORG, contact_id: "contato-1", status: "open" }],
      pagamento_recebimentos: [],
      vendas_registradas: [],
    },
    { pagamento_recebimentos: ["chave_de_idempotencia"], vendas_registradas: ["id"] },
  );
  // Colunas que o banco deixa nulas e o serviço lê como nulas.
  const inserir = banco.cliente.from;
  banco.cliente.from = (nome) => {
    const q = inserir(nome);
    if (nome === "pagamento_recebimentos") {
      const original = q.insert;
      q.insert = (v) => original({ valor_pago_cents: null, valor_devolvido_cents: null, valida_ate: null, provedor_ref: null, pago_em: null, external_id: null, conferida_em: null, conferir_motivo: null, conta: { mode: "producao" }, ...v });
    }
    return q;
  };
});

describe("criar", () => {
  it("cria uma vez, grava o que o gateway devolveu e nunca guarda o documento", async () => {
    const r = await criarCobranca(admin(), pedido({ leadId: "lead-1" }));
    expect(r).toMatchObject({ ok: true, repetida: false });
    expect(linhas()).toHaveLength(1);
    expect(linhas()[0]).toMatchObject({ status: "pendente", provedor_ref: "pay_1", link_url: "https://pague/1", pix_copia_e_cola: PIX, ao_pagar: "ganhar_negocio" });
    expect(JSON.stringify([linhas(), h.auditorias, h.atividades])).not.toContain("24971563792");
    expect(JSON.stringify([h.auditorias, h.atividades])).not.toMatch(/pague|000201|Consulta/);
  });

  it("o mesmo pedido de novo devolve a mesma cobrança", async () => {
    await criarCobranca(admin(), pedido({ leadId: null }));
    expect(await criarCobranca(admin(), pedido({ leadId: null }))).toMatchObject({ ok: true, repetida: true });
    expect(la.size).toBe(1);
  });

  it("falta de documento, valor baixo e prazo passado não gastam reserva", async () => {
    expect(await criarCobranca(admin(), pedido({ leadId: null, documento: null }))).toMatchObject({ motivo: "falta_documento" });
    expect(await criarCobranca(admin(), pedido({ leadId: null, valorCents: 499 }))).toMatchObject({ motivo: "valor_abaixo_do_minimo", detalhe: { minimo_cents: 500 } });
    expect(await criarCobranca(admin(), pedido({ leadId: null, venceEm: "2020-01-01" }))).toMatchObject({ motivo: "prazo_invalido" });
    expect(await criarCobranca(admin(), pedido({ leadId: "lead-de-outro" }))).toMatchObject({ motivo: "negocio_invalido" });
    expect(linhas()).toHaveLength(0);
  });

  it("recusa clara do gateway encerra a reserva", async () => {
    aoCriar = () => { throw new ErroDoProvedor(400, "invalid_value", false); };
    expect(await criarCobranca(admin(), pedido({ leadId: null }))).toMatchObject({ ok: false, motivo: "gateway_recusou" });
    expect(linhas()[0]!.status).toBe("cancelada");
  });

  it("sem resposta, a reserva espera; a conferência acha pela referência e não cria outra", async () => {
    aoCriar = () => { throw new ErroDoProvedor(null, "sem_resposta", true); };
    expect(await criarCobranca(admin(), pedido({ leadId: null }))).toMatchObject({ ok: false, motivo: "ainda_criando" });
    const reserva = linhas()[0]!;
    expect(reserva.status).toBe("criando");
    // Existia do lado de lá, duas vezes: fica a mais antiga, a outra é apagada.
    la.set("pay_1", lida({ referencia: reserva.referencia }));
    la.set("pay_2", lida({ provedorRef: "pay_2", referencia: reserva.referencia }));
    expect(await resolverCriando(admin(), { ...reserva }, CONTA, "req")).toBe(true);
    expect(linhas()).toHaveLength(1);
    expect(linhas()[0]).toMatchObject({ status: "pendente", provedor_ref: "pay_1" });
    expect(la.get("pay_2")!.situacao).toBe("cancelada");
  });

  it("não achada: espera a carência e só então cancela", async () => {
    aoCriar = () => { throw new ErroDoProvedor(503, "fora", true); };
    await criarCobranca(admin(), pedido({ leadId: null }));
    expect(await resolverCriando(admin(), { ...linhas()[0]! }, CONTA, "req")).toBe(false);
    linhas()[0]!.created_at = new Date(Date.now() - CARENCIA_DO_CRIANDO_MS - 1).toISOString();
    expect(await resolverCriando(admin(), { ...linhas()[0]! }, CONTA, "req")).toBe(true);
    expect(linhas()[0]!.status).toBe("cancelada");
  });
});

describe("conferir", () => {
  const criada = async (over: Partial<PedidoDaCobranca> = {}) => {
    await criarCobranca(admin(), pedido({ leadId: "lead-1", ...over }));
    return { ...linhas()[0]! };
  };

  it("pago igual: marca, fecha o negócio e avisa, uma vez só, mesmo com duas leituras ao mesmo tempo", async () => {
    const c = await criada();
    noGateway("paga", 15_000);
    const [a, b] = await Promise.all([conferirCobranca(admin(), { ...c }, CONTA, "r1"), conferirCobranca(admin(), { ...c }, CONTA, "r2")]);
    expect([a, b].filter((r) => r.ok && r.mudou)).toHaveLength(1);
    expect(linhas()[0]).toMatchObject({ status: "paga", valor_pago_cents: 15_000, external_id: "pay_1", prova: "conferido_no_gateway" });
    expect(h.ganhos).toEqual(["lead-1"]);
    expect(eventos()).toEqual(["pagamento.pago"]);
  });

  it("só registrar não fecha o negócio", async () => {
    const c = await criada({ aoPagar: "so_registrar" });
    noGateway("paga", 15_000);
    await conferirCobranca(admin(), c, CONTA, "r");
    expect(linhas()[0]!.status).toBe("paga");
    expect(h.ganhos).toEqual([]);
  });

  it("a menos fica a conferir sem fechar; completou, fecha", async () => {
    const c = await criada();
    noGateway("paga", 10_000);
    await conferirCobranca(admin(), c, CONTA, "r");
    expect(linhas()[0]).toMatchObject({ status: "a_conferir", conferir_motivo: "a_menor" });
    expect(h.ganhos).toEqual([]);
    noGateway("paga", 15_000);
    await conferirCobranca(admin(), { ...linhas()[0]! }, CONTA, "r");
    expect(linhas()[0]).toMatchObject({ status: "paga", conferir_motivo: null });
    expect(h.ganhos).toEqual(["lead-1"]);
  });

  it("gateway fora do ar não muda nada e pede nova tentativa", async () => {
    const c = await criada();
    const fora = { ...CONTA, adaptador: { instrumentos: { pix_cobranca: { ...instrumento, lerCobranca: async () => { throw new ErroDoProvedor(503, "fora", true); } } } } } as unknown as ContaAberta;
    expect(await conferirCobranca(admin(), c, fora, "r")).toEqual({ ok: false, transitorio: true });
    expect(linhas()[0]!.status).toBe("pendente");
  });

  it("devolvida: muda a situação, avisa uma vez e não mexe no negócio", async () => {
    const c = await criada();
    noGateway("paga", 15_000);
    await conferirCobranca(admin(), c, CONTA, "r");
    la.set("pay_1", { ...la.get("pay_1")!, situacao: "estornada", estornadoCents: 15_000 });
    await conferirCobranca(admin(), { ...linhas()[0]! }, CONTA, "r");
    await conferirCobranca(admin(), { ...linhas()[0]! }, CONTA, "r");
    expect(linhas()[0]).toMatchObject({ status: "estornada", valor_devolvido_cents: 15_000 });
    expect(h.avisos.map((a) => a.titulo)).toEqual([expect.stringContaining("devolvido")]);
    expect(h.ganhos).toEqual(["lead-1"]);
  });

  it("paga e já devolvida em parte na mesma leitura: conta as duas coisas", async () => {
    const c = await criada();
    la.set("pay_1", { ...la.get("pay_1")!, situacao: "paga", pagoCents: 15_000, pagamentos: ["pay_1"], estornadoCents: 5_000 });
    await conferirCobranca(admin(), c, CONTA, "r");
    expect(linhas()[0]).toMatchObject({ status: "paga", valor_pago_cents: 15_000, valor_devolvido_cents: 5_000 });
    expect(eventos()).toEqual(["pagamento.pago"]);
    expect(h.avisos).toHaveLength(1);
  });
});

describe("cancelar", () => {
  const quem = { userId: "user-1", ator: { type: "user", id: "user-1" } as const, requestId: "r" };

  it("cancela lá e aqui, sem avisar a equipe do que ela mesma fez", async () => {
    await criarCobranca(admin(), pedido({ leadId: "lead-1" }));
    expect(await cancelarCobranca(admin(), { ...linhas()[0]! }, quem)).toMatchObject({ ok: true });
    expect(la.get("pay_1")!.situacao).toBe("cancelada");
    expect(linhas()[0]).toMatchObject({ status: "cancelada", cancelada_por_user_id: "user-1" });
    expect(eventos()).toEqual(["pagamento.cancelado"]);
    expect(pelaEquipe()).toEqual(eventos());
  });

  it("o cliente pagou antes: o dinheiro vence e nunca aparece como cancelada", async () => {
    await criarCobranca(admin(), pedido({ leadId: "lead-1" }));
    noGateway("paga", 15_000);
    expect(await cancelarCobranca(admin(), { ...linhas()[0]! }, quem)).toMatchObject({ ok: false, motivo: "nao_esta_aberta" });
    expect(linhas()[0]!.status).toBe("paga");
  });

  it("pago depois de cancelada: a conferir, e o negócio não fecha sozinho", async () => {
    await criarCobranca(admin(), pedido({ leadId: "lead-1" }));
    await cancelarCobranca(admin(), { ...linhas()[0]! }, quem);
    noGateway("paga", 15_000);
    await conferirCobranca(admin(), { ...linhas()[0]! }, CONTA, "r");
    expect(linhas()[0]).toMatchObject({ status: "a_conferir", conferir_motivo: "fora_do_prazo" });
    expect(h.ganhos).toEqual([]);
    expect(eventos()).toEqual(["pagamento.cancelado", "pagamento.a_conferir"]);
    expect(pelaEquipe()).toEqual(["pagamento.cancelado"]);
  });
});

describe("baixa à mão", () => {
  const quem = { userId: "gerente", ator: { type: "user", id: "gerente" } as const, requestId: "r" };

  it("na aberta, apaga no gateway antes e segue o combinado com o negócio", async () => {
    await criarCobranca(admin(), pedido({ leadId: "lead-1" }));
    expect(await darBaixa(admin(), { ...linhas()[0]! }, "recebido_por_fora", quem)).toMatchObject({ ok: true });
    expect(la.get("pay_1")!.situacao).toBe("cancelada");
    expect(linhas()[0]).toMatchObject({ status: "paga", prova: "baixa_manual", baixa_motivo: "recebido_por_fora", baixado_por_user_id: "gerente", valor_pago_cents: 15_000 });
    expect(h.ganhos).toEqual(["lead-1"]);
    // Nada ao cliente nem aviso à equipe do que ela mesma fez.
    expect(eventos()).toEqual(["pagamento.pago"]);
    expect(pelaEquipe()).toEqual(eventos());
    // E se o cliente pagar o código que já tinha, é dinheiro em dobro, contado uma vez.
    noGateway("paga", 15_000);
    await conferirCobranca(admin(), { ...linhas()[0]! }, CONTA, "r");
    await conferirCobranca(admin(), { ...linhas()[0]! }, CONTA, "r");
    expect(linhas()[0]).toMatchObject({ status: "paga", conferir_motivo: "em_dobro", external_id: "pay_1" });
    expect(eventos()).toEqual(["pagamento.pago", "pagamento.a_conferir"]);
  });

  it("gateway fora: a cobrança continua aberta", async () => {
    await criarCobranca(admin(), pedido({ leadId: null }));
    aoCancelar = () => { throw new ErroDoProvedor(503, "fora", true); };
    expect(await darBaixa(admin(), { ...linhas()[0]! }, "recebido_por_fora", quem)).toMatchObject({ ok: false, motivo: "gateway_fora" });
    expect(linhas()[0]!.status).toBe("pendente");
  });

  it("aceita o que chegou a menos, e não aceita cobrança encerrada", async () => {
    await criarCobranca(admin(), pedido({ leadId: "lead-1" }));
    noGateway("paga", 10_000);
    await conferirCobranca(admin(), { ...linhas()[0]! }, CONTA, "r");
    expect(await darBaixa(admin(), { ...linhas()[0]! }, "combinado_com_cliente", quem)).toMatchObject({ ok: true });
    expect(linhas()[0]).toMatchObject({ status: "paga", valor_pago_cents: 10_000, external_id: "pay_1" });
    linhas()[0]!.status = "cancelada";
    expect(await darBaixa(admin(), { ...linhas()[0]! }, "recebido_por_fora", quem)).toMatchObject({ ok: false, motivo: "nao_esta_aberta" });
  });
});

describe("vencer sozinha", () => {
  it("só depois do dia, e só a que pediu: apaga no gateway e avisa", async () => {
    await criarCobranca(admin(), pedido({ leadId: null, venceSozinha: true }));
    expect(linhas()[0]!.valida_ate).toBe(hoje());
    expect((await rodadaDePagamentos(admin(), "r")).vencidas).toBe(0);
    linhas()[0]!.valida_ate = "2020-01-01";
    expect((await rodadaDePagamentos(admin(), "r")).vencidas).toBe(1);
    expect(la.get("pay_1")!.situacao).toBe("cancelada");
    expect(linhas()[0]!.status).toBe("expirada");
    expect(h.avisos).toHaveLength(1);
  });

  it("paga na última hora: vale o dinheiro", async () => {
    await criarCobranca(admin(), pedido({ leadId: null, venceSozinha: true }));
    linhas()[0]!.valida_ate = "2020-01-01";
    noGateway("paga", 15_000);
    expect((await rodadaDePagamentos(admin(), "r")).vencidas).toBe(0);
    expect(linhas()[0]!.status).toBe("paga");
  });
});

it("prazo: hoje até um ano, e só dia que existe", () => {
  expect(prazoValido("2026-12-29", "2026-12-29")).toBe(true);
  expect(prazoValido("2027-12-29", "2026-12-29")).toBe(true);
  expect(prazoValido("2027-12-30", "2026-12-29")).toBe(false);
  expect(prazoValido("2026-12-28", "2026-12-29")).toBe(false);
  expect(prazoValido("2027-02-31", "2026-12-29")).toBe(false);
});

const vendas = () => banco.tabelas.vendas_registradas as { id: string; valor_cents: number; lead_id: string | null }[];

describe("o pagamento vira venda registrada", () => {
  it("uma vez, com o que entrou, antes de fechar o negócio; a devolução inteira a desfaz", async () => {
    await criarCobranca(admin(), pedido({ leadId: "lead-1" }));
    noGateway("paga", 15_000);
    await conferirCobranca(admin(), linhas()[0]!, CONTA, "req");
    await conferirCobranca(admin(), linhas()[0]!, CONTA, "req");
    expect(vendas()).toEqual([expect.objectContaining({ id: linhas()[0]!.id, lead_id: "lead-1", valor_cents: 15_000, data: hoje() })]);
    expect(h.ganhos).toEqual(["lead-1"]);
    la.set("pay_1", { ...la.get("pay_1")!, situacao: "estornada", estornadoCents: 15_000 });
    await conferirCobranca(admin(), linhas()[0]!, CONTA, "req");
    expect(linhas()[0]!.status).toBe("estornada");
    expect(vendas()).toEqual([]);
    expect(h.auditorias.map((a) => a.action)).toEqual(expect.arrayContaining(["venda.registrada", "venda.apagada"]));
  });

  it("dinheiro a conferir só vira venda quando a equipe aceita", async () => {
    await criarCobranca(admin(), pedido({ leadId: "lead-1" }));
    noGateway("paga", 9_000);
    await conferirCobranca(admin(), linhas()[0]!, CONTA, "req");
    expect(linhas()[0]!.status).toBe("a_conferir");
    expect(vendas()).toEqual([]);
    await darBaixa(admin(), linhas()[0]!, "combinado_com_cliente", { userId: "user-1", ator: { type: "user", id: "user-1" }, requestId: "req" });
    expect(vendas()).toEqual([expect.objectContaining({ valor_cents: 9_000 })]);
  });
});

describe("o Pix com a chave da empresa", () => {
  const quem = { userId: "user-1", ator: { type: "user" as const, id: "user-1" }, requestId: "req" };
  const comChave = () => {
    (banco.tabelas.organizations![0] as Record<string, unknown>).settings = { pagamentos: { pix: { chave: "123e4567-e12b-12d1-a456-426655440000", nome: "Clínica", cidade: "Recife" } } };
  };
  const pelaChave = (over: Partial<PedidoDaCobranca> = {}) => pedido({ leadId: "lead-1", documento: null, pelaChaveDaEmpresa: true, venceSozinha: true, ...over });

  it("sem chave cadastrada, recusa sem gravar nada", async () => {
    expect(await criarCobranca(admin(), pelaChave())).toEqual({ ok: false, motivo: "sem_chave_pix" });
    expect(linhas()).toHaveLength(0);
  });

  it("nasce aberta, sem gateway, sem pedir documento e sem vencer sozinha; repetir devolve a mesma", async () => {
    comChave();
    expect(await criarCobranca(admin(), pelaChave())).toMatchObject({ ok: true, repetida: false });
    expect(await criarCobranca(admin(), pelaChave())).toMatchObject({ ok: true, repetida: true });
    expect(la.size).toBe(0);
    const [c] = linhas();
    expect(c).toMatchObject({ status: "pendente", gateway_id: null, provedor: "pix_da_empresa", valida_ate: null });
    expect(ehCodigoPix(c!.pix_copia_e_cola!)).toBe(true);
    expect(cobrancaParaTela({ ...c!, link_url: null })).toMatchObject({ confirmacao_manual: true, cancelavel: true, reenviavel: true, aceita_baixa: true });
  });

  it("a baixa à mão fecha o negócio e registra a venda; o cancelamento só muda a linha", async () => {
    comChave();
    await criarCobranca(admin(), pelaChave());
    expect(await darBaixa(admin(), linhas()[0]!, "conferido_na_conta", quem)).toMatchObject({ ok: true });
    expect(h.ganhos).toEqual(["lead-1"]);
    expect(vendas()).toHaveLength(1);
    expect(await cancelarCobranca(admin(), linhas()[0]!, quem)).toMatchObject({ ok: false, motivo: "nao_esta_aberta" });
    await criarCobranca(admin(), pelaChave({ chaveDeIdempotencia: "chave-2" }));
    expect(await cancelarCobranca(admin(), linhas()[1]!, quem)).toMatchObject({ ok: true });
    expect(linhas()[1]!.status).toBe("cancelada");
  });
});

describe("em aberto no gateway", () => {
  it.each([["pendente", true], ["atrasada", true], ["desconhecida", false], ["contestada", false], ["em_estorno", false]] as const)("%s: %s", async (situacao, emAberto) => {
    await criarCobranca(admin(), pedido({ leadId: null }));
    noGateway(situacao);
    // É o que decide se o lembrete sai: contestada ou não reconhecida continua "pendente" aqui, e não pode ser lembrada.
    expect(await conferirCobranca(admin(), linhas()[0]!, CONTA, "req")).toMatchObject({ ok: true, emAberto });
  });
});

describe("o que falha no caminho do dinheiro", () => {
  const quem = { userId: "user-1", ator: { type: "user" as const, id: "user-1" }, requestId: "req" };

  it("venda que não grava avisa a equipe, e o pagamento continua valendo", async () => {
    await criarCobranca(admin(), pedido({ leadId: "lead-1" }));
    noGateway("paga", 15_000);
    const from = banco.cliente.from;
    banco.cliente.from = (nome) => {
      if (nome === "vendas_registradas") throw new Error("fora do ar");
      return from(nome);
    };
    await conferirCobranca(admin(), linhas()[0]!, CONTA, "req");
    expect(linhas()[0]!.status).toBe("paga");
    expect(h.ganhos).toEqual(["lead-1"]);
    expect(h.avisos.map((a) => a.titulo)).toContain("Um pagamento recebido não entrou nas vendas");
  });

  it("a exclusão no gateway avisa 'cancelada' antes da baixa: o dinheiro recebido vence", async () => {
    await criarCobranca(admin(), pedido({ leadId: "lead-1" }));
    aoCancelar = () => void Object.assign(linhas()[0]!, { status: "cancelada", cancelada_em: new Date().toISOString() });
    const antes = { ...linhas()[0]! };
    expect(await darBaixa(admin(), antes, "recebido_por_fora", quem)).toMatchObject({ ok: true });
    expect(linhas()[0]!).toMatchObject({ status: "paga", cancelada_em: null });
    expect(vendas()).toHaveLength(1);
  });

  it("recusa que é só desta cobrança não para a rodada; chave inválida para", async () => {
    await criarCobranca(admin(), pedido({ leadId: null }));
    const recusa = (status: number) => vi.spyOn(instrumento, "lerCobranca").mockRejectedValueOnce(new ErroDoProvedor(status, "x", false));
    recusa(400);
    expect(await conferirCobranca(admin(), linhas()[0]!, CONTA, "req")).toEqual({ ok: false, transitorio: false, soEsta: true });
    recusa(401);
    expect(await conferirCobranca(admin(), linhas()[0]!, CONTA, "req")).toEqual({ ok: false, transitorio: false });
  });
});
