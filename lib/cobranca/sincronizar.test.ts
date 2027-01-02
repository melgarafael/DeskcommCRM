import { beforeEach, describe, expect, it, vi } from "vitest";

import { argumentos, bancoFalso, filtros, operacao, type BancoFalso, type Cadeia, type Resposta } from "@/tests/helpers/banco-falso-da-cobranca";

import type { AdaptadorDeCobranca, Situacao } from "@/lib/cobranca/provedores/contrato";

const h = vi.hoisted(() => ({ audit: vi.fn(), invalidarOrg: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/auth/cache-curto", () => ({ invalidarOrg: h.invalidarOrg }));
vi.mock("@/lib/cobranca/provedores", () => ({
  adaptador: () => {
    throw new Error("use deps.adaptador no teste");
  },
}));
vi.mock("@/lib/cobranca/emails", () => ({ enviarAvisoAosAdmins: vi.fn() }));
vi.mock("@/lib/cobranca/configuracao", () => ({ toleranciaDias: async () => 7 }));

import { ErroDoProvedor } from "@/lib/cobranca/provedores/contrato";

import { aplicarRegua, sincronizar, type DependenciasDaCobranca } from "./sincronizar";

const ORG = "bbbbbbbb-0000-4000-8000-000000000001";
const AGORA = new Date("2026-10-10T12:00:00Z");
const HORA = 3_600_000;
const ha = (horas: number) => new Date(AGORA.getTime() - horas * HORA).toISOString();

const LINHA = {
  organization_id: ORG, plano_id: "plano-a", plano_agendado_id: null, estado: "ativa", trial_ate: null,
  provedor: "stripe", provedor_cliente_id: "cus_1", provedor_assinatura_id: "sub_1", vencida_desde: null,
  proximo_vencimento: "2026-11-01T00:00:00.000Z", cancela_no_fim: false, prazo_extra_ate: null,
  ultimo_aviso: null, ultimo_aviso_em: null, relida_em: ha(1), link_de_pagamento: null, assinaturas_vivas: 1,
  checkout_url: null, checkout_expira_em: null, updated_at: ha(1),
};

function situacao(p: Partial<Situacao> = {}): Situacao {
  return {
    assinaturaRef: "sub_1", existe: true, assinaturasVivas: 1, cancelada: false, cancelaNoFim: false, emAtraso: false,
    vencidaDesde: null, proximoVencimento: new Date("2026-11-01T00:00:00Z"), jaPagou: true, emTesteNoProvedorAte: null,
    pagamentoSemAssinaturaViva: false, linkDePagamento: null, statusBruto: "active", precoCents: null, ...p,
  };
}

interface Mundo {
  linha: Record<string, unknown> | null;
  /** A linha de `cobranca_planos` que a leitura do preço da conferência devolve. */
  plano: Record<string, unknown> | null;
  org: Record<string, unknown>;
  /** Quantas compare-and-set seguidas perdem; `aoPerder` é o escritor concorrente. */
  casPerdidos: number;
  aoPerder: (() => void) | null;
  avisoGanho: boolean;
  suspensaoAceita: boolean;
  /** `changed` que `fn_reativar_organizacao` devolve; false = outra rodada reativou antes. */
  reativacaoAceita: boolean;
}
let m: Mundo;
let banco: BancoFalso;
const ler = vi.fn<AdaptadorDeCobranca["lerSituacao"]>();
const cancelarNoFim = vi.fn<AdaptadorDeCobranca["cancelarNoFim"]>();
const enviarAviso = vi.fn();

function responder(c: Cadeia): Resposta {
  if (c.tabela === "organizations") return { data: m.org };
  if (c.tabela === "agent_inbox_items") return { data: null };
  if (c.tabela === "cobranca_planos") return { data: m.plano };
  const op = operacao(c);
  if (op === "select") return { data: m.linha };
  const campos = argumentos(c, "update")?.[0] as Record<string, unknown>;
  const ehCompareAndSet = filtros(c).some((f) => f[0] === "or" || (f[0] === "eq" && f[1] === "updated_at"));
  if (ehCompareAndSet && m.casPerdidos > 0) {
    m.casPerdidos -= 1;
    m.aoPerder?.();
    return { data: null };
  }
  if (m.linha) m.linha = { ...m.linha, ...campos };
  return { data: { organization_id: ORG } };
}

function rpc(nome: string): Resposta {
  if (nome === "fn_cobranca_registrar_aviso") return { data: m.avisoGanho };
  if (nome === "fn_cobranca_suspender_se_devendo") return { data: { changed: m.suspensaoAceita } };
  if (nome === "fn_reativar_organizacao") {
    // Como a função SQL: reativar tira a empresa da suspensão por cobrança.
    if (m.reativacaoAceita) m.org = { ...m.org, status: "active", suspended_kind: null };
    return { data: { changed: m.reativacaoAceita } };
  }
  return { data: { changed: true } };
}

const deps = (): DependenciasDaCobranca => ({
  adaptador: () => ({ lerSituacao: ler, cancelarNoFim } as unknown as AdaptadorDeCobranca),
  agora: () => AGORA,
  tolerancia: async () => 7,
  enviarAviso,
});
const rodar = () => sincronizar(banco.cliente as never, ORG, deps());
const escritas = () => banco.cadeias.filter((c) => c.tabela === "cobranca_assinaturas" && operacao(c) === "update");
const rpcs = (nome: string) => banco.rpcs.filter((r) => r.nome === nome);
const acoes = () => h.audit.mock.calls.map((c) => (c[0] as { action: string }).action);

beforeEach(() => {
  vi.clearAllMocks();
  m = {
    linha: { ...LINHA },
    plano: { id: "plano-a", preco_cents: 4990 },
    org: { status: "active", suspended_kind: null, locale: "pt-BR", timezone: "America/Sao_Paulo" },
    casPerdidos: 0,
    aoPerder: null,
    avisoGanho: true,
    suspensaoAceita: true,
    reativacaoAceita: true,
  };
  banco = bancoFalso(responder, rpc);
  ler.mockResolvedValue(situacao());
});

describe("sincronizar", () => {
  it("empresa isenta (sem linha): nada lido do provedor, nada escrito", async () => {
    m.linha = null;
    expect(await rodar()).toEqual({ tipo: "isenta" });
    expect(ler).not.toHaveBeenCalled();
    expect(escritas()).toEqual([]);
  });

  it("sem provedor: não chama o provedor, e a régua transforma o teste vencido em dívida com o aviso final (sem tolerância)", async () => {
    m.linha = { ...LINHA, provedor: null, provedor_cliente_id: null, provedor_assinatura_id: null, estado: "trial", trial_ate: ha(24), assinaturas_vivas: 0, relida_em: null };
    expect(await rodar()).toEqual({ tipo: "sem_provedor", acao: "avisar" });
    expect(ler).not.toHaveBeenCalled();
    expect(argumentos(escritas()[0]!, "update")?.[0]).toMatchObject({ estado: "em_atraso", vencida_desde: ha(24) });
    // O fim do teste sem pagamento NÃO espera a tolerância: o aviso final sai
    // no próprio fim do teste (não no "dia 28"), e fala de teste grátis.
    const aviso = rpcs("fn_cobranca_registrar_aviso")[0]?.args;
    expect(aviso).toMatchObject({ p_org: ORG, p_aviso: "suspende_em_breve", p_severidade: "critical" });
    expect(aviso?.p_corpo).toContain("teste grátis");
    expect(enviarAviso).toHaveBeenCalledOnce();
  });

  it("⭐ #4862 a leitura é PEDIDA com a organização: o Asaas filtra assinatura e cobrança pelo vínculo dela", async () => {
    await rodar();
    // O #4056 acrescentou a referência da assinatura da linha (o Efi lê por ela e
    // não tem cliente); o #4862 acrescentou a organização (o cliente pode ter sido
    // adotado do painel). A leitura leva os dois, e cada provedor ignora o que não usa.
    expect(ler).toHaveBeenCalledWith({ clienteRef: "cus_1", organizacao: ORG, assinaturaRef: "sub_1" });
  });

  it("⭐ trial vencido: aviso final há 49 h passa direto pela tolerância de 7 — suspensa, com mensagem de ASSINAR", async () => {
    m.linha = {
      ...LINHA, provedor: null, provedor_cliente_id: null, provedor_assinatura_id: null,
      estado: "em_atraso", trial_ate: ha(24 * 6), vencida_desde: ha(24 * 6), assinaturas_vivas: 0,
      ultimo_aviso: "suspende_em_breve", ultimo_aviso_em: ha(49), relida_em: null,
    };
    expect(await rodar()).toEqual({ tipo: "sem_provedor", acao: "suspender" });
    expect(ler).not.toHaveBeenCalled();
    expect(rpcs("fn_cobranca_suspender_se_devendo")[0]?.args).toEqual({ p_org: ORG, p_motivo: "Falta de pagamento" });
    const aviso = rpcs("fn_cobranca_registrar_aviso")[0]?.args;
    expect(aviso).toMatchObject({ p_aviso: "suspensa", p_severidade: "critical" });
    expect(aviso?.p_corpo).toContain("Assine em Plano e cobrança para reativar");
    expect(enviarAviso).toHaveBeenCalledOnce();
  });

  it("⭐ leitura aplicada por compare-and-set em relida_em, com o link de pagamento, e a mudança auditada", async () => {
    ler.mockResolvedValue(situacao({ emAtraso: true, statusBruto: "past_due", linkDePagamento: "https://invoice.stripe.com/i/x" }));
    expect(await rodar()).toEqual({ tipo: "aplicada", estado: "em_atraso", mudou: true, acao: "avisar" });
    const cas = escritas()[0]!;
    expect(argumentos(cas, "update")?.[0]).toMatchObject({
      estado: "em_atraso", vencida_desde: AGORA.toISOString(), relida_em: AGORA.toISOString(),
      link_de_pagamento: "https://invoice.stripe.com/i/x", ultimo_erro: null,
    });
    expect(filtros(cas)).toEqual([
      ["eq", "organization_id", ORG],
      ["eq", "updated_at", LINHA.updated_at],
      ["or", `relida_em.is.null,relida_em.lt."${AGORA.toISOString()}"`],
    ]);
    expect(Object.keys(argumentos(cas, "update")?.[0] as object)).not.toContain("plano_agendado_id");
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "cobranca.estado_mudou", organizationId: ORG, metadata: { de: "ativa", para: "em_atraso", status_bruto: "past_due" },
    }));
    expect(enviarAviso.mock.calls[0]?.[3]).toBe("https://invoice.stripe.com/i/x");
  });

  // #2609: a sincronização CONFERE o preço da assinatura no provedor contra o
  // preço do plano gravado. O alvo é o agendado, senão o atual — o mesmo que
  // `troca.ts` leva ao provedor. Divergiu: os dois números vão para o audit.
  it("⭐ #2609 preço da assinatura no provedor ≠ preço do plano gravado: detectado e auditado", async () => {
    ler.mockResolvedValue(situacao({ precoCents: 9990 }));
    expect(await rodar()).toMatchObject({ tipo: "aplicada" });
    expect(acoes()).toContain("cobranca.preco_divergente");
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "cobranca.preco_divergente",
      organizationId: ORG,
      metadata: expect.objectContaining({ plano_id: "plano-a", preco_plano_cents: 4990, preco_provedor_cents: 9990, provedor: "stripe" }),
    }));
  });

  it("#2609 controle: preço do provedor igual ao do plano — nada auditado", async () => {
    ler.mockResolvedValue(situacao({ precoCents: 4990 }));
    expect(await rodar()).toMatchObject({ tipo: "aplicada" });
    expect(acoes()).not.toContain("cobranca.preco_divergente");
  });

  it("⭐ leitura mais velha que a já aplicada é descartada: nada de audit, nada de régua", async () => {
    m.casPerdidos = 2;
    ler.mockResolvedValue(situacao({ emAtraso: true }));
    expect(await rodar()).toEqual({ tipo: "descartada" });
    expect(h.audit).not.toHaveBeenCalled();
    expect(banco.rpcs).toEqual([]);
  });

  it("⭐ outro escritor mudou a linha no meio (troca de plano): relê, recalcula e NÃO apaga plano_agendado_id", async () => {
    m.casPerdidos = 1;
    m.aoPerder = () => {
      m.linha = { ...m.linha!, plano_agendado_id: "plano-b", updated_at: ha(0.5) };
    };
    expect(await rodar()).toMatchObject({ tipo: "aplicada" });
    const segunda = escritas()[1]!;
    expect(filtros(segunda)).toContainEqual(["eq", "updated_at", ha(0.5)]);
    expect(Object.keys(argumentos(segunda, "update")?.[0] as object)).not.toContain("plano_agendado_id");
    expect(m.linha?.plano_agendado_id).toBe("plano-b");
  });

  it("⭐ publicação no meio (a linha ficou sem provedor): a leitura da chave velha é descartada e a linha segue em teste", async () => {
    m.casPerdidos = 1;
    m.aoPerder = () => {
      m.linha = { ...m.linha!, provedor: null, provedor_cliente_id: null, provedor_assinatura_id: null, estado: "trial", relida_em: null, updated_at: ha(0.5) };
    };
    expect(await rodar()).toEqual({ tipo: "descartada" });
    expect(m.linha?.estado).toBe("trial");
    expect(escritas()).toHaveLength(1);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("⭐ provedor fora do ar: grava só o erro, e o estado fica intacto", async () => {
    ler.mockRejectedValue(new ErroDoProvedor(503, "api_error", true));
    expect(await rodar()).toEqual({ tipo: "falhou", erro: "provedor_fora", transitorio: true });
    expect(Object.keys(argumentos(escritas()[0]!, "update")?.[0] as object).sort()).toEqual(["ultimo_erro", "ultimo_erro_em"]);
    expect(banco.rpcs).toEqual([]);
  });

  it("⭐ cliente que não existe na conta nova (chave de outra conta) vira leitura_invalida e o estado fica intacto", async () => {
    ler.mockRejectedValue(new ErroDoProvedor(404, "resource_missing", false));
    expect(await rodar()).toEqual({ tipo: "falhou", erro: "leitura_invalida", transitorio: false });
    expect(argumentos(escritas()[0]!, "update")?.[0]).toEqual({ ultimo_erro: "leitura_invalida", ultimo_erro_em: AGORA.toISOString() });
  });

  it("pagou: volta a ativa, fecha os avisos da régua na Central e reativa a suspensa por cobrança", async () => {
    m.linha = { ...LINHA, estado: "em_atraso", vencida_desde: ha(240), ultimo_aviso: "suspensa", ultimo_aviso_em: ha(24) };
    m.org = { ...m.org, status: "suspended", suspended_kind: "cobranca" };
    expect(await rodar()).toMatchObject({ tipo: "aplicada", estado: "ativa", acao: "reativar" });
    expect(argumentos(escritas()[0]!, "update")?.[0]).toMatchObject({ ultimo_aviso: null, ultimo_aviso_em: null, vencida_desde: null });
    const fechou = banco.cadeias.find((c) => c.tabela === "agent_inbox_items");
    expect(filtros(fechou!)).toEqual([["eq", "organization_id", ORG], ["eq", "kind", "cobranca"], ["is", "ref_kind", null], ["eq", "status", "open"]]);
    expect(rpcs("fn_reativar_organizacao")[0]?.args).toEqual({ p_org: ORG, p_kind_exigido: "cobranca", p_ator: null });
    expect(acoes()).toEqual(["cobranca.estado_mudou", "cobranca.org_reativada"]);
    // O snapshot de autorização em cache cai junto — no processo onde a régua roda.
    expect(h.invalidarOrg).toHaveBeenCalledWith(ORG);
  });

  it("limite passado, aviso final de 49 h e leitura fresca: suspende, registra 'suspensa' e audita", async () => {
    m.linha = { ...LINHA, estado: "em_atraso", vencida_desde: ha(24 * 8), ultimo_aviso: "suspende_em_breve", ultimo_aviso_em: ha(49) };
    ler.mockResolvedValue(situacao({ emAtraso: true, statusBruto: "past_due" }));
    expect(await rodar()).toMatchObject({ acao: "suspender" });
    expect(rpcs("fn_cobranca_suspender_se_devendo")[0]?.args).toEqual({ p_org: ORG, p_motivo: "Falta de pagamento" });
    expect(rpcs("fn_suspender_organizacao")).toEqual([]);
    expect(rpcs("fn_cobranca_registrar_aviso")[0]?.args).toMatchObject({ p_aviso: "suspensa", p_severidade: "critical" });
    expect(acoes()).toContain("cobranca.org_suspensa");
    expect(h.invalidarOrg).toHaveBeenCalledWith(ORG);
  });

  it("⭐ pagou entre a decisão e a suspensão (a função SQL recusa): nada de suspensa, de audit nem de e-mail", async () => {
    m.linha = { ...LINHA, estado: "em_atraso", vencida_desde: ha(24 * 8), ultimo_aviso: "suspende_em_breve", ultimo_aviso_em: ha(49) };
    m.suspensaoAceita = false;
    ler.mockResolvedValue(situacao({ emAtraso: true, statusBruto: "past_due" }));
    expect(await rodar()).toMatchObject({ acao: "nada" });
    expect(acoes()).not.toContain("cobranca.org_suspensa");
    expect(rpcs("fn_cobranca_registrar_aviso")).toEqual([]);
    expect(enviarAviso).not.toHaveBeenCalled();
  });

  it("org redigida com assinatura viva: cancela no provedor uma vez e marca cancela_no_fim", async () => {
    m.org = { ...m.org, status: "redacted", suspended_kind: null };
    expect(await rodar()).toMatchObject({ acao: "cancelar_no_provedor" });
    expect(cancelarNoFim).toHaveBeenCalledWith("sub_1");
    expect(argumentos(escritas().at(-1)!, "update")?.[0]).toMatchObject({ cancela_no_fim: true });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "cobranca.assinatura_cancelada", metadata: { motivo: "org_redigida" } }));
  });

  it("o plano agendado que virou na leitura é auditado como 'aplicado'", async () => {
    m.linha = { ...LINHA, plano_agendado_id: "plano-b", proximo_vencimento: "2026-10-11T00:00:00.000Z" };
    ler.mockResolvedValue(situacao({ proximoVencimento: new Date("2026-11-11T00:00:00Z") }));
    await rodar();
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "cobranca.plano_trocado", metadata: { de: "plano-a", para: "plano-b", quando: "aplicado" },
    }));
  });

  it("aviso que outro processo já deu (a função devolve false): nenhum e-mail", async () => {
    m.avisoGanho = false;
    ler.mockResolvedValue(situacao({ emAtraso: true }));
    expect(await rodar()).toMatchObject({ acao: "nada" });
    expect(enviarAviso).not.toHaveBeenCalled();
  });
  it("⭐ checkout em andamento (reserva sem link, prazo vivo): a leitura NÃO a limpa — a fase 3 do checkout a fecha", async () => {
    m.linha = { ...LINHA, checkout_url: null, checkout_expira_em: new Date(AGORA.getTime() + 2 * 60_000).toISOString() };
    ler.mockResolvedValue(situacao({ assinaturasVivas: 1 }));
    await rodar();
    const campos = argumentos(escritas()[0]!, "update")?.[0] as Record<string, unknown>;
    expect(Object.keys(campos)).not.toContain("checkout_expira_em");
    expect(Object.keys(campos)).not.toContain("checkout_url");
  });

  it("link de checkout já gravado e assinatura viva: a leitura limpa o checkout (ele já foi usado)", async () => {
    m.linha = { ...LINHA, checkout_url: "https://checkout.example.com/x", checkout_expira_em: new Date(AGORA.getTime() + 60 * 60_000).toISOString() };
    ler.mockResolvedValue(situacao({ assinaturasVivas: 1 }));
    await rodar();
    expect(argumentos(escritas()[0]!, "update")?.[0]).toMatchObject({ checkout_url: null, checkout_expira_em: null });
  });

  it("⭐ assinatura que morreu com plano agendado: o agendado é apagado da linha, e o plano atual fica", async () => {
    m.linha = { ...LINHA, plano_agendado_id: "plano-b" };
    ler.mockResolvedValue(situacao({ cancelada: true, existe: false, assinaturasVivas: 0, statusBruto: "canceled" }));
    await rodar();
    const campos = argumentos(escritas()[0]!, "update")?.[0] as Record<string, unknown>;
    expect(campos).toMatchObject({ estado: "cancelada", plano_agendado_id: null });
    expect(Object.keys(campos)).not.toContain("plano_id");
    expect(acoes()).not.toContain("cobranca.plano_trocado");
  });
});

// #2846: o dinheiro da troca proporcional e da entrada paga passa por aqui.
describe("sincronizar — upgrade proporcional", () => {
  const lerPagamento = vi.fn<AdaptadorDeCobranca["lerPagamentoProporcional"]>();
  const trocarPlano = vi.fn<AdaptadorDeCobranca["trocarPlano"]>();
  const expirar = vi.fn<AdaptadorDeCobranca["expirarSessao"]>();
  const depsDoUpgrade = (): DependenciasDaCobranca => ({
    ...deps(),
    adaptador: () => ({ lerSituacao: ler, cancelarNoFim, lerPagamentoProporcional: lerPagamento, trocarPlano, expirarSessao: expirar } as unknown as AdaptadorDeCobranca),
  });
  const rodarUpgrade = () => sincronizar(banco.cliente as never, ORG, depsDoUpgrade());

  beforeEach(() => {
    m.linha = {
      ...LINHA, troca_id: "troca-1", troca_status: "aguardando_pagamento", troca_pagamento_ref: "cs_1",
      plano_troca_pendente_id: "plano-b", pagamento_inicial_pendente: false,
      // O prazo da cobrança: o fim do período em que a conta foi feita.
      troca_reserva_ate: "2026-11-01T00:00:00.000Z",
    };
    m.plano = { id: "plano-b", nome: "Profissional", preco_cents: 9990, intervalo: "mes" };
  });

  it("⭐ pagamento ainda pendente: o plano NÃO muda, o provedor não troca o preço, nada se audita como troca", async () => {
    lerPagamento.mockResolvedValue("pendente");
    await rodarUpgrade();
    expect(lerPagamento).toHaveBeenCalledWith("cs_1");
    expect(trocarPlano).not.toHaveBeenCalled();
    for (const c of escritas()) expect(argumentos(c, "update")?.[0]).not.toHaveProperty("plano_id", "plano-b");
    expect(m.linha).toMatchObject({ plano_id: "plano-a", troca_status: "aguardando_pagamento", plano_troca_pendente_id: "plano-b" });
    expect(acoes()).not.toContain("cobranca.plano_trocado");
  });

  it("pago: troca o preço no provedor, aplica o plano novo e audita (o controle do caso acima)", async () => {
    lerPagamento.mockResolvedValue("pago");
    await rodarUpgrade();
    expect(trocarPlano).toHaveBeenCalledWith({ assinaturaRef: "sub_1", plano: { id: "plano-b", nome: "Profissional", precoCents: 9990, intervalo: "mes" } });
    expect(m.linha).toMatchObject({ plano_id: "plano-b", troca_status: null, plano_troca_pendente_id: null });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "cobranca.plano_trocado", metadata: { de: "plano-a", para: "plano-b", quando: "upgrade_proporcional_pago" },
    }));
  });
  it("⭐ não pago e com o prazo vencido: a cobrança morre no provedor e sai da linha — não fica pagável nem trava a próxima troca", async () => {
    m.linha = { ...m.linha!, troca_reserva_ate: ha(1) };
    lerPagamento.mockResolvedValue("pendente");
    await rodarUpgrade();
    expect(expirar).toHaveBeenCalledWith("cs_1");
    expect(trocarPlano).not.toHaveBeenCalled();
    expect(m.linha).toMatchObject({ plano_id: "plano-a", troca_id: null, troca_status: null, troca_pagamento_ref: null });
  });

  it("controle: não pago e no prazo — a cobrança segue viva", async () => {
    lerPagamento.mockResolvedValue("pendente");
    await rodarUpgrade();
    expect(expirar).not.toHaveBeenCalled();
    expect(m.linha).toMatchObject({ troca_id: "troca-1", troca_status: "aguardando_pagamento" });
  });

  it("vencida e o provedor não confirma a expiração: a linha NÃO esquece a cobrança (ela ainda pode ser paga)", async () => {
    m.linha = { ...m.linha!, troca_reserva_ate: ha(1) };
    lerPagamento.mockResolvedValue("pendente");
    expirar.mockRejectedValueOnce(new ErroDoProvedor(503, "api_error", true));
    await rodarUpgrade();
    expect(m.linha).toMatchObject({ troca_id: "troca-1", troca_status: "aguardando_pagamento" });
  });

  it("⭐ pago FORA do prazo: o plano só vale na próxima cobrança paga (agendado): ela foi calculada para um período que já acabou", async () => {
    m.linha = { ...m.linha!, troca_reserva_ate: ha(1) };
    lerPagamento.mockResolvedValue("pago");
    await rodarUpgrade();
    expect(trocarPlano).toHaveBeenCalledOnce();
    expect(m.linha).toMatchObject({ plano_id: "plano-a", plano_agendado_id: "plano-b", troca_id: null });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "cobranca.plano_trocado", metadata: { de: "plano-a", para: "plano-b", quando: "upgrade_proporcional_pago_fora_do_prazo" },
    }));
  });

  it("⭐ pago e o provedor recusa de vez a troca de preço (assinatura cancelada no meio): a diferença foi paga, o plano vale, e a recusa fica auditada", async () => {
    lerPagamento.mockResolvedValue("pago");
    trocarPlano.mockRejectedValueOnce(new ErroDoProvedor(400, "resource_missing", false));
    await rodarUpgrade();
    expect(m.linha).toMatchObject({ plano_id: "plano-b", troca_id: null });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "cobranca.plano_trocado", metadata: expect.objectContaining({ preco_no_provedor: "recusado" }),
    }));
  });

  it("pago e o provedor fora do ar: nada aplicado agora, a próxima leitura tenta de novo", async () => {
    lerPagamento.mockResolvedValue("pago");
    trocarPlano.mockRejectedValueOnce(new ErroDoProvedor(503, "api_error", true));
    await rodarUpgrade();
    expect(m.linha).toMatchObject({ plano_id: "plano-a", troca_id: "troca-1", troca_status: "aguardando_pagamento" });
  });
});

describe("sincronizar — entrada paga (plano sem dias de teste)", () => {
  beforeEach(() => {
    // Como o gatilho da 0679 a deixa: teste de 0 dias, suspensa por cobrança.
    m.linha = { ...LINHA, estado: "trial", trial_ate: ha(2), proximo_vencimento: null, pagamento_inicial_pendente: true, assinaturas_vivas: 0 };
    m.org = { ...m.org, status: "suspended", suspended_kind: "cobranca" };
  });

  it("⭐ sem pagamento confirmado no provedor: continua suspensa e a entrada continua pendente", async () => {
    ler.mockResolvedValue(situacao({ existe: false, jaPagou: false, assinaturasVivas: 1, proximoVencimento: null, statusBruto: "ACTIVE:sem_pagamento" }));
    const r = await rodar();
    expect(r).not.toMatchObject({ acao: "reativar" });
    expect(rpcs("fn_reativar_organizacao")).toEqual([]);
    for (const c of escritas()) expect(argumentos(c, "update")?.[0]).not.toHaveProperty("pagamento_inicial_pendente");
    expect(m.linha).toMatchObject({ pagamento_inicial_pendente: true });
  });

  it("quem aguarda a entrada não recebe aviso de suspensão por inadimplência", async () => {
    ler.mockResolvedValue(situacao({ existe: false, jaPagou: false, assinaturasVivas: 1, proximoVencimento: null, statusBruto: "ACTIVE:sem_pagamento" }));
    await rodar();
    expect(rpcs("fn_cobranca_registrar_aviso")).toEqual([]);
    expect(enviarAviso).not.toHaveBeenCalled();
  });

  it("pagamento confirmado: a entrada deixa de estar pendente e o acesso volta", async () => {
    ler.mockResolvedValue(situacao());
    expect(await rodar()).toMatchObject({ tipo: "aplicada", estado: "ativa", acao: "reativar" });
    expect(rpcs("fn_reativar_organizacao")[0]?.args).toEqual({ p_org: ORG, p_kind_exigido: "cobranca", p_ator: null });
    expect(m.linha).toMatchObject({ pagamento_inicial_pendente: false, estado: "ativa" });
  });

  it("⭐ #5800: o PRIMEIRO pagamento recebe o aviso de boas-vindas, não o de reativação", async () => {
    // O provedor confirma o pagamento e informa o início do período pago: é o
    // que distingue "a entrada chegou" de "ainda esperando pagar".
    ler.mockResolvedValue(situacao({ periodoPagoDesde: new Date("2026-10-10T11:30:00Z") }));
    await rodar();
    expect(enviarAviso).toHaveBeenCalledOnce();
    const texto = enviarAviso.mock.calls[0]?.[2] as {
      titulo: string; corpo: string; caminhoDoBotao?: { rotulo: string; caminho: string };
    };
    expect(texto.titulo).toBe("Pagamento confirmado: seu CRM está liberado");
    expect(texto.corpo).toBe("Recebemos o seu pagamento. Entre no CRM para conectar o WhatsApp e configurar o seu assistente.");
    // Nada de "voltou a funcionar" nem de conversas que chegaram na suspensão:
    // este cliente nunca viu o produto funcionar.
    expect(texto.corpo).not.toContain("suspensão");
    expect(texto.titulo).not.toBe("Sua conta foi liberada");
    // O botão leva ao app, e não à tela de cobrança.
    expect(texto.caminhoDoBotao).toEqual({ rotulo: "Entrar no CRM", caminho: "/app" });
  });

  it("#5800: o aviso não sai duas vezes, e a entrada é reconhecida depois dele", async () => {
    ler.mockResolvedValue(situacao({ periodoPagoDesde: new Date("2026-10-10T11:30:00Z") }));
    await rodar();
    const depoisDoPrimeiro = { ...m.linha };
    await rodar();
    expect(enviarAviso).toHaveBeenCalledOnce();
    expect(depoisDoPrimeiro).toMatchObject({ pagamento_inicial_pendente: false, estado: "ativa" });
    expect(m.linha).toMatchObject({ pagamento_inicial_pendente: false });
  });

  it("#5800: rodada concorrente reativou primeiro — nenhum e-mail duplicado e a entrada é reconhecida", async () => {
    // A rodada do cron leu a linha com a entrada AINDA pendente e o período já
    // pago, então escolheu o mesmo texto de boas-vindas; esta passada já
    // encontra a empresa ativa. Nada a enviar, mas a marca não pode ficar.
    ler.mockResolvedValue(situacao({ periodoPagoDesde: new Date("2026-10-10T11:30:00Z") }));
    m.org = { ...m.org, status: "active", suspended_kind: null };
    await rodar();
    expect(enviarAviso).not.toHaveBeenCalled();
    expect(m.linha).toMatchObject({ pagamento_inicial_pendente: false });
  });

  it("#5800: a reativação perdeu a corrida (a empresa ainda parecia suspensa) — nenhum e-mail e a entrada é reconhecida", async () => {
    // Esta passada leu a empresa suspensa e decidiu reativar, mas outra rodada
    // reativou entre a leitura e a chamada: `fn_reativar_organizacao` devolve
    // changed=false. Quem mandou o aviso foi a outra.
    ler.mockResolvedValue(situacao({ periodoPagoDesde: new Date("2026-10-10T11:30:00Z") }));
    m.reativacaoAceita = false;
    await rodar();
    expect(rpcs("fn_reativar_organizacao")).toHaveLength(1);
    expect(enviarAviso).not.toHaveBeenCalled();
    expect(m.linha).toMatchObject({ pagamento_inicial_pendente: false });
  });

  it("sem provedor (ninguém pagou nada): a régua não reativa", async () => {
    m.linha = { ...m.linha, provedor: null, provedor_cliente_id: null, provedor_assinatura_id: null, relida_em: null };
    const r = await rodar();
    expect(r).toMatchObject({ tipo: "sem_provedor" });
    expect(r).not.toMatchObject({ acao: "reativar" });
    expect(rpcs("fn_reativar_organizacao")).toEqual([]);
  });
});

describe("#5800 — atraso quitado continua recebendo o texto de reativação", () => {
  it("quem estava suspenso por atraso e paga lê 'Sua conta foi liberada'", async () => {
    m.linha = {
      ...LINHA, estado: "em_atraso", vencida_desde: ha(24 * 10), pagamento_inicial_pendente: false,
      periodo_pago_desde: ha(24 * 40), ultimo_aviso: "suspensa", ultimo_aviso_em: ha(24 * 3),
    };
    m.org = { ...m.org, status: "suspended", suspended_kind: "cobranca" };
    ler.mockResolvedValue(situacao({ periodoPagoDesde: new Date("2026-10-10T11:30:00Z") }));
    expect(await rodar()).toMatchObject({ tipo: "aplicada", estado: "ativa", acao: "reativar" });
    const texto = enviarAviso.mock.calls[0]?.[2] as { titulo: string; corpo: string; caminhoDoBotao?: unknown };
    expect(texto.titulo).toBe("Sua conta foi liberada");
    expect(texto.corpo).toBe("Recebemos o pagamento e tudo voltou a funcionar. As conversas que chegaram durante a suspensão estão na Central, para revisão.");
    // O botão do e-mail continua o de cobrança: este aviso não pede caminho próprio.
    expect(texto.caminhoDoBotao).toBeUndefined();
  });

  it("pagamento atrasado que NÃO é o primeiro (entrada já reconhecida há meses) mantém o texto de reativação", async () => {
    m.linha = {
      ...LINHA, estado: "em_atraso", vencida_desde: ha(24 * 4), pagamento_inicial_pendente: false,
      periodo_pago_desde: ha(24 * 400), ultimo_aviso: "suspensa", ultimo_aviso_em: ha(24 * 5),
    };
    m.org = { ...m.org, status: "suspended", suspended_kind: "cobranca" };
    ler.mockResolvedValue(situacao({ periodoPagoDesde: new Date("2026-10-10T11:30:00Z") }));
    expect(await rodar()).toMatchObject({ acao: "reativar" });
    expect((enviarAviso.mock.calls[0]?.[2] as { titulo: string }).titulo).toBe("Sua conta foi liberada");
  });
});

describe("primeiro pagamento pendente não é inadimplência", () => {
  it("cron/retry sem provedor mantém bloqueio e não envia aviso nem altera a dívida", async () => {
    m.linha = { ...LINHA, estado: "trial", pagamento_inicial_pendente: true, periodo_pago_desde: null,
      provedor: null, provedor_cliente_id: null, provedor_assinatura_id: null, assinaturas_vivas: 0, trial_ate: ha(1) };
    m.org = { ...m.org, status: "suspended", suspended_kind: "cobranca" };
    await rodar(); await rodar();
    expect(enviarAviso).not.toHaveBeenCalled();
    expect(rpcs("fn_cobranca_registrar_aviso")).toEqual([]);
    expect(rpcs("fn_reativar_organizacao")).toEqual([]);
    expect(m.linha.estado).toBe("trial");
  });
  it("cadastro com fatura pendente no Asaas também não manda lembrete em retries", async () => {
    m.linha = { ...LINHA, estado: "em_atraso", pagamento_inicial_pendente: true, periodo_pago_desde: null,
      trial_ate: ha(1), vencida_desde: ha(1), ultimo_aviso: null, ultimo_aviso_em: null };
    m.org = { ...m.org, status: "suspended", suspended_kind: "cobranca" };
    ler.mockResolvedValue(situacao({ existe: false, jaPagou: false, emAtraso: false, periodoPagoDesde: null }));
    await rodar(); await rodar();
    expect(enviarAviso).not.toHaveBeenCalled();
    expect(rpcs("fn_cobranca_registrar_aviso")).toEqual([]);
    expect(rpcs("fn_reativar_organizacao")).toEqual([]);
  });
});

it("inadimplência real já suspensa envia uma vez quando a deduplicação concede o aviso", async () => {
  m.linha = { ...LINHA, estado: "em_atraso", pagamento_inicial_pendente: false, periodo_pago_desde: ha(24 * 40),
    provedor: null, provedor_cliente_id: null, vencida_desde: ha(24 * 10), ultimo_aviso: null, ultimo_aviso_em: null };
  m.org = { ...m.org, status: "suspended", suspended_kind: "cobranca" };
  await rodar(); m.avisoGanho = false; await rodar();
  expect(enviarAviso).toHaveBeenCalledOnce();
  expect(rpcs("fn_cobranca_registrar_aviso")).toHaveLength(2);
  expect(rpcs("fn_reativar_organizacao")).toEqual([]);
});

describe("teste com cartão no Polar", () => {
  const FIM = new Date("2026-10-13T10:00:00Z");
  const noTeste = (p: Partial<Situacao> = {}) =>
    situacao({ existe: false, jaPagou: false, proximoVencimento: FIM, emTesteNoProvedorAte: FIM, periodoPagoDesde: null, statusBruto: "trialing", precoCents: 7900, ...p });
  const impostoPorFora = vi.fn<NonNullable<AdaptadorDeCobranca["impostoPorFora"]>>();
  const rodarNoPolar = () =>
    sincronizar(banco.cliente as never, ORG, {
      ...deps(),
      adaptador: () => ({ lerSituacao: ler, cancelarNoFim, impostoPorFora } as unknown as AdaptadorDeCobranca),
    });

  beforeEach(() => {
    impostoPorFora.mockResolvedValue(false);
    m.linha = { ...LINHA, provedor: "polar", estado: "trial", trial_ate: FIM.toISOString(), periodo_pago_desde: null };
    // O preço do plano foi editado depois: quem já assinou segue pagando o dele.
    m.plano = { preco_cents: 9900, moeda: "USD" };
    m.org = { ...m.org, locale: "es", timezone: "America/Asuncion" };
    ler.mockResolvedValue(noTeste());
  });

  it("⭐ a 3 dias da cobrança: Central e e-mail, no idioma da empresa, com o preço da assinatura dela", async () => {
    expect(await rodarNoPolar()).toMatchObject({ estado: "trial", acao: "avisar" });
    expect(rpcs("fn_cobranca_registrar_aviso")[0]?.args).toMatchObject({
      p_aviso: "trial_acabando", p_severidade: "info", p_titulo: "Tu prueba gratis termina el 13 de octubre",
    });
    const texto = enviarAviso.mock.calls[0]?.[2] as { corpo: string };
    expect(texto.corpo).toContain("se cobran US$79 a tu tarjeta");
  });

  it("passada que só leu o banco não promete valor nenhum: espera a próxima leitura do provedor", async () => {
    expect(await aplicarRegua(banco.cliente as never, ORG, deps())).toBe("nada");
    expect(enviarAviso).not.toHaveBeenCalled();
  });

  it("quem acabou de cancelar não lê que será cobrado, e o aviso velho sai da Central", async () => {
    m.linha = { ...m.linha, ultimo_aviso: "trial_acabando", ultimo_aviso_em: ha(5) };
    ler.mockResolvedValue(noTeste({ cancelaNoFim: true }));
    expect(await rodarNoPolar()).toMatchObject({ acao: "nada" });
    expect(enviarAviso).not.toHaveBeenCalled();
    expect(banco.cadeias.some((c) => c.tabela === "agent_inbox_items" && operacao(c) === "update")).toBe(true);
  });

  it("não deu para saber do imposto: nada é gravado nem enviado, a próxima rodada tenta de novo", async () => {
    impostoPorFora.mockRejectedValue(new ErroDoProvedor(503, "fora", true));
    await expect(rodarNoPolar()).rejects.toBeInstanceOf(ErroDoProvedor);
    expect(rpcs("fn_cobranca_registrar_aviso")).toEqual([]);
    expect(enviarAviso).not.toHaveBeenCalled();
  });
});
