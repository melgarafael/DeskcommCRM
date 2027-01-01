/**
 * O MODELO FORA DO PLANO SÓ RODA COM A CHAVE DA EMPRESA — TAMBÉM NA HORA DE RESPONDER.
 *
 * A régua do plano (`lib/ai/modelos-do-plano/regra.ts`) era conferida só na escrita: publicar,
 * testar, salvar em Provedores. Aqui ela é exercitada pelo `runModelCall` de verdade, com a chave
 * que de fato foi CARREGADA depois de toda queda, e o veredito tem de ser o mesmo em todo caminho
 * que fala com o provedor pela chave da instalação: o turno, a reserva de modelo e o desvio do
 * econômico.
 *
 * O controle positivo de cada recusa é a fábrica do provedor: chamada = byte saiu.
 */
import { APICallError } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoFalso, type Cadeia, type Resposta } from "@/tests/helpers/banco-falso-da-cobranca";

const ORG = "77777777-7777-4777-8777-777777777777";
const MOLDE = "88888888-8888-4888-8888-888888888888";
const ANTES_DO_PRAZO = new Date("2027-01-10T12:00:00.000Z");
const DEPOIS_DO_PRAZO = new Date("2027-02-01T00:00:00.000Z");

const h = vi.hoisted(() => ({
  lista: "openai/gpt-barato" as string | null,
  cobranca: true,
  assinatura: true,
  credencialValida: false,
  historico: false,
  /** A empresa tem (ou teve) credencial própria do provedor, em qualquer estado. */
  teveChave: false,
  molde: null as string | null,
  padrao: "gpt-caro",
  admin: null as unknown,
  /** O que este atendimento já gastou, em centavos. */
  gasto: 0,
}));

vi.mock("@/lib/crypto/aes_gcm", () => ({
  byteaToBuffer: () => Buffer.from(""),
  decryptKey: () => "sk-da-empresa",
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.admin }));
vi.mock("@/lib/instalacao/config", async (original) => {
  const real = await original<typeof import("@/lib/instalacao/config")>();
  return {
    ...real,
    valorDaInstalacao: async (chave: string) =>
      chave === "COBRANCA_MODELOS_DE_IA" ? { fonte: "banco", valor: h.lista } : real.valorDaInstalacao(chave),
  };
});

import { LlmTetoDoAtendimentoError } from "@/lib/agent-engine/edge/llm/erro-do-provedor";
import { LlmBudgetExceededError, LlmModeloForaDoPlanoError, normalizarErro, runModelCall } from "@/lib/agent-engine/edge/llm/run-model-call";
import { esquecerMemoDoPlanoNaExecucao } from "@/lib/ai/modelos-do-plano/regra";
import { classifyPromise } from "@/lib/agent-engine/guardrails/promise/semantic";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { esquecerMemoDosModulos } from "@/lib/instalacao/modulos";

function adminFalso() {
  const responder = (c: Cadeia): Resposta => {
    const eqId = c.passos.find((p) => p.metodo === "eq" && p.args[0] === "id")?.args[1];
    if (c.tabela === "cobranca_assinaturas") return { data: h.assinatura ? { organization_id: ORG } : null };
    if (c.tabela === "organizations") {
      if (eqId === MOLDE) return { data: { settings: { llm: { provider: "openai", default_model: "gpt-caro" } } } };
      return { data: { settings: { llm: { provider: "openai", default_model: h.padrao } }, locale: "pt-BR" } };
    }
    if (c.tabela === "platform_settings") return { data: { molde_de_ia_org_id: h.molde } };
    if (c.tabela === "ai_purpose_bindings") return { data: [{ model_id: "gpt-caro" }] };
    if (c.tabela === "llm_calls") return { data: h.historico ? [{ id: "antiga" }] : [] };
    if (c.tabela === "ai_provider_credentials") return { data: h.teveChave ? [{ id: "inativa" }] : [] };
    // O padrão do catálogo do provedor (`is_default_for_provider`) é de nascimento.
    if (c.tabela === "ai_models") {
      const padrao = c.passos.some((p) => p.metodo === "eq" && p.args[0] === "is_default_for_provider");
      return { data: padrao ? [{ model_id: "gpt-curado" }] : [] };
    }
    return { data: null };
  };
  return bancoFalso(responder);
}

function poolFalso() {
  const falhas: unknown[][] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("fn_cobranca_ligada")) return { rows: [{ ligada: h.cobranca }] };
    if (sql.includes("fn_limite_do_plano")) return { rows: [{ teto: null, gasto: null }] };
    if (sql.includes("left join ai_budgets")) {
      return { rows: [{ llm: { provider: "openai", default_model: h.padrao, params: {}, enabled_models: [] }, modo: "off" }] };
    }
    if (sql.includes("from ai_purpose_bindings")) return { rows: [] };
    if (sql.includes("from ai_provider_credentials")) {
      return { rows: h.credencialValida ? [{ id: "cred", api_key_encrypted: "x", api_key_iv: "y", api_key_tag: "z" }] : [] };
    }
    if (sql.includes("sum(cost_cents) as gasto")) return { rows: [{ gasto: h.gasto }] };
    if (sql.includes("insert into llm_calls")) {
      if (sql.includes("'erro'")) falhas.push(params);
      return { rows: [{ id: "call-1" }] };
    }
    return { rows: [] };
  });
  return { pool: { query } as never, query, falhas };
}

/** Cada fábrica anota quem foi chamado; `falhaEm` é o modelo que devolve 429 (para a reserva). */
function registryQueAnota(falhaEm?: string) {
  const chamadas: Array<{ chave: string; modelo: string }> = [];
  const fabrica = (chave: string, modelo: string) => {
    chamadas.push({ chave, modelo });
    return {
      specificationVersion: "v3",
      provider: "openai",
      modelId: modelo,
      doGenerate: async () => {
        if (modelo === falhaEm) {
          throw new APICallError({ message: "Rate limit exceeded", url: "https://x/v1", requestBodyValues: {}, statusCode: 429, isRetryable: false });
        }
        return {
          content: [{ type: "text", text: "ok" }],
          finishReason: { unified: "stop", raw: undefined },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
          warnings: [],
        };
      },
    } as never;
  };
  return { chamadas, registry: { openai: fabrica } };
}

function chamar(input: Record<string, unknown>, agora = ANTES_DO_PRAZO, falhaEm?: string) {
  const banco = adminFalso();
  h.admin = banco.cliente;
  const p = poolFalso();
  const r = registryQueAnota(falhaEm);
  const execucao = runModelCall(
    p.pool,
    { openaiApiKey: "sk-instalacao", cacheTtl: "1h" },
    { tenantId: ORG, messages: [{ role: "user", content: "oi" }], ...input } as never,
    { registry: r.registry as never, agora },
  );
  const avisos = () =>
    banco.cadeias
      .filter((c) => c.tabela === "agent_inbox_items" && c.passos.some((x) => x.metodo === "insert"))
      .map((c) => c.passos.find((x) => x.metodo === "insert")!.args[0] as { title: string; body: string; kind: string });
  return { execucao, chamadas: r.chamadas, falhas: p.falhas, banco, avisos };
}

beforeEach(() => {
  esquecerMemoDosModulos();
  esquecerMemoDoPlanoNaExecucao();
  Object.assign(h, {
    lista: "openai/gpt-barato",
    cobranca: true,
    assinatura: true,
    credencialValida: false,
    historico: false,
    teveChave: false,
    molde: null,
    padrao: "gpt-caro",
    gasto: 0,
  });
});

const VERSAO_COM_CHAVE = { model: "gpt-caro", llmOverride: { provider: "openai", credentialId: "cred-desligada" } };

describe("recusa: nada sai ao provedor", () => {
  it("⭐ chave escolhida que não serve + modelo fora do plano → recusa, sem a chave da instalação", async () => {
    const c = chamar(VERSAO_COM_CHAVE);
    const erro = await c.execucao.catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(LlmModeloForaDoPlanoError);
    // O encanamento do orçamento vale de graça: fila cancela, turno passa para humano.
    expect(erro).toBeInstanceOf(LlmBudgetExceededError);
    expect(c.chamadas).toEqual([]);
    expect(c.falhas.length).toBe(1);
    expect(JSON.stringify(c.falhas[0])).toContain("modelo_fora_do_plano");
    expect(c.avisos()).toHaveLength(1);
    expect(c.avisos()[0]!.kind).toBe("other");
    expect(c.avisos()[0]!.title).toBe("A IA não respondeu com o modelo openai/gpt-caro: ele não está incluído no plano desta empresa");
  });

  it("⭐ chave escolhida que não serve → recusa já, MESMO com histórico de antes do corte", async () => {
    h.historico = true;
    const c = chamar(VERSAO_COM_CHAVE);
    await expect(c.execucao).rejects.toBeInstanceOf(LlmModeloForaDoPlanoError);
    expect(c.chamadas).toEqual([]);
    expect(c.avisos()[0]!.title).toBe("A IA não respondeu com o modelo openai/gpt-caro: ele não está incluído no plano desta empresa");
  });

  it("⭐ o aviso fala do agente e do modelo, nunca da checagem interna que foi recusada primeiro", async () => {
    const c = chamar({ purpose: "jailbreak_detect", model: "gpt-caro" });
    await expect(c.execucao).rejects.toBeInstanceOf(LlmModeloForaDoPlanoError);
    const [aviso] = c.avisos();
    expect(aviso!.body).toContain("O agente de IA desta empresa está configurado com o modelo openai/gpt-caro");
    expect(aviso!.body).not.toMatch(/manipula|ponto|etapa do lead/i);
    // O título (a chave da dedup) é o mesmo para qualquer checagem do turno.
    const outra = chamar({ purpose: "stage_classifier", model: "gpt-caro" });
    await expect(outra.execucao).rejects.toBeInstanceOf(LlmModeloForaDoPlanoError);
    expect(outra.avisos()[0]!.title).toBe(aviso!.title);
    expect(outra.avisos()[0]!.body).toBe(aviso!.body);
  });

  it("⭐ padrão caro salvo (não é o de nascimento), sem histórico → recusa já", async () => {
    const c = chamar({});
    await expect(c.execucao).rejects.toBeInstanceOf(LlmModeloForaDoPlanoError);
    expect(c.chamadas).toEqual([]);
  });

  it("⭐ modelo fora do plano E custo do atendimento estourado: só a primeira regra barra, com uma falha registrada", async () => {
    h.gasto = 90;
    const estourado = { jobId: "99999999-9999-4999-8999-999999999999", tetoDeCusto: { centavos: 60, jaRespondeu: () => false } };
    const c = chamar({ ...VERSAO_COM_CHAVE, ...estourado });
    await expect(c.execucao).rejects.toBeInstanceOf(LlmModeloForaDoPlanoError);
    expect(c.chamadas).toEqual([]);
    expect(c.falhas).toHaveLength(1);
    expect(JSON.stringify(c.falhas[0])).toContain("modelo_fora_do_plano");
    // Controle: com o modelo incluído no plano, o mesmo gasto barra pelo custo.
    const incluido = chamar({ model: "gpt-barato", ...estourado });
    const erro = await incluido.execucao.catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(LlmTetoDoAtendimentoError);
    expect(erro).not.toBeInstanceOf(LlmModeloForaDoPlanoError);
    expect(incluido.chamadas).toEqual([]);
    expect(JSON.stringify(incluido.falhas)).toContain("limite_por_atendimento");
  });

  it("⭐ reserva de modelo fora do plano não é chamada", async () => {
    const c = chamar(
      { model: "gpt-barato", llmOverride: { provider: "openai", credentialId: null, reservaDeModelo: { provider: "openai", model: "gpt-caro" } } },
      ANTES_DO_PRAZO,
      "gpt-barato",
    );
    await expect(c.execucao).rejects.toBeInstanceOf(LlmModeloForaDoPlanoError);
    expect(c.chamadas.map((x) => x.modelo)).toEqual(["gpt-barato"]);
  });
});

describe("a isenção do knob de ambiente é dada por quem leu o knob, nunca pela falta de override", () => {
  it("⭐ modelo do roteador escolhido pela empresa, sem provedor → cobrado e recusado", async () => {
    const c = chamar({ purpose: "intent_router", model: "gpt-caro" });
    await expect(c.execucao).rejects.toBeInstanceOf(LlmModeloForaDoPlanoError);
    expect(c.chamadas).toEqual([]);
  });

  it("o knob do `.env` marcado por quem o leu segue isento", async () => {
    const c = chamar({ purpose: "stage_classifier", model: "gpt-caro", modeloDoAmbiente: true });
    await c.execucao;
    expect(c.chamadas).toEqual([{ chave: "sk-instalacao", modelo: "gpt-caro" }]);
    expect(c.avisos()).toEqual([]);
  });
});

describe("todo knob de modelo do `.env` é marcado por quem o lê", () => {
  it("⭐ PROMISE_SEMANTIC_MODEL fora do plano → a classificação de promessa segue (paridade, falha fechada por engano)", async () => {
    const banco = adminFalso();
    h.admin = banco.cliente;
    const p = poolFalso();
    const r = registryQueAnota();
    await classifyPromise(
      p.pool,
      { openaiApiKey: "sk-instalacao", cacheTtl: "1h" } as never,
      { tenantId: ORG, leadId: null },
      { candidate: "Seu pedido chega amanhã.", model: "gpt-caro", modeloDoAmbiente: true },
      { registry: r.registry as never, log: { info() {}, warn() {}, error() {} } as never },
    ).catch(() => undefined);
    expect(r.chamadas.map((x) => x.modelo)).toEqual(["gpt-caro"]);
  });

  it("⭐ cerca: toda leitura de `knobs.<x>.model` no motor passa a marca (ou vai por `argsAux`)", () => {
    const dir = join(process.cwd(), "lib/agent-engine/agent");
    const sem: string[] = [];
    for (const nome of readdirSync(dir).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))) {
      readFileSync(join(dir, nome), "utf8").split("\n").forEach((linha, i) => {
        if (/knobs\.\w+\??\.model\b/.test(linha) && !/modeloDoAmbiente|argsAux\(/.test(linha)) sem.push(`${nome}:${i + 1}`);
      });
    }
    expect(sem, "modelo do `.env` sem a marca vira escolha da empresa e é cobrado por engano").toEqual([]);
  });
});

describe("quem já atendia segue até a data", () => {
  it("⭐ histórico ok antes do corte → passa com aviso até 01/02/2027", async () => {
    h.historico = true;
    const c = chamar({});
    await c.execucao;
    expect(c.chamadas).toEqual([{ chave: "sk-instalacao", modelo: "gpt-caro" }]);
    expect(c.falhas).toEqual([]);
    const [aviso] = c.avisos();
    expect(aviso!.title).toBe("A IA vai deixar de usar o modelo openai/gpt-caro pela chave da instalação em 01/02/2027");
    expect(aviso!.body.startsWith("Até 01/02/2027 ele segue respondendo.")).toBe(true);
    // O aviso não diz por onde a chave veio.
    expect(aviso!.body).not.toMatch(/sk-|credential|\.env/);
  });

  it("⭐ histórico antes do corte, mas a empresa tem credencial própria (inativa) do provedor → recusa", async () => {
    h.historico = true;
    h.teveChave = true;
    const c = chamar({});
    await expect(c.execucao).rejects.toBeInstanceOf(LlmModeloForaDoPlanoError);
    expect(c.chamadas).toEqual([]);
  });

  it("⭐ depois da data, o mesmo histórico não segura mais", async () => {
    h.historico = true;
    const c = chamar({}, DEPOIS_DO_PRAZO);
    await expect(c.execucao).rejects.toBeInstanceOf(LlmModeloForaDoPlanoError);
    expect(c.chamadas).toEqual([]);
  });
});

describe("controles: nada muda para quem não está fora do plano", () => {
  it("⭐ empresa nova com o padrão do catálogo do provedor → passa, sem aviso", async () => {
    h.padrao = "gpt-curado";
    const c = chamar({});
    await c.execucao;
    expect(c.chamadas.map((x) => x.modelo)).toEqual(["gpt-curado"]);
    expect(c.avisos()).toEqual([]);
  });

  it("⭐ molde = empresa cliente cujas funções e padrão gravam gpt-caro → não libera", async () => {
    h.molde = MOLDE;
    const c = chamar({});
    await expect(c.execucao).rejects.toBeInstanceOf(LlmModeloForaDoPlanoError);
    expect(c.chamadas).toEqual([]);
  });

  it("modelo incluído na lista → passa", async () => {
    const c = chamar({ model: "gpt-barato", llmOverride: { provider: "openai", credentialId: null } });
    await c.execucao;
    expect(c.chamadas.map((x) => x.modelo)).toEqual(["gpt-barato"]);
  });

  it("⭐ chave própria válida carregada → passa com a chave da empresa, sem perguntar ao plano", async () => {
    h.credencialValida = true;
    const c = chamar(VERSAO_COM_CHAVE);
    await c.execucao;
    expect(c.chamadas).toEqual([{ chave: "sk-da-empresa", modelo: "gpt-caro" }]);
    expect(c.banco.cadeias.filter((x) => x.tabela === "cobranca_assinaturas")).toEqual([]);
  });

  it.each<[string, () => void]>([
    ["cobrança desligada", () => { h.cobranca = false; }],
    ["sem lista de modelos", () => { h.lista = null; }],
    ["empresa isenta (sem assinatura)", () => { h.assinatura = false; }],
  ])("⭐ %s → passa", async (_nome, preparar) => {
    preparar();
    const c = chamar(VERSAO_COM_CHAVE);
    await c.execucao;
    expect(c.chamadas).toEqual([{ chave: "sk-instalacao", modelo: "gpt-caro" }]);
    expect(c.avisos()).toEqual([]);
  });

  it("cobrança desligada não faz nenhuma consulta a mais", async () => {
    h.cobranca = false;
    const c = chamar(VERSAO_COM_CHAVE);
    await c.execucao;
    const doPlano = new Set(["cobranca_assinaturas", "platform_settings", "llm_calls", "ai_models"]);
    expect(c.banco.cadeias.filter((x) => doPlano.has(x.tabela))).toEqual([]);
  });
});

describe("a recusa tem nome próprio nas superfícies", () => {
  it("⭐ Execuções não diz orçamento", () => {
    expect(normalizarErro(new LlmModeloForaDoPlanoError()).error_code).toBe("modelo_fora_do_plano");
    expect(normalizarErro(new LlmBudgetExceededError()).error_code).toBe("orcamento_esgotado");
  });
});
