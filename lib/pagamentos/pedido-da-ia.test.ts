import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { tabelasEmMemoria } from "@/tests/helpers/tabelas-em-memoria";

import { emOrdemDeEscrita } from "@/lib/agent-engine/agent/fila-de-envio";
import { CHANNEL_PROVIDER_SOCIAL, DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels/capabilities";
import { ErroDoProvedor } from "@/lib/erro-do-provedor";
import { ehCodigoPix } from "@/lib/messaging/codigo-pix";

import type { CobrancaLida, Instrumento } from "./adaptadores/porta";

/** O pedido da IA contra o serviço de verdade, com gateway e entrega de mentira. */
const h = vi.hoisted(() => ({
  comHumano: false,
  semConta: false,
  avisos: [] as { titulo: string }[],
  entrega: { contactId: "contato-1", impedimento: null as string | null, channelSessionId: "canal-1", porTelefone: true, provider: null as string | null },
}));
vi.mock("@/lib/audit", () => ({ audit: async () => {} }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: async () => ({ ok: true }) }));
vi.mock("@/lib/escalacao/assunto-comercial", () => ({ comercialExigeHumanoViaSupabase: async () => h.comHumano }));
vi.mock("@/lib/i18n/idioma-do-aviso", async (original) => ({ ...(await original<object>()), idiomaDoAviso: async () => "pt-BR" }));
vi.mock("./avisos", () => ({
  avisarSobreConta: async (_: unknown, _o: string, a: { titulo: string }) => void h.avisos.push(a),
  avisarSobreCobranca: async (_: unknown, _o: string, _i: string, a: { titulo: string }) => void h.avisos.push(a),
}));
vi.mock("./conta", () => ({ contaAtiva: async () => (h.semConta ? null : CONTA.linha), contaPorId: async () => CONTA.linha, abrirConta: () => CONTA }));
vi.mock("./entregar", async (original) => ({ ...(await original<object>()), prepararEntrega: async () => h.entrega }));

import { cancelarCobranca } from "./cancelar";
import { lerCobranca, type Cobranca } from "./cobranca";
import { criarCobranca } from "./cobrar";
import type { ContaAberta } from "./conta";
import { solicitarPagamento, type OQueCobrar, type PedidoDaIa } from "./pedido-da-ia";
import { vencerSugestoes } from "./sugestao";

const ORG = "org-1";
const la = new Map<string, CobrancaLida>();
const instrumento = {
  minimoCents: 500,
  faltaDoPagador: async (_: unknown, p: { documento: string | null }) => (p.documento ? null : "documento"),
  criarCobranca: async (_: unknown, p: { referencia: string; valorCents: number }) => {
    const nova = { provedorRef: `pay_${la.size + 1}`, referencia: p.referencia, situacao: "pendente", cobradoCents: p.valorCents, pagoCents: 0, estornadoCents: 0, pagamentos: [], pagoNoDia: null, venceNoDia: null } as unknown as CobrancaLida;
    la.set(nova.provedorRef, nova);
    return { ...nova, linkUrl: `https://pague/${la.size}`, pixCopiaECola: null };
  },
  cancelarCobranca: async () => ({ cancelada: true }),
} as unknown as Instrumento;
const CONTA = { linha: { id: "conta-1", organization_id: ORG, provider: "asaas", mode: "producao" }, adaptador: { instrumentos: { pix_cobranca: instrumento } }, ctx: {} } as unknown as ContaAberta;

let banco: ReturnType<typeof tabelasEmMemoria>;
let entregues: string[][];
const admin = () => banco.cliente as unknown as SupabaseClient;
const linhas = () => banco.tabelas.pagamento_recebimentos as unknown as Cobranca[];
const itens = (codigo = "CONS", quantidade = 1): OQueCobrar => ({ tipo: "itens", itens: [{ codigo, quantidade }] });
const combinado: OQueCobrar = { tipo: "valor_combinado", valorCents: 100, descricao: "Desconto" };
const pedir = (oque: OQueCobrar, over: Partial<PedidoDaIa> = {}) =>
  solicitarPagamento(admin(), {
    organizationId: ORG, conversationId: "conv-1", contactId: "contato-1", agentId: "agente-1", ator: { type: "ai_agent", id: "t", agent_id: "agente-1" } as PedidoDaIa["ator"],
    requestId: "job", oque, documento: "24971563792", entregar: async (_id, textos) => (entregues.push([...textos]), true), ...over,
  });
const novaMensagem = (id: string) => void banco.tabelas.messages!.unshift({ id, organization_id: ORG, conversation_id: "conv-1", direction: "inbound" });
const porPessoa = { userId: "user-1", ator: { type: "user", id: "user-1" } as const, requestId: "r" };

beforeEach(() => {
  la.clear();
  entregues = [];
  h.comHumano = false;
  h.semConta = false;
  CONTA.linha.mode = "producao";
  h.avisos.length = 0;
  h.entrega = { contactId: "contato-1", impedimento: null, channelSessionId: "canal-1", porTelefone: true, provider: DEFAULT_CHANNEL_PROVIDER };
  banco = tabelasEmMemoria(
    {
      organizations: [{ id: ORG, timezone: "UTC", settings: { pagamentos: { prazo_dias: 3 } } }],
      contacts: [{ id: "contato-1", organization_id: ORG, name: "Maria", display_name: null, is_anonymized: false }],
      crm_leads: [{ id: "lead-1", organization_id: ORG, contact_id: "contato-1", status: "open" }],
      ai_agents: [{ id: "agente-1", organization_id: ORG, name: "Lia", cobranca_freada_em: null, cobranca_religada_em: null }],
      messages: [{ id: "msg-1", organization_id: ORG, conversation_id: "conv-1", direction: "inbound" }],
      catalog_products: [
        { organization_id: ORG, codigo: "CONS", nome: "Consulta", preco_cents: 15_000, moeda: "BRL", ativo: true },
        { organization_id: ORG, codigo: "ZERO", nome: "Brinde", preco_cents: 0, moeda: "BRL", ativo: true },
        { organization_id: "org-2", codigo: "ALHEIO", nome: "De outra empresa", preco_cents: 1, moeda: "BRL", ativo: true },
      ],
      crm_proposals: [],
      pagamento_recebimentos: [],
    },
    { pagamento_recebimentos: ["chave_de_idempotencia"] },
  );
  const inserir = banco.cliente.from;
  banco.cliente.from = (nome) => {
    const q = inserir(nome);
    if (nome === "pagamento_recebimentos") {
      const original = q.insert;
      q.insert = (v) => original({ gateway_id: null, valor_pago_cents: null, valor_devolvido_cents: null, provedor_ref: null, criado_por_user_id: null, enviado_em: null, conta: { mode: "producao" }, ...v });
    }
    return q;
  };
});

describe("o servidor decide o preço", () => {
  it("cobra o catálogo, entrega e não devolve link ao modelo", async () => {
    const r = await pedir(itens("CONS", 2));
    expect(r).toMatchObject({ situacao: "a_caminho", valor_cents: 30_000 });
    expect(JSON.stringify(r)).not.toContain("https://");
    expect(linhas()[0]).toMatchObject({ status: "pendente", descricao: "2x Consulta", origem: "ia", criado_por_agente_id: "agente-1", criado_por_user_id: null, ao_pagar: "so_registrar" });
    expect(linhas()[0]!.enviado_em).not.toBeNull();
    expect(linhas()[0]!.valida_ate).toBe(new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10));
    expect(entregues[0]![0]).toContain("https://pague/1");
  });

  it("produto de outra empresa, sem preço ou inexistente não cobra", async () => {
    expect(await pedir(itens("ALHEIO"))).toMatchObject({ motivo: "item_nao_encontrado" });
    expect(await pedir(itens("ZERO"))).toMatchObject({ motivo: "item_sem_preco" });
    expect(linhas()).toHaveLength(0);
  });

  it("valor combinado nunca chega ao gateway e não vira lastro do que o agente diz", async () => {
    const r = await pedir(combinado);
    expect(r).toMatchObject({ situacao: "a_equipe_confirma" });
    expect(r).not.toHaveProperty("valor_cents");
    expect(la.size).toBe(0);
    expect(linhas()[0]).toMatchObject({ status: "sugerida", gateway_id: null });
    novaMensagem("msg-2");
    await pedir(combinado);
    expect(linhas()).toHaveLength(1);
    expect(h.avisos).toHaveLength(1);
  });

  it("proposta aceita: cobra o total, fecha o negócio dela, e não cobra de novo o que já foi pago", async () => {
    expect(await pedir({ tipo: "proposta_aceita" })).toMatchObject({ motivo: "sem_proposta_aceita" });
    banco.tabelas.crm_proposals!.push({ id: "prop-1", organization_id: ORG, contact_id: "contato-1", status: "aceita", lead_id: "lead-1", titulo: "Reforma", total_cents: 90_000, moeda: "BRL", lead: { status: "open" } });
    expect(await pedir({ tipo: "proposta_aceita" })).toMatchObject({ situacao: "a_caminho", valor_cents: 90_000 });
    expect(linhas()[0]).toMatchObject({ proposta_id: "prop-1", lead_id: "lead-1", ao_pagar: "ganhar_negocio" });
    linhas()[0]!.status = "paga";
    novaMensagem("msg-2");
    expect(await pedir({ tipo: "proposta_aceita" })).toMatchObject({ situacao: "ja_paga" });
    expect(la.size).toBe(1);
  });
});

describe("quando não cobra", () => {
  it.each([
    ["valores_com_a_equipe", () => void (h.comHumano = true)],
    ["conversa_de_grupo", () => void (h.entrega.impedimento = "conversa_de_grupo")],
    ["fora_da_conversa", () => void (h.entrega.contactId = "contato-2")],
    ["sem_pedido", () => void (banco.tabelas.messages!.length = 0)],
  ])("%s", async (motivo, preparar) => {
    preparar();
    expect(await pedir(itens())).toMatchObject({ permitido: false, motivo });
    expect(linhas()).toHaveLength(0);
  });

  it("no chat do site, sem número, proposta e valor combinado ficam com a equipe", async () => {
    h.entrega.porTelefone = false;
    banco.tabelas.crm_proposals!.push({ id: "prop-1", organization_id: ORG, contact_id: "contato-1", status: "aceita", lead_id: "lead-1", titulo: "Reforma", total_cents: 90_000, moeda: "BRL", lead: { status: "open" } });
    const r = await pedir({ tipo: "proposta_aceita" });
    expect(r).toMatchObject({ permitido: false, motivo: "canal_sem_numero" });
    expect(JSON.stringify(r)).not.toContain("900");
    expect(await pedir(combinado)).toMatchObject({ permitido: false, motivo: "canal_sem_numero" });
    expect(linhas()).toHaveLength(0);
  });

  it("falta de CPF pede o CPF e não gasta a vez da mensagem", async () => {
    expect(await pedir(itens(), { documento: null })).toMatchObject({ motivo: "falta_documento" });
    expect(await pedir(itens())).toMatchObject({ situacao: "a_caminho" });
  });
});

describe("não cobra em dobro", () => {
  it("o turno repetido e o 'manda de novo' reentregam a mesma cobrança", async () => {
    await pedir(itens());
    await pedir(itens());
    novaMensagem("msg-2");
    await pedir(itens());
    expect(la.size).toBe(1);
    expect(entregues).toHaveLength(3);
  });

  const proposta = (lead = "open") =>
    void banco.tabelas.crm_proposals!.push({ id: "prop-1", organization_id: ORG, contact_id: "contato-1", status: "aceita", lead_id: "lead-1", titulo: "Reforma", total_cents: 90_000, moeda: "BRL", lead: { status: lead } });

  it("a proposta aberta em outra conversa é reentregue, mesmo com o título mudado", async () => {
    proposta();
    await pedir({ tipo: "proposta_aceita" });
    linhas()[0]!.conversation_id = "conv-9";
    banco.tabelas.crm_proposals![0]!.titulo = "Reforma da sala";
    novaMensagem("msg-2");
    expect(await pedir({ tipo: "proposta_aceita" })).toMatchObject({ situacao: "a_caminho" });
    linhas()[0]!.status = "criando";
    expect(await pedir({ tipo: "proposta_aceita" })).toMatchObject({ situacao: "a_equipe_confirma" });
    expect(la.size).toBe(1);
    expect(linhas()).toHaveLength(1);
  });

  it("negócio encerrado, ou já cobrado por uma pessoa, só vira sugestão", async () => {
    proposta("won");
    expect(await pedir({ tipo: "proposta_aceita" })).toMatchObject({ situacao: "a_equipe_confirma" });
    linhas().length = 0;
    banco.tabelas.crm_proposals!.length = 0;
    proposta();
    await pedir(itens());
    Object.assign(linhas()[0]!, { origem: "pessoa", lead_id: "lead-1", status: "paga" });
    novaMensagem("msg-2");
    expect(await pedir({ tipo: "proposta_aceita" })).toMatchObject({ situacao: "a_equipe_confirma" });
    expect(la.size).toBe(1);
  });

  it("uma cobrança por mensagem do cliente", async () => {
    await pedir(itens());
    expect(await pedir(itens("CONS", 2))).toMatchObject({ motivo: "ja_cobrou_nesta_mensagem" });
    expect(la.size).toBe(1);
  });

  it("a mensagem que não saiu avisa a equipe e não diz ao cliente que saiu", async () => {
    expect(await pedir(itens(), { entregar: async () => false })).toMatchObject({ situacao: "a_equipe_confirma" });
    expect(linhas()[0]).toMatchObject({ status: "pendente", enviado_em: null });
    expect(h.avisos).toHaveLength(1);
  });
});

describe("a sugestão", () => {
  const promover = (sugestao: Cobranca, chave = "chave-da-pessoa") =>
    criarCobranca(admin(), {
      sugestao, organizationId: ORG, conversationId: "conv-1", contactId: "contato-1", leadId: null, valorCents: 12_000, descricao: "Combinado", venceEm: new Date().toISOString().slice(0, 10),
      documento: "24971563792", chaveDeIdempotencia: chave, origem: "ia", criadoPorUserId: "user-1", ator: { type: "user", id: "user-1" }, requestId: "r",
    });

  it("vira a cobrança na mesma linha, com o que a pessoa submeteu, e só uma vez", async () => {
    await pedir(combinado);
    const s = (await lerCobranca(admin(), ORG, linhas()[0]!.id))!;
    const [a, b] = await Promise.all([promover(s, "c1"), promover(s, "c2")]);
    expect([a, b].filter((r) => r.ok)).toHaveLength(1);
    expect([a, b].find((r) => !r.ok)).toMatchObject({ motivo: "sugestao_ja_decidida" });
    expect(la.size).toBe(1);
    expect(linhas()).toHaveLength(1);
    expect(linhas()[0]).toMatchObject({ status: "pendente", valor_cents: 12_000, criado_por_user_id: "user-1", criado_por_agente_id: "agente-1" });
  });

  it("some depois de 24 horas, sem tocar o gateway", async () => {
    await pedir(combinado);
    expect(await vencerSugestoes(admin(), "r")).toBe(0);
    linhas()[0]!.created_at = new Date(Date.now() - 25 * 3_600_000).toISOString();
    expect(await vencerSugestoes(admin(), "r")).toBe(1);
    expect(linhas()[0]!.status).toBe("expirada");
  });
});

describe("o freio", () => {
  it("três cancelamentos da equipe e o agente passa a só sugerir; descartar sugestão não conta", async () => {
    await pedir(combinado);
    await cancelarCobranca(admin(), { ...linhas()[0]! }, porPessoa);
    for (const n of [2, 3, 4]) {
      expect(banco.tabelas.ai_agents![0]!.cobranca_freada_em).toBeNull();
      novaMensagem(`msg-${n}`);
      await pedir(itens());
      await cancelarCobranca(admin(), { ...linhas().at(-1)! }, porPessoa);
    }
    expect(banco.tabelas.ai_agents![0]!.cobranca_freada_em).not.toBeNull();
    novaMensagem("msg-5");
    expect(await pedir(itens())).toMatchObject({ situacao: "a_equipe_confirma", valor_cents: 15_000 });
    expect(la.size).toBe(3);
  });
});

describe("um pedido, uma cobrança (revisão de 29/12)", () => {
  const cemReais = { ...combinado, valorCents: 10_000 } as OQueCobrar;
  const aprovar = async (valorCents: number, leadId: string | null = null) => {
    const sugestao = (await lerCobranca(admin(), ORG, linhas().at(-1)!.id))!;
    return criarCobranca(admin(), {
      sugestao, organizationId: ORG, conversationId: "conv-1", contactId: "contato-1", leadId, valorCents, descricao: sugestao.descricao!, venceEm: new Date().toISOString().slice(0, 10),
      documento: "24971563792", chaveDeIdempotencia: "p1", origem: "ia", criadoPorUserId: "user-1", ator: { type: "user", id: "user-1" }, requestId: "r",
    });
  };
  const frear = () => void (banco.tabelas.ai_agents![0]!.cobranca_freada_em = new Date().toISOString());

  it("a que o gateway ainda não confirmou segura a próxima mensagem", async () => {
    const espia = vi.spyOn(instrumento, "criarCobranca").mockRejectedValueOnce(new Error("sem resposta"));
    await pedir(itens());
    novaMensagem("msg-2");
    expect(await pedir(itens())).toMatchObject({ situacao: "a_equipe_confirma" });
    expect(linhas().map((l) => l.status)).toEqual(["criando"]);
    expect(espia).toHaveBeenCalledTimes(1);
    espia.mockRestore();
  });

  it("outra conversa do mesmo contato recebe a mesma cobrança", async () => {
    await pedir(itens());
    banco.tabelas.messages!.unshift({ id: "m-9", organization_id: ORG, conversation_id: "conv-2", direction: "inbound" });
    expect(await pedir(itens(), { conversationId: "conv-2" })).toMatchObject({ situacao: "a_caminho" });
    expect(linhas()).toHaveLength(1);
  });

  it("agente freado e valor já aprovado: 'manda de novo' reentrega, não sugere outra", async () => {
    await pedir(cemReais);
    expect(await aprovar(10_000)).toMatchObject({ ok: true });
    frear();
    novaMensagem("msg-2");
    expect(await pedir(cemReais)).toMatchObject({ situacao: "a_caminho" });
    expect(linhas()).toHaveLength(1);
  });

  it.each(["lead-1", null])("sinal pago (negócio %s) não quita a proposta: o resto vai para uma pessoa, mesmo com o agente solto", async (negocio) => {
    banco.tabelas.crm_proposals!.push({ id: "prop-1", organization_id: ORG, contact_id: "contato-1", status: "aceita", lead_id: "lead-1", titulo: "Reforma", total_cents: 90_000, moeda: "BRL", lead: { status: "open" } });
    frear();
    await pedir({ tipo: "proposta_aceita" });
    expect(await aprovar(30_000, negocio)).toMatchObject({ ok: true });
    linhas()[0]!.status = "paga";
    banco.tabelas.ai_agents![0]!.cobranca_freada_em = null;
    novaMensagem("msg-2");
    expect(await pedir({ tipo: "proposta_aceita" })).toMatchObject({ situacao: "a_equipe_confirma" });
    expect(la.size).toBe(1);
  });

  it("a mesma cobrança já aberta com o Pix da empresa é reentregue, não duplicada no gateway", async () => {
    await pedir(itens());
    Object.assign(linhas()[0]!, { gateway_id: null, provedor: "pix_da_empresa", conta: null });
    novaMensagem("msg-2");
    expect(await pedir(itens())).toMatchObject({ situacao: "a_caminho" });
    expect(linhas()).toHaveLength(1);
    expect(la.size).toBe(1);
  });

  it("cancelar cobranças de teste não freia o agente", async () => {
    for (const n of [2, 3, 4]) {
      novaMensagem(`t-${n}`);
      await pedir(itens());
      const c = linhas().at(-1)!;
      c.conta = { mode: "teste" };
      await cancelarCobranca(admin(), { ...c }, porPessoa);
    }
    expect(banco.tabelas.ai_agents![0]!.cobranca_freada_em).toBeNull();
  });
});

describe("pela chave Pix da empresa", () => {
  const comChave = () => void ((banco.tabelas.organizations![0]!.settings as { pagamentos: Record<string, unknown> }).pagamentos.pix = { chave: "123e4567-e12b-12d1-a456-426655440000", nome: "Clinica", cidade: "Recife" });
  const recusar = (e: Error) => vi.spyOn(instrumento, "criarCobranca").mockRejectedValueOnce(e);
  const naoAprovada = () => new ErroDoProvedor(400, "conta_nao_aprovada", false);

  it("sem conta: cobra sem pedir CPF, entrega só o código e avisa quem confere", async () => {
    h.semConta = true;
    expect(await pedir(itens())).toMatchObject({ permitido: false, motivo: "sem_conta" });
    comChave();
    const r = await pedir(itens(), { documento: null });
    expect(r).toMatchObject({ situacao: "a_caminho", valor_cents: 15_000 });
    expect(JSON.stringify(r)).toContain("nunca diga que ele foi recebido");
    expect(JSON.stringify(r)).not.toContain("123e4567");
    expect(linhas()[0]).toMatchObject({ status: "pendente", provedor: "pix_da_empresa", gateway_id: null, origem: "ia" });
    expect(entregues[0]![0]).not.toContain("https://");
    expect(ehCodigoPix(entregues[0]![1]!)).toBe(true);
    expect(h.avisos.map((a) => a.titulo)).toEqual(["A IA cobrou {valor} pela chave Pix da empresa"]);
  });

  // O pedido do comprovante segue o canal que GUARDA o arquivo, não o número: o Instagram
  // não tem número e guarda o anexo; o chat do site não tem número e só recebe texto.
  it.each([
    [DEFAULT_CHANNEL_PROVIDER, true, true],
    [CHANNEL_PROVIDER_SOCIAL, false, true],
    ["webchat", false, false],
  ])("%s: sai o código do item, e só pede o comprovante onde o canal guarda o arquivo", async (provider, porTelefone, pedeComprovante) => {
    h.semConta = true;
    h.entrega.porTelefone = porTelefone;
    h.entrega.provider = provider;
    comChave();
    expect(await pedir(itens(), { documento: null })).toMatchObject({ situacao: "a_caminho", valor_cents: 15_000 });
    expect(ehCodigoPix(entregues[0]![1]!)).toBe(true);
    expect(entregues[0]![0]!.includes("mande o comprovante por aqui")).toBe(pedeComprovante);
  });

  it("sem conta, o valor combinado continua com uma pessoa", async () => {
    h.semConta = true;
    comChave();
    expect(await pedir(combinado)).toMatchObject({ situacao: "a_equipe_confirma" });
    expect(linhas()[0]).toMatchObject({ status: "sugerida", provedor: "pix_da_empresa" });
  });

  it("o gateway recusou: cai na chave, diz o motivo à equipe, e a mesma mensagem não cobra duas vezes", async () => {
    comChave();
    recusar(naoAprovada());
    expect(await pedir(itens())).toMatchObject({ situacao: "a_caminho" });
    expect(await pedir(itens())).toMatchObject({ situacao: "a_caminho" });
    expect(await pedir(itens("CONS", 2))).toMatchObject({ motivo: "ja_cobrou_nesta_mensagem" });
    expect(linhas().map((l) => l.status)).toEqual(["cancelada", "pendente"]);
    expect(la.size).toBe(0);
    expect(h.avisos[0]).toMatchObject({ titulo: "O meio de pagamento recusou uma cobrança da IA", valores: { codigo: "conta_nao_aprovada" } });
  });

  it("recusa sem código ainda avisa a equipe", async () => {
    comChave();
    recusar(new ErroDoProvedor(400, "", false));
    await pedir(itens());
    expect(h.avisos[0]).toMatchObject({ titulo: "O meio de pagamento recusou uma cobrança da IA", valores: { codigo: "recusado" } });
  });

  // A segunda chamada entra depois de a recusa soltar a chave do pedido e antes de a cobrança pela chave Pix ser gravada.
  it.each([
    ["com a fila do turno sai uma", true, 1],
    ["sem ela sairiam duas (controle)", false, 2],
  ])("duas chamadas da mesma mensagem: %s", async (_, comFila, abertas) => {
    comChave();
    recusar(new ErroDoProvedor(429, "rate_limit", true));
    const cobrar = { crm_solicitar_pagamento: { execute: () => pedir(itens()) } };
    const { execute } = (comFila ? (emOrdemDeEscrita(cobrar as never) as unknown as typeof cobrar) : cobrar).crm_solicitar_pagamento;
    let segunda: Promise<unknown> | null = null;
    const from = banco.cliente.from;
    banco.cliente.from = (nome) => {
      const q = from(nome);
      const insert = q.insert;
      q.insert = (v) => {
        if (segunda || !String((v as Record<string, unknown>).chave_de_idempotencia).endsWith(":chave")) return insert(v);
        const s = (segunda = execute());
        const espera = async () => {
          await Promise.race([s, new Promise((r) => setTimeout(r, 50))]);
          return insert(v).select().single();
        };
        return { select: () => ({ single: espera }) } as never;
      };
      return q;
    };
    await execute();
    await segunda;
    expect(segunda).not.toBeNull();
    expect(linhas().filter((c) => c.status !== "cancelada")).toHaveLength(abertas);
  });

  it("chave cadastrada depois da recusa vale na mesma mensagem do cliente", async () => {
    recusar(naoAprovada());
    expect(await pedir(itens())).toMatchObject({ motivo: "gateway_recusou" });
    comChave();
    recusar(naoAprovada());
    expect(await pedir(itens())).toMatchObject({ situacao: "a_caminho" });
  });

  it("conta consertada depois da recusa: a mesma mensagem cobra pelo gateway", async () => {
    recusar(naoAprovada());
    await pedir(itens());
    expect(await pedir(itens())).toMatchObject({ situacao: "a_caminho" });
    expect(la.size).toBe(1);
  });

  it("gateway que não respondeu não cai na chave: a cobrança pode existir lá", async () => {
    comChave();
    recusar(new ErroDoProvedor(null, "sem_resposta", true));
    expect(await pedir(itens())).toMatchObject({ situacao: "a_equipe_confirma" });
    expect(linhas().map((l) => l.status)).toEqual(["criando"]);
    expect(entregues).toHaveLength(0);
  });

  it("conta de teste recusada nunca manda o Pix de verdade", async () => {
    comChave();
    CONTA.linha.mode = "teste";
    recusar(naoAprovada());
    expect(await pedir(itens())).toMatchObject({ motivo: "gateway_recusou" });
    expect(entregues).toHaveLength(0);
  });

  it("cancelar no prazo pesa no freio; arrumar as vencidas não", async () => {
    h.semConta = true;
    comChave();
    const tresCanceladas = async (prefixo: string, venceEm?: string) => {
      for (const n of [1, 2, 3]) {
        novaMensagem(`${prefixo}-${n}`);
        await pedir(itens());
        const c = linhas().at(-1)!;
        if (venceEm) c.vence_em = venceEm;
        await cancelarCobranca(admin(), { ...c }, porPessoa);
      }
    };
    await tresCanceladas("velha", "2020-01-01");
    expect(banco.tabelas.ai_agents![0]!.cobranca_freada_em).toBeNull();
    await tresCanceladas("nova");
    expect(banco.tabelas.ai_agents![0]!.cobranca_freada_em).not.toBeNull();
  });

  it("cancelar às 22h do último dia ainda é no prazo, pelo relógio da empresa", async () => {
    h.semConta = true;
    comChave();
    banco.tabelas.organizations![0]!.timezone = "America/Sao_Paulo";
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-31T01:00:00Z") });
    try {
      for (const n of [1, 2, 3]) {
        novaMensagem(`tarde-${n}`);
        await pedir(itens());
        const c = linhas().at(-1)!;
        c.vence_em = "2026-12-30";
        await cancelarCobranca(admin(), { ...c }, porPessoa);
      }
    } finally {
      vi.useRealTimers();
    }
    expect(banco.tabelas.ai_agents![0]!.cobranca_freada_em).not.toBeNull();
  });

  it("a que ficou sem resposta e a conferência encerrou cai na chave, sem dizer que houve recusa", async () => {
    comChave();
    recusar(new ErroDoProvedor(null, "sem_resposta", true));
    await pedir(itens());
    Object.assign(linhas()[0]!, { status: "cancelada", cancelada_em: new Date().toISOString() });
    expect(await pedir(itens())).toMatchObject({ situacao: "a_caminho" });
    expect(la.size).toBe(0);
    expect(h.avisos.map((a) => a.titulo)).toEqual(["A IA cobrou {valor} pela chave Pix da empresa"]);
  });
});
