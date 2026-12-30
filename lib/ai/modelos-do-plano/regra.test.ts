import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoFalso, operacao, type Cadeia, type Resposta } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({ lista: null as string | null, cobranca: true }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: async () => ({ fonte: "banco", valor: h.lista }) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => h.cobranca, moduloLigadoComMemo: async () => h.cobranca }));

import {
  classificadorDoRoteadorForaDoPlano,
  CORTE_DO_HISTORICO,
  esquecerMemoDoPlanoNaExecucao,
  RECUSA_DO_MODELO_FORA_DO_PLANO_A_PARTIR_DE,
  lerListaDeModelos,
  modeloDoPlanoNaExecucao,
  modeloForaDoPlanoForaDoGate,
  modelosDoPlano,
  modelosExtras,
  versaoForaDoPlano,
  type ModelosDaVersao,
} from "./regra";

const LUNA: ModelosDaVersao = { provider: "openai", model: "gpt-5.6-luna", credential_id: null, operator_enabled: false, operator_model: null };
const SONNET: ModelosDaVersao = { ...LUNA, provider: "anthropic", model: "claude-sonnet-5-5" };

let assinatura: { organization_id: string } | null;
let chaves: { id: string; provider?: string }[];
/** O rastro de credencial criada/apagada na auditoria, por provedor. */
let rastro: { provider: string }[];
let noAr: ModelosDaVersao | null;
let erroEm: string | null;
let extras: unknown;
let padraoAtual: string;
let molde: string | null;
let catalogo: Array<Record<string, unknown>>;
/** As linhas de `llm_calls` da empresa. O dublê APLICA os filtros da consulta, como o PostgREST. */
let historico: Array<Record<string, unknown>>;
const RESPOSTA_ANTIGA = { organization_id: "org", provider: "openai", model: "gpt-6-pro", status: "ok", created_at: "2026-12-01T10:00:00.000Z", legacy_invocation_id: null };
function filtrar(c: Cadeia, linhas: Array<Record<string, unknown>>) {
  return linhas.filter((l) =>
    c.passos.every((p) => {
      const [coluna, valor] = p.args as [string, unknown];
      if (p.metodo === "eq") return l[coluna] === valor;
      if (p.metodo === "lt") return String(l[coluna]) < String(valor);
      if (p.metodo === "is") return valor === null ? l[coluna] === null || l[coluna] === undefined : l[coluna] === valor;
      return true;
    }),
  );
}
const MOLDE = "molde";
const responder = (c: Cadeia): Resposta => {
  if (c.tabela === erroEm) return { data: null, error: { code: "08006", message: "caiu" } } as Resposta;
  const eq = (coluna: string) => c.passos.find((p) => p.metodo === "eq" && p.args[0] === coluna)?.args[1];
  if (c.tabela === "cobranca_assinaturas") return { data: assinatura };
  // A consulta por id devolve só a chave daquele id: a que não está em `chaves` não serve.
  if (c.tabela === "ai_provider_credentials") {
    const doProvedor = chaves.filter((k) => k.provider === undefined || eq("provider") === undefined || k.provider === eq("provider"));
    return { data: eq("id") === undefined ? doProvedor : doProvedor.filter((k) => k.id === eq("id")) };
  }
  if (c.tabela === "api_audit_log") return { data: rastro.filter((r) => r.provider === eq("metadata->>provider") && eq("organization_id") === "org") };
  if (c.tabela === "organizations" && eq("id") === MOLDE) return { data: { settings: { llm: { provider: "openai", default_model: "gpt-do-molde" } } } };
  if (c.tabela === "organizations") return { data: { settings: { llm: { provider: "openai", default_model: padraoAtual }, modelos_extras: extras } } };
  if (c.tabela === "platform_settings") return { data: { molde_de_ia_org_id: molde } };
  if (c.tabela === "ai_purpose_bindings") return { data: [{ model_id: "gpt-da-funcao-do-molde" }] };
  if (c.tabela === "ai_models") return { data: eq("is_default_for_provider") ? catalogo.filter((m) => m.is_default_for_provider) : catalogo };
  if (c.tabela === "llm_calls") return { data: filtrar(c, historico).map(() => ({ id: "antiga" })) };
  if (c.tabela === "ai_agents") return { data: { published_version_id: noAr ? "v1" : null } };
  if (c.tabela === "ai_agent_versions") return { data: noAr };
  return { data: null };
};
const banco = () => bancoFalso(responder).cliente as never;
const fora = (v: ModelosDaVersao) => versaoForaDoPlano(banco(), "org", "agente", v);

beforeEach(() => {
  h.lista = "openai/gpt-5.6-luna,anthropic/claude-haiku-5-5";
  h.cobranca = true;
  assinatura = { organization_id: "org" };
  chaves = [];
  noAr = LUNA;
  erroEm = null;
  extras = undefined;
  padraoAtual = "gpt-5.6-luna";
  molde = null;
  catalogo = [];
  historico = [];
  rastro = [];
  esquecerMemoDoPlanoNaExecucao();
});

describe("versaoForaDoPlano", () => {
  it("⭐ trocar para o modelo caro com a chave da instalação é recusado", async () => {
    expect(await fora(SONNET)).toBe(true);
    expect(await fora(LUNA)).toBe(false);
  });
  it("⭐ o operador é o segundo modelo que a versão gasta", async () => {
    const comOperador = { ...LUNA, operator_model: "gpt-6-pro" };
    expect(await fora({ ...comOperador, operator_enabled: true })).toBe(true);
    expect(await fora({ ...comOperador, operator_enabled: false })).toBe(false);
  });
  it("com chave própria, a da versão ou a da empresa, usa qualquer um", async () => {
    chaves = [{ id: "minha" }];
    expect(await fora({ ...SONNET, credential_id: "minha" })).toBe(false);
    chaves = [];
    chaves = [{ id: "k" }];
    expect(await fora(SONNET)).toBe(false);
  });
  it("⭐ quem já atende com o modelo continua podendo mudar as instruções", async () => {
    noAr = SONNET;
    expect(await fora(SONNET)).toBe(false);
    noAr = { ...SONNET, credential_id: "minha" }; // pagava ela; agora pagaria a instalação
    expect(await fora(SONNET)).toBe(true);
  });
  it("⭐ chave escolhida que não serve (desativada, não conferida, de outro provedor) não libera", async () => {
    chaves = [{ id: "outra" }];
    noAr = null;
    expect(await fora({ ...SONNET, credential_id: "desligada" })).toBe(true);
  });
  it("primeira publicação: sem nada no ar, vale a lista", async () => {
    noAr = null;
    expect(await fora(SONNET)).toBe(true);
    expect(await fora(LUNA)).toBe(false);
  });
});

describe("modelosDoPlano", () => {
  it.each<[string, () => void]>([
    ["lista vazia", () => { h.lista = null; }],
    ["cobrança desligada", () => { h.cobranca = false; }],
    ["empresa isenta", () => { assinatura = null; }],
  ])("%s: sem limite", async (_nome, preparar) => {
    preparar();
    expect(await modelosDoPlano(banco(), "org", "openai")).toBeNull();
    expect(await fora(SONNET)).toBe(false);
  });
  it("⭐ o molde de IA não libera nada: é uma empresa, e quem a administra grava as funções dela", async () => {
    h.lista = "anthropic/claude-haiku-5-5";
    noAr = null;
    molde = MOLDE;
    expect(await fora({ ...LUNA, model: "gpt-do-molde" })).toBe(true);
    expect(await fora({ ...LUNA, model: "gpt-da-funcao-do-molde" })).toBe(true);
  });
  it("⭐ o padrão do catálogo e o literal do gatilho de criação também são de nascimento", async () => {
    h.lista = "openai/gpt-5.6-luna";
    noAr = null;
    catalogo = [{ model_id: "claude-curado", is_default_for_provider: true, supports_tools: true }];
    expect(await fora({ ...SONNET, model: "claude-curado" })).toBe(false);
    expect(await fora({ ...SONNET, model: "claude-sonnet-4-6" })).toBe(false);
  });
  it("⭐ o padrão ATUAL não conta sozinho: trocá-lo não o põe no plano", async () => {
    h.lista = "anthropic/claude-haiku-5-5";
    noAr = null;
    expect(await fora(LUNA)).toBe(true);
  });
  it("⭐ o modelo liberado só para esta empresa vale, e só ele", async () => {
    extras = ["anthropic/claude-sonnet-5-5"];
    expect(await fora(SONNET)).toBe(false);
    expect(await fora({ ...SONNET, model: "claude-opus-5-5" })).toBe(true);
  });
  it("extras estragados no banco não derrubam nem liberam", () => {
    for (const lixo of [null, {}, { modelos_extras: "a/b" }]) expect(modelosExtras(lixo)).toEqual([]);
    expect(modelosExtras({ modelos_extras: ["a/b", 3] })).toEqual(["a/b"]);
  });
  it("⭐ banco fora do ar não libera a troca", async () => {
    erroEm = "cobranca_assinaturas";
    await expect(fora(SONNET)).rejects.toThrow("assinatura ilegível");
    erroEm = "organizations";
    await expect(fora(SONNET)).rejects.toThrow("empresa ilegível");
    erroEm = "ai_provider_credentials";
    await expect(fora(SONNET)).rejects.toThrow("chave própria ilegível");
  });
  it("lê a lista com espaços e repetidos", () => {
    expect(lerListaDeModelos(" a/b , a/b,, c/d ")).toEqual(["a/b", "c/d"]);
    expect(lerListaDeModelos(null)).toEqual([]);
  });
});

describe("modeloDoPlanoNaExecucao (na hora de responder, com a chave da instalação)", () => {
  const ANTES = new Date("2027-01-10T00:00:00.000Z");
  const DEPOIS = new Date("2027-02-01T00:00:00.000Z");
  const decidir = (model: string, origem = "agente_publicado", agora = ANTES, provider = "openai") =>
    modeloDoPlanoNaExecucao(banco(), { orgId: "org", provider, model, origem, agora });

  it("⭐ fora do plano e sem histórico → recusar já", async () => {
    expect(await decidir("gpt-6-pro")).toEqual({ acao: "recusar", modelo: "openai/gpt-6-pro" });
  });
  it("⭐ com resposta ok antes do corte → avisar até a data, recusar depois", async () => {
    historico = [RESPOSTA_ANTIGA];
    expect(await decidir("gpt-6-pro")).toEqual({ acao: "avisar", modelo: "openai/gpt-6-pro" });
    expect(await decidir("gpt-6-pro", "agente_publicado", DEPOIS)).toEqual({ acao: "recusar", modelo: "openai/gpt-6-pro" });
  });
  it("⭐ o corte e o prazo são datas fixas", () => {
    expect(CORTE_DO_HISTORICO).toBe("2026-12-30T00:00:00.000Z");
    expect(RECUSA_DO_MODELO_FORA_DO_PLANO_A_PARTIR_DE).toBe("2027-02-01T00:00:00.000Z");
  });
  it.each<[string, Record<string, unknown>]>([
    ["resposta com erro", { status: "erro" }],
    ["resposta depois do corte", { created_at: "2026-12-30T00:00:01.000Z" }],
    ["resposta copiada de registro antigo", { legacy_invocation_id: "inv-1" }],
    ["resposta de outro modelo", { model: "gpt-5.6-luna" }],
    ["resposta de outra empresa", { organization_id: "outra" }],
  ])("⭐ %s não é histórico: recusa", async (_nome, troca) => {
    historico = [{ ...RESPOSTA_ANTIGA, ...troca }];
    expect((await decidir("gpt-6-pro")).acao).toBe("recusar");
  });
  it.each<[string, () => void]>([
    ["credencial própria inativa do mesmo provedor", () => { chaves = [{ id: "k-inativa", provider: "openai" }]; }],
    ["credencial já apagada (rastro na auditoria)", () => { rastro = [{ provider: "openai" }]; }],
  ])("⭐ histórico de antes do corte, mas %s: pode ter sido pago por ela — recusa", async (_nome, preparar) => {
    historico = [RESPOSTA_ANTIGA];
    preparar();
    expect((await decidir("gpt-6-pro")).acao).toBe("recusar");
  });
  it("credencial de OUTRO provedor não tira o prazo", async () => {
    historico = [RESPOSTA_ANTIGA];
    chaves = [{ id: "k", provider: "anthropic" }];
    rastro = [{ provider: "anthropic" }];
    expect((await decidir("gpt-6-pro")).acao).toBe("avisar");
  });
  it("⭐ com a chave escolhida pela empresa (e que não serve), recusa já, mesmo com histórico", async () => {
    historico = [RESPOSTA_ANTIGA];
    const v = await modeloDoPlanoNaExecucao(banco(), { orgId: "org", provider: "openai", model: "gpt-6-pro", origem: "agente_publicado", agora: ANTES, credencialPedida: true });
    expect(v).toEqual({ acao: "recusar", modelo: "openai/gpt-6-pro" });
  });
  it("⭐ chave própria da empresa não muda nada aqui: quem chama só pergunta com a da instalação", async () => {
    chaves = [{ id: "k" }];
    expect((await decidir("gpt-6-pro")).acao).toBe("recusar");
  });
  it("⭐ origem desconhecida é cobrada; só as do produto são isentas", async () => {
    expect((await decidir("gpt-6-pro", "origem_que_ainda_nao_existe")).acao).toBe("recusar");
    expect((await decidir("gpt-6-pro", "modelo_da_organizacao")).acao).toBe("recusar");
    for (const doProduto of ["fixo_do_produto", "variavel_de_ambiente"]) {
      expect(await decidir("gpt-6-pro", doProduto)).toEqual({ acao: "seguir" });
    }
  });
  it("⭐ o econômico passa só se não custar mais que o mais caro que o plano já paga", async () => {
    // Sem ferramentas: não viram modelo de nascimento, só preço.
    catalogo = [
      { model_id: "gpt-5.6-luna", input_price_per_million_cents: 100, output_price_per_million_cents: 400, supports_tools: false },
      { model_id: "gpt-mini", input_price_per_million_cents: 50, output_price_per_million_cents: 200, supports_tools: false },
      { model_id: "gpt-6-pro", input_price_per_million_cents: 900, output_price_per_million_cents: 3600, supports_tools: false },
      // Entrada barata, saída cara: a entrada sozinha deixaria passar.
      { model_id: "gpt-pensador", input_price_per_million_cents: 60, output_price_per_million_cents: 4000, supports_tools: false },
      { model_id: "gpt-sem-preco-de-saida", input_price_per_million_cents: 10, output_price_per_million_cents: null, supports_tools: false },
    ];
    expect(await decidir("gpt-mini", "economico_do_provedor")).toEqual({ acao: "seguir" });
    expect((await decidir("gpt-pensador", "economico_do_provedor")).acao).toBe("recusar");
    expect((await decidir("gpt-sem-preco-de-saida", "economico_do_provedor")).acao).toBe("recusar");
    // Habilitados estreitos fazem o "econômico" ser caro: cobrado.
    expect((await decidir("gpt-6-pro", "economico_do_provedor")).acao).toBe("recusar");
    expect((await decidir("gpt-mini", "binding")).acao).toBe("recusar");
  });
  it("⭐ padrão atual trocado não é de nascimento, nem o padrão ou as funções do molde", async () => {
    padraoAtual = "gpt-6-pro";
    expect((await decidir("gpt-6-pro")).acao).toBe("recusar");
    esquecerMemoDoPlanoNaExecucao();
    // O molde é uma empresa cliente cujo admin gravou um modelo caro numa função: não libera.
    molde = MOLDE;
    expect((await decidir("gpt-do-molde")).acao).toBe("recusar");
    expect((await decidir("gpt-da-funcao-do-molde")).acao).toBe("recusar");
  });
  it("lista, extras: seguir", async () => {
    extras = ["openai/gpt-6-pro"];
    expect(await decidir("gpt-6-pro")).toEqual({ acao: "seguir" });
    expect(await decidir("gpt-5.6-luna")).toEqual({ acao: "seguir" });
  });
  it.each<[string, () => void]>([
    ["lista vazia", () => { h.lista = null; }],
    ["empresa isenta", () => { assinatura = null; }],
  ])("%s → seguir", async (_nome, preparar) => {
    preparar();
    expect(await decidir("gpt-6-pro")).toEqual({ acao: "seguir" });
  });
  it("⭐ leitura que falha SEGUE, com a causa para o log (nunca lança)", async () => {
    erroEm = "cobranca_assinaturas";
    const v = await decidir("gpt-6-pro");
    expect(v.acao).toBe("seguir");
    expect("indisponivel" in v && v.indisponivel).toContain("assinatura ilegível");
  });
});

describe("modeloForaDoPlanoForaDoGate (onboarding e clima)", () => {
  const e = { orgId: "org", purpose: "agent_turn", provider: "openai", model: "gpt-6-pro", origem: "agente_publicado" as const };
  const avisos = (b: ReturnType<typeof bancoFalso>) =>
    b.cadeias.filter((c) => c.tabela === "agent_inbox_items" && operacao(c) === "insert").map((c) => (c.passos[0]!.args[0] as { title: string }).title);

  it("⭐ antes do prazo: mesmo aviso, sem recusa (mesmo sem histórico)", async () => {
    const b = bancoFalso(responder);
    expect(await modeloForaDoPlanoForaDoGate(b.cliente as never, { ...e, agora: new Date("2027-01-10T00:00:00.000Z") })).toBe(false);
    expect(avisos(b)).toEqual(["A IA vai deixar de usar o modelo openai/gpt-6-pro pela chave da instalação em 01/02/2027"]);
  });
  it("⭐ depois do prazo: não chama o modelo", async () => {
    const b = bancoFalso(responder);
    expect(await modeloForaDoPlanoForaDoGate(b.cliente as never, { ...e, agora: new Date("2027-02-01T00:00:00.000Z") })).toBe(true);
    expect(avisos(b)).toEqual(["A IA não respondeu com o modelo openai/gpt-6-pro: ele não está incluído no plano desta empresa"]);
  });
  it("cobrança desligada: nada", async () => {
    h.cobranca = false;
    const b = bancoFalso(responder);
    expect(await modeloForaDoPlanoForaDoGate(b.cliente as never, { ...e, agora: new Date("2027-02-01T00:00:00.000Z") })).toBe(false);
    expect(b.cadeias).toEqual([]);
  });
});

describe("classificadorDoRoteadorForaDoPlano", () => {
  const fora = (config: Record<string, unknown>, atual?: Record<string, unknown>) =>
    classificadorDoRoteadorForaDoPlano(banco(), "org", config, atual);
  it("⭐ sem provedor, vale o padrão da empresa — e é conferido", async () => {
    expect(await fora({ classifier_model: "gpt-6-pro", classifier_provider: null })).toBe(true);
    expect(await fora({ classifier_model: "gpt-5.6-luna" })).toBe(false);
  });
  it("com provedor, confere naquele provedor", async () => {
    expect(await fora({ classifier_model: "claude-haiku-5-5", classifier_provider: "anthropic" })).toBe(false);
    expect(await fora({ classifier_model: "claude-opus-5-5", classifier_provider: "anthropic" })).toBe(true);
  });
  it("Automático (sem modelo) e regravar o que já valia não são troca", async () => {
    expect(await fora({ classifier_model: null })).toBe(false);
    expect(await fora({ classifier_model: "gpt-6-pro" }, { classifier_model: "gpt-6-pro" })).toBe(false);
  });
});
