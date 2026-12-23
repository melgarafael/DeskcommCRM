/**
 * PELO MCP, CONFIGURAR O ASSISTENTE DE IA PEDE A PERMISSÃO DE CONFIGURAÇÃO DO TOKEN.
 *
 * A ferramenta que lê ou altera o que o assistente recebe como instrução
 * declara `escopoDeConfiguracao`. `lib/mcp/server.ts` cobra do token, além do
 * papel e do escopo de sempre, esse escopo e o papel de administrador: a mesma
 * dupla que a rota da API cobra do mesmo token (`scope` e `tokenRole` em
 * `resolveAuthDual`).
 *
 * O turno do assistente que atende (`lib/ai/runtime/tools.ts`) não lê o campo:
 * com o token do turno ele segue lendo e anotando os aprendizados da empresa.
 *
 * Cinco partes: a chamada pelo servidor de verdade, a paridade com a rota da
 * API, a varredura de `lib/mcp/tools`, o turno do assistente e o índice do
 * manual (`crm_get_guide`).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Role } from "@/lib/auth/types";
import type { McpAuthResult } from "@/lib/mcp/auth";
import type { McpContext, McpToolDefinition } from "@/lib/mcp/types";

const ORG = "00000000-0000-4000-8000-000000000001";
const UUID = "00000000-0000-4000-8000-000000000009";
const RUN = "00000000-0000-4000-8000-0000000000a1";
const CONTATO = "00000000-0000-4000-8000-0000000000c1";
const ID_GRAVADO = "00000000-0000-4000-8000-0000000000e1";
const REQUEST_ID = "req-configuracao-1";

/** O papel que a guarda cobra do token, e que a rota da API cobra em `tokenRole`. */
const PAPEL_DA_CONFIGURACAO: Role = "admin";

const auditSpy = vi.fn();
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: (e: unknown) => auditSpy(e) }));

const banco = vi.hoisted(() => ({ inseridos: [] as Array<{ tabela: string; linha: Record<string, unknown> }> }));

/** Cadeia do cliente do banco: registra o `insert` e responde vazio às leituras. */
function cadeia(tabela: string): unknown {
  let resposta: { data: unknown; error: null } = { data: null, error: null };
  const alvo: Record<string, unknown> = {
    insert: (linha: Record<string, unknown>) => {
      banco.inseridos.push({ tabela, linha });
      resposta = { data: { id: ID_GRAVADO, ...linha }, error: null };
      return p;
    },
    then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
      Promise.resolve(resposta).then(ok, falha),
  };
  const p: unknown = new Proxy(alvo, { get: (t, prop: string) => (prop in t ? t[prop] : () => p) });
  return p;
}
function bancoFalso() {
  return { from: (tabela: string) => cadeia(tabela), rpc: (nome: string) => cadeia(nome) };
}
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => bancoFalso() }));

const { createMcpServer } = await import("@/lib/mcp/server");
const { allTools, getToolByName } = await import("@/lib/mcp/tools");
const { pickToolsFromMcp } = await import("@/lib/ai/runtime/tools");
const { crmGetGuide } = await import("@/lib/mcp/guia");

type Escopo = NonNullable<McpToolDefinition["escopoDeConfiguracao"]>;

interface FerramentaDeConfiguracao {
  escopo: Escopo;
  /** A rota da API que faz o mesmo, e o método dela. */
  rota: string;
  metodo: "GET" | "POST" | "PATCH";
  /** Argumentos que o `inputSchema` aceita: a chamada chega à conferência do token. */
  args: Record<string, unknown>;
}

const FERRAMENTAS_DE_CONFIGURACAO: Record<string, FerramentaDeConfiguracao> = {
  crm_get_ai_agent_version: {
    escopo: "config:read",
    rota: "app/api/v1/ai/agents/[id]/versions/[vid]/route.ts",
    metodo: "GET",
    args: { agent_id: UUID },
  },
  crm_get_ai_agent_turn: {
    escopo: "config:read",
    rota: "app/api/v1/ai/turn-traces/route.ts",
    metodo: "GET",
    args: { conversation_id: UUID },
  },
  crm_save_ai_agent_draft: {
    escopo: "config:write",
    rota: "app/api/v1/ai/agents/[id]/versions/[vid]/route.ts",
    metodo: "PATCH",
    args: { agent_ids: [UUID], anexar_ao_final: "Responda sempre em português." },
  },
  crm_test_ai_agent_version: {
    escopo: "config:write",
    rota: "app/api/v1/ai/agents/[id]/versions/[vid]/test/route.ts",
    metodo: "POST",
    args: { agent_id: UUID, mensagem: "Oi, qual o horário de atendimento?" },
  },
  crm_publish_ai_agent_version: {
    escopo: "config:write",
    rota: "app/api/v1/ai/agents/[id]/publish/route.ts",
    metodo: "POST",
    args: { agent_id: UUID, versao: 7 },
  },
  // Pela API, voltar a uma versão anterior é publicar essa versão: a mesma rota.
  crm_rollback_ai_agent: {
    escopo: "config:write",
    rota: "app/api/v1/ai/agents/[id]/publish/route.ts",
    metodo: "POST",
    args: { agent_id: UUID, para_versao: 6 },
  },
  crm_save_org_memory: {
    escopo: "config:write",
    rota: "app/api/v1/ai/memory/entries/route.ts",
    metodo: "POST",
    args: { titulo: "Horário de sábado", corpo: "Aos sábados o atendimento vai das 9h às 13h." },
  },
  crm_get_org_memory: {
    escopo: "config:read",
    rota: "app/api/v1/ai/memory/route.ts",
    metodo: "GET",
    args: {},
  },
  crm_list_knowledge_sources: {
    escopo: "config:read",
    rota: "app/api/v1/ai/knowledge/sources/route.ts",
    metodo: "GET",
    args: {},
  },
  crm_list_improvement_proposals: {
    escopo: "config:read",
    rota: "app/api/v1/ai/evolution/route.ts",
    metodo: "GET",
    args: {},
  },
};

const LINHAS = Object.entries(FERRAMENTAS_DE_CONFIGURACAO);
const outroEscopo = (escopo: Escopo): Escopo => (escopo === "config:read" ? "config:write" : "config:read");

function definicao(nome: string): McpToolDefinition {
  const def = getToolByName(nome);
  if (!def) throw new Error(`${nome} não está em allTools`);
  return def;
}

let chamadas = 0;

/** Chama a ferramenta pelo servidor MCP de verdade, com um token do papel e dos escopos dados. */
async function chamarPelaRota(nome: string, args: Record<string, unknown>, papel: Role, escopos: string[]) {
  chamadas += 1;
  const auth: McpAuthResult = {
    organizationId: ORG,
    role: papel,
    actor: { type: "api_token", id: `tok-${chamadas}` },
    // Um token por chamada: o teto por minuto é por token, e não entra nesta medida.
    apiTokenId: `tok-${chamadas}`,
    scopes: escopos,
  };
  const server = createMcpServer(auth, REQUEST_ID);
  const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
  await server.connect(doServidor);
  const client = new Client({ name: "teste", version: "0.0.0" });
  await client.connect(doCliente);
  const resultado = await client.callTool({ name: nome, arguments: args });
  await client.close();
  return resultado;
}

const textoDe = (resultado: unknown): string =>
  (resultado as { content?: Array<{ text: string }> }).content?.[0]?.text ?? "";

/** Põe um espião no lugar do handler: o que se mede é se a chamada chega até ele. */
function espiarHandler(nome: string) {
  return vi.spyOn(definicao(nome), "handler").mockResolvedValue({ respondeu: true } as never);
}

beforeEach(() => {
  auditSpy.mockClear();
  banco.inseridos = [];
});
afterEach(() => vi.restoreAllMocks());

// ---------------------------------------------------------------------------
// 1. Pelo servidor MCP.
// ---------------------------------------------------------------------------

describe("servidor MCP — ferramenta de configuração pede o escopo de configuração e o papel de administrador", () => {
  it.each(LINHAS)(
    "%s: administrador com mcp:read e mcp:write é recusado com o nome do escopo, e a recusa é auditada",
    async (nome, { escopo, args }) => {
      const handler = espiarHandler(nome);

      const resultado = await chamarPelaRota(nome, args, "admin", ["mcp:read", "mcp:write"]);

      expect(resultado.isError).toBe(true);
      expect(textoDe(resultado)).toBe(`Token missing required scope '${escopo}'.`);
      expect(handler).not.toHaveBeenCalled();
      expect(auditSpy).toHaveBeenCalledOnce();
      expect(auditSpy.mock.lastCall?.[0]).toMatchObject({
        toolName: nome,
        success: false,
        errorMessage: `Token missing required scope '${escopo}'.`,
      });
    },
  );

  it.each(LINHAS)("%s: administrador com o escopo de configuração passa", async (nome, { escopo, args }) => {
    const handler = espiarHandler(nome);

    const resultado = await chamarPelaRota(nome, args, "admin", ["mcp:read", "mcp:write", escopo]);

    expect(resultado.isError).toBeFalsy();
    expect(handler).toHaveBeenCalledOnce();
    expect(resultado.structuredContent).toEqual({ respondeu: true });
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ toolName: nome, success: true });
  });

  it.each(LINHAS)("%s: gerente com o escopo de configuração é recusado pelo papel", async (nome, { escopo, args }) => {
    const handler = espiarHandler(nome);

    const resultado = await chamarPelaRota(nome, args, "manager", ["mcp:read", "mcp:write", escopo]);

    expect(resultado.isError).toBe(true);
    expect(textoDe(resultado)).toBe(`Role 'manager' insufficient (required: '${PAPEL_DA_CONFIGURACAO}').`);
    expect(handler).not.toHaveBeenCalled();
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ toolName: nome, success: false });
  });

  it.each(LINHAS)(
    "%s: o escopo cobrado é o da ferramenta; o outro escopo de configuração não o substitui",
    async (nome, { escopo, args }) => {
      const handler = espiarHandler(nome);

      const resultado = await chamarPelaRota(nome, args, "admin", ["mcp:read", "mcp:write", outroEscopo(escopo)]);

      expect(resultado.isError).toBe(true);
      expect(textoDe(resultado)).toBe(`Token missing required scope '${escopo}'.`);
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["crm_list_ai_agents", {}],
    ["crm_search_knowledge", { pergunta: "qual o horário de atendimento?", assistente_id: UUID }],
  ])("%s não declara o campo: administrador com mcp:read chega ao handler", async (nome, args) => {
    const handler = espiarHandler(nome);

    const resultado = await chamarPelaRota(nome, args, "admin", ["mcp:read"]);

    expect(resultado.isError).toBeFalsy();
    expect(handler).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// 2. Paridade com a rota da API.
// ---------------------------------------------------------------------------

/** O que a rota cobra do token nesse método: os literais de `resolveAuthDual`. */
function cobrancaDaRota(arquivo: string, metodo: string): { scope: string | null; tokenRole: string | null } {
  const fonte = readFileSync(join(process.cwd(), arquivo), "utf8");
  const inicio = fonte.indexOf(`export async function ${metodo}(`);
  if (inicio < 0) return { scope: null, tokenRole: null };
  const fim = fonte.indexOf("\nexport async function ", inicio + 1);
  const corpo = fonte.slice(inicio, fim < 0 ? undefined : fim);
  const chamada = /resolveAuthDual\(\s*req\s*,\s*\{([\s\S]*?)\}\s*\)/.exec(corpo)?.[1] ?? "";
  return {
    scope: /\bscope:\s*"([^"]+)"/.exec(chamada)?.[1] ?? null,
    tokenRole: /\btokenRole:\s*"([^"]+)"/.exec(chamada)?.[1] ?? null,
  };
}

describe("paridade — a ferramenta pede do token o mesmo escopo e o mesmo papel que a rota da API", () => {
  it("a tabela deste teste lista exatamente as ferramentas que declaram o campo", () => {
    const declaram = allTools.filter((t) => t.escopoDeConfiguracao !== undefined).map((t) => t.name);
    expect([...declaram].sort()).toEqual(Object.keys(FERRAMENTAS_DE_CONFIGURACAO).sort());
  });

  it.each(LINHAS)("%s: o campo é o escopo que a rota cobra, e a rota cobra o papel de administrador", (nome, linha) => {
    expect(definicao(nome).escopoDeConfiguracao).toBe(linha.escopo);
    expect(cobrancaDaRota(linha.rota, linha.metodo)).toEqual({
      scope: linha.escopo,
      tokenRole: PAPEL_DA_CONFIGURACAO,
    });
  });

  it("leitura declara config:read e escrita declara config:write", () => {
    for (const [nome, { escopo }] of LINHAS) {
      expect(escopo, nome).toBe(definicao(nome).category === "read" ? "config:read" : "config:write");
    }
  });

  it("CONTROLE POSITIVO: o leitor da rota distingue o método e a rota que cobra outro escopo", () => {
    // A mesma rota cobra escopos diferentes por método.
    expect(cobrancaDaRota("app/api/v1/ai/memory/route.ts", "GET").scope).toBe("config:read");
    expect(cobrancaDaRota("app/api/v1/ai/memory/route.ts", "POST").scope).toBe("config:write");
    // A listagem de assistentes pede `mcp:read`, sem `tokenRole`.
    expect(cobrancaDaRota("app/api/v1/ai/agents/route.ts", "GET")).toEqual({ scope: "mcp:read", tokenRole: null });
    expect(cobrancaDaRota("app/api/v1/ai/agents/route.ts", "DELETE")).toEqual({ scope: null, tokenRole: null });
  });
});

// ---------------------------------------------------------------------------
// 3. Varredura: ferramenta nova que toca uma tabela de instrução nasce com o campo.
// ---------------------------------------------------------------------------

/** As tabelas de onde o assistente lê instrução, mais as do que ele propôs e do que fez no turno. */
const TABELAS_DE_INSTRUCAO = [
  "ai_agent_versions",
  "org_memory_entries",
  "org_memory_versions",
  "org_memory_pointers",
  "ai_knowledge_sources",
  "skill_versions",
  "skill_pointers",
  "org_guardrail_layers",
  "flywheel_distiller_proposals",
  "agent_turn_traces",
] as const;

/** Ferramenta de arquivo que toca tabela de instrução e não declara o campo, com o motivo. */
const SEM_ESCOPO_DE_CONFIGURACAO: Readonly<Record<string, string>> = {
  crm_list_ai_agents:
    "Lista nome, canal, pausa e o número das versões de cada assistente, sem o texto das instruções. " +
    "A listagem da API pede `mcp:read` (app/api/v1/ai/agents/route.ts, GET).",
  crm_search_knowledge:
    "É a consulta aos materiais que o atendimento faz a cada resposta: o assistente e as integrações " +
    "que respondem clientes a chamam com `mcp:read`.",
};

const PASTA_DAS_FERRAMENTAS = "lib/mcp/tools";

const tocaInstrucao = (fonte: string): boolean =>
  TABELAS_DE_INSTRUCAO.some((tabela) => new RegExp(`["'\`]${tabela}["'\`]`).test(fonte)) ||
  /["']@\/lib\/ai\/agents\/edicao["']/.test(fonte);

const nomesDeclarados = (fonte: string): string[] =>
  [...fonte.matchAll(/^\s*name:\s*"(crm_[a-z0-9_]+)"/gm)].map((m) => m[1] ?? "");

/** As ferramentas de um arquivo que toca instrução e que estão sem o campo e fora da lista de exceção. */
function semOCampo(fonte: string, achar: (nome: string) => Pick<McpToolDefinition, "escopoDeConfiguracao"> | undefined): string[] {
  if (!tocaInstrucao(fonte)) return [];
  return nomesDeclarados(fonte).filter(
    (nome) => achar(nome)?.escopoDeConfiguracao === undefined && !(nome in SEM_ESCOPO_DE_CONFIGURACAO),
  );
}

const arquivosDeFerramenta = (): string[] =>
  readdirSync(join(process.cwd(), PASTA_DAS_FERRAMENTAS)).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"));
const fonteDe = (arquivo: string): string => readFileSync(join(process.cwd(), PASTA_DAS_FERRAMENTAS, arquivo), "utf8");

describe("varredura — arquivo de lib/mcp/tools que toca tabela de instrução só exporta ferramenta com o campo", () => {
  it("as tabelas da lista existem no baseline (senão a varredura fica vazia)", () => {
    const baseline = readFileSync(join(process.cwd(), "supabase/baseline.sql"), "utf8");
    const ausentes = TABELAS_DE_INSTRUCAO.filter(
      (tabela) => !new RegExp(`create table (if not exists )?("?public"?\\.)?"?${tabela}"?\\s*\\(`, "i").test(baseline),
    );
    expect(ausentes).toEqual([]);
  });

  it("há arquivo para varrer, e os dois que guardam a classe são alcançados", () => {
    const alcancados = arquivosDeFerramenta().filter((arquivo) => tocaInstrucao(fonteDe(arquivo)));
    expect(alcancados).toEqual(expect.arrayContaining(["agentes.ts", "evolucao.ts"]));
  });

  it.each(arquivosDeFerramenta())("%s", (arquivo) => {
    expect(semOCampo(fonteDe(arquivo), getToolByName)).toEqual([]);
  });

  it("toda ferramenta nomeada num arquivo que toca instrução está registrada em allTools", () => {
    const soltas = arquivosDeFerramenta()
      .map(fonteDe)
      .filter(tocaInstrucao)
      .flatMap(nomesDeclarados)
      .filter((nome) => getToolByName(nome) === undefined);
    expect(soltas).toEqual([]);
  });

  it("a lista de exceção só nomeia ferramenta que existe e que não declara o campo, com motivo escrito", () => {
    for (const [nome, motivo] of Object.entries(SEM_ESCOPO_DE_CONFIGURACAO)) {
      expect(definicao(nome).escopoDeConfiguracao, nome).toBeUndefined();
      expect(motivo.length, nome).toBeGreaterThan(40);
    }
    expect(cobrancaDaRota("app/api/v1/ai/agents/route.ts", "GET").scope).toBe("mcp:read");
  });

  it("CONTROLE POSITIVO: ferramenta nova sobre tabela de instrução, sem o campo, é apanhada", () => {
    const nova =
      'export const crmNova = {\n  name: "crm_edit_guardrail_layer",\n  handler: async (i, ctx) =>\n' +
      '    ctx.supabase.from("org_guardrail_layers").update(i),\n};\n';
    expect(semOCampo(nova, () => ({}))).toEqual(["crm_edit_guardrail_layer"]);
    expect(semOCampo(nova, () => ({ escopoDeConfiguracao: "config:write" }))).toEqual([]);
    // Arquivo que não toca tabela de instrução não entra.
    expect(semOCampo(nova.replace("org_guardrail_layers", "crm_tasks"), () => ({}))).toEqual([]);
    // O import das regras de edição do assistente também põe o arquivo na varredura.
    expect(
      semOCampo('import { publicarVersao } from "@/lib/ai/agents/edicao";\n  name: "crm_publica_direto",\n', () => ({})),
    ).toEqual(["crm_publica_direto"]);
  });
});

// ---------------------------------------------------------------------------
// 4. O turno do assistente que atende.
// ---------------------------------------------------------------------------

/** Os escopos do token do turno, como `lib/ai/runtime/agent.ts` os monta. */
const ESCOPOS_DO_TURNO = ["mcp:read", "mcp:write", "actor:ai_agent", `agent_run:${RUN}`, "role:ai_operator"];

/** Monta a ferramenta como o turno monta e a executa com o handler de verdade. */
async function executarNoTurno(nome: string, args: Record<string, unknown>) {
  const handler = vi.spyOn(definicao(nome), "handler");
  const ator = { type: "ai_agent" as const, id: RUN, role: "ai_operator", api_token_id: "tok-do-turno" };
  const supabase = bancoFalso();
  const auth: McpAuthResult = {
    organizationId: ORG,
    role: "ai_operator",
    actor: ator,
    apiTokenId: "tok-do-turno",
    scopes: ESCOPOS_DO_TURNO,
  };
  const ctx = {
    organizationId: ORG,
    role: "ai_operator",
    actor: ator,
    apiTokenId: "tok-do-turno",
    requestId: RUN,
    supabase,
  } as unknown as McpContext;
  const montadas = pickToolsFromMcp({
    supabase: supabase as never,
    ctx,
    auth,
    toolIds: [nome],
    handoffToolEnabled: false,
    handoffSignal: { triggered: false },
    contatoDoTurno: CONTATO,
  });
  const ferramenta = montadas[nome];
  expect(ferramenta, `${nome} não foi montada no turno`).toBeDefined();
  const { execute } = ferramenta as unknown as { execute: (a: unknown) => Promise<unknown> };
  return { resposta: await execute(args), handler };
}

describe("turno do assistente que atende — segue lendo e anotando os aprendizados com o token do turno", () => {
  it("o token do turno não leva escopo de configuração", () => {
    for (const arquivo of ["lib/ai/runtime/agent.ts", "lib/ai/runtime/mcp_token.ts"]) {
      expect(readFileSync(join(process.cwd(), arquivo), "utf8"), arquivo).not.toMatch(/["'`]config:/);
    }
    expect(ESCOPOS_DO_TURNO.some((e) => e.startsWith("config:"))).toBe(false);
  });

  it("crm_save_org_memory grava a anotação na memória da empresa", async () => {
    const { resposta, handler } = await executarNoTurno("crm_save_org_memory", {
      titulo: "Horário de sábado",
      corpo: "Aos sábados o atendimento vai das 9h às 13h.",
    });

    expect(handler).toHaveBeenCalledOnce();
    expect(banco.inseridos).toHaveLength(1);
    expect(banco.inseridos[0]).toMatchObject({
      tabela: "org_memory_entries",
      linha: {
        organization_id: ORG,
        title: "Horário de sábado",
        body: "Aos sábados o atendimento vai das 9h às 13h.",
      },
    });
    expect(resposta).toMatchObject({ anotacao: { id: ID_GRAVADO } });
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ toolName: "crm_save_org_memory", success: true });
  });

  it.each([
    ["crm_get_org_memory", "anotacoes"],
    ["crm_list_knowledge_sources", "materiais"],
    ["crm_list_improvement_proposals", "propostas"],
  ])("%s responde a leitura", async (nome, chave) => {
    const { resposta, handler } = await executarNoTurno(nome, {});

    expect(handler).toHaveBeenCalledOnce();
    expect(resposta).toEqual({ [chave]: [] });
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ toolName: nome, success: true });
  });
});

// ---------------------------------------------------------------------------
// 5. O índice do manual diz o que o token alcança.
// ---------------------------------------------------------------------------

type Indice = { seu_token: { papel: string; escreve: boolean; configura: { le: boolean; altera: boolean } } };

async function indiceDoGuia(papel: Role, escopos: string[]): Promise<Indice> {
  const ctx = {
    organizationId: ORG,
    role: papel,
    actor: { type: "api_token", id: "tok" },
    apiTokenId: "tok",
    tokenScopes: escopos,
    requestId: REQUEST_ID,
    supabase: bancoFalso(),
  } as unknown as McpContext;
  return (await crmGetGuide.handler({}, ctx)) as Indice;
}

const PAPEIS: Role[] = ["agent", "ai_operator", "manager", "admin"];
const CONJUNTOS: string[][] = [[], ["config:read"], ["config:write"], ["config:read", "config:write"]];
const TOKENS = PAPEIS.flatMap((papel) => CONJUNTOS.map((config) => [papel, config] as const));

describe("crm_get_guide — seu_token.configura reflete o token", () => {
  it("administrador com os dois escopos lê e altera; com um só, só o que o escopo dá", async () => {
    const base = ["mcp:read", "mcp:write"];
    expect((await indiceDoGuia("admin", [...base, "config:read", "config:write"])).seu_token.configura).toEqual({
      le: true,
      altera: true,
    });
    expect((await indiceDoGuia("admin", [...base, "config:read"])).seu_token.configura).toEqual({
      le: true,
      altera: false,
    });
    expect((await indiceDoGuia("admin", [...base, "config:write"])).seu_token.configura).toEqual({
      le: false,
      altera: true,
    });
    expect((await indiceDoGuia("admin", base)).seu_token.configura).toEqual({ le: false, altera: false });
  });

  it("papel abaixo de administrador não configura, com ou sem os escopos", async () => {
    for (const papel of ["agent", "ai_operator", "manager"] as const) {
      const indice = await indiceDoGuia(papel, ["mcp:read", "mcp:write", "config:read", "config:write"]);
      expect(indice.seu_token.configura, papel).toEqual({ le: false, altera: false });
    }
  });

  // O índice e o servidor respondem a mesma pergunta por caminhos diferentes:
  // para cada token, o que o índice anuncia é o que a chamada de verdade aceita.
  it.each(TOKENS)("papel %s com %j: o índice anuncia o que o servidor aceita", async (papel, config) => {
    const escopos = ["mcp:read", "mcp:write", ...config];
    espiarHandler("crm_get_org_memory");
    espiarHandler("crm_save_org_memory");

    const { configura } = (await indiceDoGuia(papel, escopos)).seu_token;
    const leitura = await chamarPelaRota("crm_get_org_memory", {}, papel, escopos);
    const escrita = await chamarPelaRota(
      "crm_save_org_memory",
      FERRAMENTAS_DE_CONFIGURACAO.crm_save_org_memory!.args,
      papel,
      escopos,
    );

    expect(configura.le).toBe(leitura.isError !== true);
    expect(configura.altera).toBe(escrita.isError !== true);
  });
});
