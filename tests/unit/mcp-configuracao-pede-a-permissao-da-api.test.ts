/**
 * PELO MCP, CONFIGURAR O ASSISTENTE DE IA PEDE A PERMISSÃO DE CONFIGURAÇÃO DO TOKEN.
 *
 * A ferramenta que lê ou altera o que o assistente recebe como instrução
 * declara `escopoDeConfiguracao`, e quem decide se o token a alcança é a regra
 * de `lib/mcp/alcance-de-configuracao.ts`, lida por `lib/mcp/server.ts`:
 *   - do token comum, além do papel e do escopo de sempre, esse escopo e o
 *     papel de administrador: a mesma dupla que a rota da API cobra do mesmo
 *     token (`scope` e `tokenRole` em `resolveAuthDual`), na mesma ordem (o
 *     escopo, depois o papel);
 *   - da conexão por autorização (o token com `aud:mcp`), o papel de
 *     administrador e o escopo de MCP: `mcp:read` lê, `mcp:write` prepara e
 *     testa rascunho. As ferramentas marcadas com `foraDaConexao` ela não
 *     executa, e a recusa diz em qual tela a pessoa faz.
 *
 * O turno do assistente que atende (`lib/ai/runtime/tools.ts`) não lê o campo:
 * com o token do turno ele segue lendo e anotando os aprendizados da empresa.
 *
 * Sete partes: a chamada pelo servidor de verdade com o token comum, a mesma
 * chamada com a conexão por autorização, a paridade ferramenta a ferramenta
 * com as rotas da API, a varredura das rotas de `app/api/v1`, a varredura de
 * `lib/mcp/tools`, o turno do assistente e o índice do manual (`crm_get_guide`).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Role } from "@/lib/auth/types";
import { ESCOPO_SO_MCP, type McpAuthResult } from "@/lib/mcp/auth";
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
const { crmGetGuide, REGRA_DA_CONEXAO_QUE_PREPARA, REGRA_DO_TOKEN_QUE_SO_LE } = await import("@/lib/mcp/guia");
const { alcanceDeConfiguracao, recusaDeConfiguracao } = await import("@/lib/mcp/alcance-de-configuracao");

type Escopo = NonNullable<McpToolDefinition["escopoDeConfiguracao"]>;

type Metodo = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

interface FerramentaDeConfiguracao {
  escopo: Escopo;
  /** Toda rota da API por onde um token faz o mesmo que a ferramenta, com o método. */
  rotas: ReadonlyArray<readonly [arquivo: string, metodo: Metodo]>;
  /** Só para a ferramenta sem rota que faça o mesmo: o motivo, por extenso. */
  semRota?: string;
  /** Argumentos que o `inputSchema` aceita: a chamada chega à conferência do token. */
  args: Record<string, unknown>;
}

const VERSOES = "app/api/v1/ai/agents/[id]/versions/route.ts";
const UMA_VERSAO = "app/api/v1/ai/agents/[id]/versions/[vid]/route.ts";
const PUBLICAR = "app/api/v1/ai/agents/[id]/publish/route.ts";

const FERRAMENTAS_DE_CONFIGURACAO: Record<string, FerramentaDeConfiguracao> = {
  crm_get_ai_agent_version: {
    escopo: "config:read",
    rotas: [
      [UMA_VERSAO, "GET"],
      [VERSOES, "GET"],
    ],
    args: { agent_id: UUID },
  },
  crm_get_ai_agent_turn: {
    escopo: "config:read",
    rotas: [["app/api/v1/ai/turn-traces/route.ts", "GET"]],
    args: { conversation_id: UUID },
  },
  crm_save_ai_agent_draft: {
    escopo: "config:write",
    // A ferramenta edita o rascunho e, quando não há um, cria: as duas rotas.
    rotas: [
      [UMA_VERSAO, "PATCH"],
      [VERSOES, "POST"],
    ],
    args: { agent_ids: [UUID], anexar_ao_final: "Responda sempre em português." },
  },
  crm_test_ai_agent_version: {
    escopo: "config:write",
    rotas: [["app/api/v1/ai/agents/[id]/versions/[vid]/test/route.ts", "POST"]],
    args: { agent_id: UUID, mensagem: "Oi, qual o horário de atendimento?" },
  },
  crm_publish_ai_agent_version: {
    escopo: "config:write",
    rotas: [[PUBLICAR, "POST"]],
    args: { agent_id: UUID, versao: 7 },
  },
  crm_rollback_ai_agent: {
    escopo: "config:write",
    rotas: [],
    semRota:
      "A API não tem rota de voltar a uma versão anterior. A ferramenta copia a versão antiga para uma " +
      "versão nova e a publica; pela API são criar rascunho e publicar, as duas rotas das ferramentas vizinhas.",
    args: { agent_id: UUID, para_versao: 6 },
  },
  crm_save_org_memory: {
    escopo: "config:write",
    rotas: [["app/api/v1/ai/memory/entries/route.ts", "POST"]],
    args: { titulo: "Horário de sábado", corpo: "Aos sábados o atendimento vai das 9h às 13h." },
  },
  crm_get_org_memory: {
    escopo: "config:read",
    rotas: [["app/api/v1/ai/memory/route.ts", "GET"]],
    args: {},
  },
  crm_list_knowledge_sources: {
    escopo: "config:read",
    rotas: [["app/api/v1/ai/knowledge/sources/route.ts", "GET"]],
    args: {},
  },
  crm_list_improvement_proposals: {
    escopo: "config:read",
    rotas: [
      ["app/api/v1/ai/evolution/route.ts", "GET"],
      ["app/api/v1/ai/agents/[id]/proposals/route.ts", "GET"],
    ],
    args: {},
  },
};

const LINHAS = Object.entries(FERRAMENTAS_DE_CONFIGURACAO);

/**
 * As ferramentas de `config:write`, em duas listas fechadas. Ferramenta nova de
 * `config:write` entra numa delas à mão: a varredura da parte 5 reprova a que
 * ficar sem lista e a que tiver a marca `foraDaConexao` diferente da lista.
 */
const PREPARAM = ["crm_save_ai_agent_draft", "crm_test_ai_agent_version"];
/** Ações que podem mudar o que o assistente diz aos clientes: a conexão por autorização não as executa. */
const FORA_DA_CONEXAO: Readonly<Record<string, string>> = {
  crm_publish_ai_agent_version: "publicar_e_na_tela: ",
  crm_rollback_ai_agent: "voltar_versao_e_na_tela: ",
  crm_save_org_memory: "aprendizado_e_na_tela: ",
};
/** Uma linha por par ferramenta × rota. */
const PARES = LINHAS.flatMap(([nome, { escopo, rotas }]) =>
  rotas.map(([arquivo, metodo]) => [nome, metodo, arquivo, escopo] as const),
);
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

const fonteDoArquivo = (arquivo: string): string => readFileSync(join(process.cwd(), arquivo), "utf8");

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

  // A ordem de `resolveAuthDual`: quem não tem o escopo nem o papel lê primeiro a recusa do escopo.
  it.each(LINHAS)("%s: gerente sem o escopo de configuração lê primeiro a recusa do escopo", async (nome, { escopo, args }) => {
    const handler = espiarHandler(nome);

    const resultado = await chamarPelaRota(nome, args, "manager", ["mcp:read", "mcp:write"]);

    expect(resultado.isError).toBe(true);
    expect(textoDe(resultado)).toBe(`Token missing required scope '${escopo}'.`);
    expect(handler).not.toHaveBeenCalled();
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
// 2. Pelo servidor MCP, com a conexão por autorização.
// ---------------------------------------------------------------------------

/** Os escopos que o banco grava na conexão: os consentidos, o papel e a marca. */
const SOMENTE_LER = ["mcp:read", "role:admin", ESCOPO_SO_MCP];
const LER_E_ALTERAR = ["mcp:read", "mcp:write", "role:admin", ESCOPO_SO_MCP];
const DE_LEITURA = LINHAS.filter(([, { escopo }]) => escopo === "config:read");
const DE_ESCRITA = LINHAS.filter(([, { escopo }]) => escopo === "config:write");
const QUE_PREPARAM = LINHAS.filter(([nome]) => PREPARAM.includes(nome));
const FEITAS_NA_TELA = LINHAS.filter(([nome]) => nome in FORA_DA_CONEXAO);

describe("servidor MCP — a conexão por autorização lê com mcp:read e prepara rascunho com mcp:write", () => {
  it("as dez ferramentas estão na matriz: cinco de leitura, duas que preparam e três feitas na tela", () => {
    expect(DE_LEITURA).toHaveLength(5);
    expect(QUE_PREPARAM).toHaveLength(2);
    expect(FEITAS_NA_TELA).toHaveLength(3);
    expect(DE_LEITURA.length + QUE_PREPARAM.length + FEITAS_NA_TELA.length).toBe(LINHAS.length);
  });

  it.each(DE_LEITURA)('%s: "Somente ler" passa, sem config:read', async (nome, { args }) => {
    const handler = espiarHandler(nome);

    const resultado = await chamarPelaRota(nome, args, "admin", SOMENTE_LER);

    expect(resultado.isError).toBeFalsy();
    expect(handler).toHaveBeenCalledOnce();
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ toolName: nome, success: true });
  });

  it.each(DE_LEITURA)('%s: "Ler e alterar" passa', async (nome, { args }) => {
    const handler = espiarHandler(nome);

    const resultado = await chamarPelaRota(nome, args, "admin", LER_E_ALTERAR);

    expect(resultado.isError).toBeFalsy();
    expect(handler).toHaveBeenCalledOnce();
  });

  it.each(DE_ESCRITA)('%s: "Somente ler" é recusada pelo escopo de escrita do MCP', async (nome, { args }) => {
    const handler = espiarHandler(nome);

    const resultado = await chamarPelaRota(nome, args, "admin", SOMENTE_LER);

    expect(resultado.isError).toBe(true);
    expect(textoDe(resultado)).toBe("Token missing required scope 'mcp:write'.");
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(QUE_PREPARAM)('%s: "Ler e alterar" passa, sem config:write', async (nome, { args }) => {
    const handler = espiarHandler(nome);

    const resultado = await chamarPelaRota(nome, args, "admin", LER_E_ALTERAR);

    expect(resultado.isError).toBeFalsy();
    expect(handler).toHaveBeenCalledOnce();
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ toolName: nome, success: true });
  });

  it.each(FEITAS_NA_TELA)(
    '%s: "Ler e alterar" recebe a recusa que diz onde a pessoa faz, e a recusa é auditada',
    async (nome, { args }) => {
      const handler = espiarHandler(nome);

      const resultado = await chamarPelaRota(nome, args, "admin", LER_E_ALTERAR);

      expect(resultado.isError).toBe(true);
      const texto = textoDe(resultado);
      expect(texto.startsWith(FORA_DA_CONEXAO[nome]!), texto).toBe(true);
      expect(texto).toContain("por uma pessoa na tela");
      expect(texto).toContain("token de administrador e a permissão config:write");
      expect(handler).not.toHaveBeenCalled();
      expect(auditSpy).toHaveBeenCalledOnce();
      expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ toolName: nome, success: false, errorMessage: texto });
    },
  );

  it.each(FEITAS_NA_TELA)("%s: a conexão que carrega config:read e config:write recebe a mesma recusa", async (nome, { args }) => {
    const handler = espiarHandler(nome);

    const resultado = await chamarPelaRota(nome, args, "admin", [...LER_E_ALTERAR, "config:read", "config:write"]);

    expect(resultado.isError).toBe(true);
    expect(textoDe(resultado).startsWith(FORA_DA_CONEXAO[nome]!)).toBe(true);
    expect(handler).not.toHaveBeenCalled();
  });

  // O papel da conexão acompanha o de quem a autorizou (`escoposPeloVinculo`).
  it.each(LINHAS)("%s: a conexão de quem deixou de administrar é recusada pelo papel", async (nome, { args }) => {
    const handler = espiarHandler(nome);

    const resultado = await chamarPelaRota(nome, args, "manager", LER_E_ALTERAR);

    expect(resultado.isError).toBe(true);
    expect(textoDe(resultado)).toBe(`Role 'manager' insufficient (required: '${PAPEL_DA_CONFIGURACAO}').`);
    expect(handler).not.toHaveBeenCalled();
  });

  it("a recusa de publicar diz que o rascunho continua salvo", () => {
    const publicar = recusaDeConfiguracao(definicao("crm_publish_ai_agent_version"), LER_E_ALTERAR, "admin");
    expect(publicar).toContain("O rascunho continua salvo.");
  });

  // Cada recusa nomeia a tela pelo que a tela mostra: o texto cai junto com o rótulo.
  it.each([
    ["crm_publish_ai_agent_version", "tela Agentes (menu Agente de IA)", "lib/navigation/catalogo.ts", 'label: "Agentes"'],
    ["crm_publish_ai_agent_version", "botão Publicar", "app/app/ai/agents/[id]/_components/AgentForm.tsx", 't("Publicar")'],
    ["crm_rollback_ai_agent", "tela Agentes (menu Agente de IA)", "lib/navigation/catalogo.ts", 'label: "Agente de IA"'],
    ["crm_rollback_ai_agent", "aba Desempenho", "app/app/ai/agents/[id]/_components/AgentTabs.tsx", 't("Desempenho")'],
    ["crm_rollback_ai_agent", "Histórico de versões", "app/app/ai/agents/[id]/_components/AgentTabs.tsx", 't("Histórico de versões")'],
    ["crm_rollback_ai_agent", "botão Reverter", "app/app/ai/agents/[id]/_components/VersionHistory.tsx", 't("Reverter")'],
    ["crm_save_org_memory", "tela Memória (Agente de IA › Ver tudo em IA)", "lib/navigation/catalogo.ts", 'label: "Memória"'],
    ["crm_save_org_memory", "Ver tudo em IA", "lib/navigation/catalogo.ts", 'label: "Ver tudo em IA"'],
    ["crm_save_org_memory", "botão Novo aprendizado", "app/app/ai/memory/_client.tsx", 't("Novo aprendizado")'],
  ])("%s: a recusa cita «%s», e %s mostra esse rótulo", (nome, trecho, arquivo, rotulo) => {
    expect(recusaDeConfiguracao(definicao(nome), LER_E_ALTERAR, "admin")).toContain(trecho);
    expect(fonteDoArquivo(arquivo)).toContain(rotulo);
  });

  it("a regra reconhece a conexão pela marca que `lib/mcp/auth.ts` exporta", () => {
    expect(alcanceDeConfiguracao([ESCOPO_SO_MCP, "mcp:read", "mcp:write"], "admin")).toEqual({
      conexao: true,
      le: true,
      altera: true,
      publica: false,
    });
    expect(alcanceDeConfiguracao(["mcp:read", "mcp:write"], "admin")).toEqual({
      conexao: false,
      le: false,
      altera: false,
      publica: false,
    });
  });
});

// ---------------------------------------------------------------------------
// 3. Paridade com a rota da API.
// ---------------------------------------------------------------------------

const METODOS: readonly Metodo[] = ["GET", "POST", "PATCH", "PUT", "DELETE"];

/** O trecho do fonte que vai da declaração do método até a do método seguinte. */
function corpoDoMetodo(fonte: string, metodo: string): string | null {
  const inicio = new RegExp(`^export (?:async function|const) ${metodo}\\b`, "m").exec(fonte)?.index;
  if (inicio === undefined) return null;
  const resto = fonte.slice(inicio + 1);
  const fim = /^export (?:async function|const) (?:GET|POST|PATCH|PUT|DELETE)\b/m.exec(resto)?.index;
  return fim === undefined ? resto : resto.slice(0, fim);
}

type Cobranca = { scope: string | null; tokenRole: string | null };

/** O que a rota cobra do token nesse método: os literais do primeiro `resolveAuthDual` dele. */
function cobrancaNoCorpo(corpo: string | null): Cobranca {
  const chamada = /resolveAuthDual\([^{]*\{([\s\S]*?)\}\s*\)/.exec(corpo ?? "")?.[1] ?? "";
  return {
    scope: /\bscope:\s*["']([^"']+)["']/.exec(chamada)?.[1] ?? null,
    tokenRole: /\btokenRole:\s*["']([^"']+)["']/.exec(chamada)?.[1] ?? null,
  };
}
const cobrancaDaRota = (arquivo: string, metodo: string): Cobranca =>
  cobrancaNoCorpo(corpoDoMetodo(fonteDoArquivo(arquivo), metodo));

describe("paridade — a ferramenta pede do token o mesmo escopo e o mesmo papel que cada rota da API que faz o mesmo", () => {
  it("a tabela deste teste lista exatamente as ferramentas que declaram o campo", () => {
    const declaram = allTools.filter((t) => t.escopoDeConfiguracao !== undefined).map((t) => t.name);
    expect([...declaram].sort()).toEqual(Object.keys(FERRAMENTAS_DE_CONFIGURACAO).sort());
  });

  it.each(LINHAS)("%s: declara o escopo da tabela, e tem rota pareada ou o motivo escrito de não ter", (nome, linha) => {
    expect(definicao(nome).escopoDeConfiguracao).toBe(linha.escopo);
    expect(linha.rotas.length > 0 || (linha.semRota?.length ?? 0) > 40, `${nome} está sem par e sem motivo`).toBe(true);
    // O motivo é só de quem não tem rota: com par declarado, quem fala é a rota.
    if (linha.rotas.length > 0) expect(linha.semRota, nome).toBeUndefined();
  });

  it.each(PARES)("%s × %s %s: a rota cobra o escopo da ferramenta e o papel de administrador", (_nome, metodo, arquivo, escopo) => {
    expect(cobrancaDaRota(arquivo, metodo)).toEqual({ scope: escopo, tokenRole: PAPEL_DA_CONFIGURACAO });
  });

  it("a ferramenta sem rota aponta o efeito pela API, e as rotas desse efeito cobram o mesmo que ela", () => {
    const semRota = LINHAS.filter(([, linha]) => linha.rotas.length === 0).map(([nome]) => nome);
    expect(semRota).toEqual(["crm_rollback_ai_agent"]);
    for (const [arquivo, metodo] of [[VERSOES, "POST"], [PUBLICAR, "POST"]] as const) {
      expect(cobrancaDaRota(arquivo, metodo)).toEqual({ scope: "config:write", tokenRole: PAPEL_DA_CONFIGURACAO });
    }
  });

  it("leitura declara config:read e escrita declara config:write", () => {
    for (const [nome, { escopo }] of LINHAS) {
      expect(escopo, nome).toBe(definicao(nome).category === "read" ? "config:read" : "config:write");
    }
  });

  it("a API confere o escopo antes do papel, e o servidor MCP confere a configuração antes do papel da ferramenta", () => {
    const api = fonteDoArquivo("lib/api/auth-dual.ts");
    const escopoNaApi = api.indexOf("ensureScope(auth.scopes, scope)");
    const papelNaApi = api.indexOf("ensureRole(papelDoBearer, tokenRole ?? role)");
    expect(escopoNaApi).toBeGreaterThan(0);
    expect(papelNaApi).toBeGreaterThan(escopoNaApi);

    const mcp = fonteDoArquivo("lib/mcp/server.ts");
    const ordem = [
      "ensureScope(auth.scopes, tool.requiresScope)",
      "recusaDeConfiguracao(tool, auth.scopes, auth.role)",
      "ensureRole(auth.role, tool.requiresRole)",
    ].map((trecho) => mcp.indexOf(trecho));
    expect(ordem.every((posicao) => posicao > 0)).toBe(true);
    expect(ordem).toEqual([...ordem].sort((a, b) => a - b));
  });

  it("CONTROLE POSITIVO: o leitor da rota distingue o método, o método ausente e a aspa simples", () => {
    // A mesma rota cobra escopos diferentes por método.
    expect(cobrancaDaRota("app/api/v1/ai/memory/route.ts", "GET").scope).toBe("config:read");
    expect(cobrancaDaRota("app/api/v1/ai/memory/route.ts", "POST").scope).toBe("config:write");
    expect(cobrancaDaRota("app/api/v1/ai/agents/route.ts", "DELETE")).toEqual({ scope: null, tokenRole: null });
    // Rota fora da classe: pede `mcp:read`, sem `tokenRole`.
    expect(cobrancaDaRota("app/api/v1/conversations/[id]/passagens/route.ts", "GET")).toEqual({
      scope: "mcp:read",
      tokenRole: null,
    });
    const comAspaSimples =
      "export async function GET(req) {\n  const a = await resolveAuthDual(req, {\n    role: 'manager',\n" +
      "    scope: 'config:read',\n    tokenRole: 'admin',\n  });\n}\nexport async function POST(req) {\n" +
      "  const a = await resolveAuthDual(req ?? outro, { role: 'admin', scope: 'mcp:write' });\n}\n";
    expect(cobrancaNoCorpo(corpoDoMetodo(comAspaSimples, "GET"))).toEqual({ scope: "config:read", tokenRole: "admin" });
    expect(cobrancaNoCorpo(corpoDoMetodo(comAspaSimples, "POST"))).toEqual({ scope: "mcp:write", tokenRole: null });
  });
});

// ---------------------------------------------------------------------------
// 4. Varredura das rotas: toda rota da API que cita tabela de instrução e aceita
//    token cobra a dupla de configuração.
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

const tocaInstrucao = (fonte: string): boolean =>
  TABELAS_DE_INSTRUCAO.some((tabela) => new RegExp(`["'\`]${tabela}["'\`]`).test(fonte)) ||
  /["']@\/lib\/ai\/agents\/edicao["']/.test(fonte);

/** Porta que cita tabela de instrução, aceita token e não cobra a dupla, com o motivo. */
const ROTAS_SEM_A_DUPLA: Readonly<Record<string, string>> = {
  "GET app/api/v1/ai/agents/route.ts":
    "Lista os assistentes para quem opera com `mcp:read`. O texto das instruções (`system_prompt`) sai só para " +
    "o token que lê a configuração, pela regra de `lib/mcp/alcance-de-configuracao.ts`.",
  "GET app/api/v1/channel-sessions/[id]/route.ts":
    "Conta as versões ligadas ao canal para decidir entre apagar e arquivar; não devolve linha de versão.",
  "GET app/api/v1/conversations/[id]/passagens/route.ts":
    "É o cartão de quem assume a conversa: lê a hora e as ferramentas dos turnos para dizer quantos " +
    "envios saíram no turno da passagem. Leitura do atendimento, sem texto de instrução.",
};

const PASTA_DA_API = "app/api/v1";

function rotasDaApi(pasta: string = PASTA_DA_API): string[] {
  return readdirSync(join(process.cwd(), pasta), { withFileTypes: true }).flatMap((entrada) => {
    if (entrada.isDirectory()) return rotasDaApi(`${pasta}/${entrada.name}`);
    return entrada.name === "route.ts" ? [`${pasta}/${entrada.name}`] : [];
  });
}

const ocorrencias = (texto: string, trecho: string): number => texto.split(trecho).length - 1;

/**
 * As portas de uma rota que cita tabela de instrução, aceitam token e cobram outra coisa
 * que `config:read` (GET) ou `config:write` (os demais) com papel de administrador.
 */
function foraDaDupla(arquivo: string, fonte: string): string[] {
  if (!tocaInstrucao(fonte)) return [];
  const corpos = METODOS.map((metodo) => [metodo, corpoDoMetodo(fonte, metodo)] as const);
  const achados = corpos.flatMap(([metodo, corpo]) => {
    if (corpo === null || !corpo.includes("resolveAuthDual(")) return [];
    if (`${metodo} ${arquivo}` in ROTAS_SEM_A_DUPLA) return [];
    const { scope, tokenRole } = cobrancaNoCorpo(corpo);
    const esperado = metodo === "GET" ? "config:read" : "config:write";
    return scope === esperado && tokenRole === PAPEL_DA_CONFIGURACAO ? [] : [`${metodo} ${arquivo}: ${scope} / ${tokenRole}`];
  });
  // Chamada fora do corpo de um método exportado não é lida acima: o arquivo é apontado.
  const noArquivo = ocorrencias(fonte, "await resolveAuthDual(");
  const nosMetodos = corpos.reduce((soma, [, corpo]) => soma + ocorrencias(corpo ?? "", "await resolveAuthDual("), 0);
  return noArquivo === nosMetodos ? achados : [...achados, `${arquivo}: resolveAuthDual fora de método exportado`];
}

describe("varredura — rota da API que cita tabela de instrução e aceita token cobra a dupla de configuração", () => {
  const rotas = rotasDaApi();
  const daClasse = rotas.filter((arquivo) => tocaInstrucao(fonteDoArquivo(arquivo)));

  it("há rota para varrer, e as de listar, criar e ler versões são alcançadas", () => {
    expect(rotas.length).toBeGreaterThan(300);
    expect(daClasse.length).toBeGreaterThan(20);
    for (const arquivo of [
      "app/api/v1/ai/agents/route.ts",
      VERSOES,
      UMA_VERSAO,
      PUBLICAR,
      "app/api/v1/ai/memory/route.ts",
      "app/api/v1/ai/knowledge/sources/route.ts",
      "app/api/v1/ai/turn-traces/route.ts",
    ]) {
      expect(daClasse, arquivo).toContain(arquivo);
    }
  });

  it("nenhuma porta da classe cobra outra coisa do token", () => {
    expect(daClasse.flatMap((arquivo) => foraDaDupla(arquivo, fonteDoArquivo(arquivo)))).toEqual([]);
  });

  it("a lista de exceção só nomeia porta que existe, aceita token e cita a tabela, com motivo escrito", () => {
    for (const [porta, motivo] of Object.entries(ROTAS_SEM_A_DUPLA)) {
      const [metodo = "", arquivo = ""] = porta.split(" ");
      expect(daClasse, porta).toContain(arquivo);
      expect(corpoDoMetodo(fonteDoArquivo(arquivo), metodo) ?? "", porta).toContain("resolveAuthDual(");
      expect(motivo.length, porta).toBeGreaterThan(40);
    }
  });

  it("a listagem de assistentes tira o system_prompt do item pela regra de alcance, e só ele", () => {
    const listagem = corpoDoMetodo(fonteDoArquivo("app/api/v1/ai/agents/route.ts"), "GET") ?? "";
    expect(cobrancaNoCorpo(listagem)).toEqual({ scope: "mcp:read", tokenRole: null });
    expect(listagem).toContain('alcanceDeConfiguracao(authz.scopes ?? [], authz.papelDoToken ?? "viewer").le');
    expect(listagem).toContain('campo !== "system_prompt"');
  });

  it("CONTROLE POSITIVO: rota nova sobre tabela de instrução que aceita token com mcp:* é apanhada", () => {
    const corpo = (escopo: string, papel: string) =>
      "export async function GET(req) {\n  const a = await resolveAuthDual(req, {\n" +
      `    role: "manager",\n    scope: "${escopo}",\n${papel}  });\n` +
      '  return a.supabase.from("skill_versions").select("body");\n}\n';
    const arquivo = "app/api/v1/ai/nova/route.ts";
    expect(foraDaDupla(arquivo, corpo("mcp:read", ""))).toEqual([`GET ${arquivo}: mcp:read / null`]);
    expect(foraDaDupla(arquivo, corpo("config:read", ""))).toEqual([`GET ${arquivo}: config:read / null`]);
    expect(foraDaDupla(arquivo, corpo("config:write", '    tokenRole: "admin",\n'))).toEqual([`GET ${arquivo}: config:write / admin`]);
    expect(foraDaDupla(arquivo, corpo("config:read", '    tokenRole: "admin",\n'))).toEqual([]);
    // Rota que não cita tabela de instrução não entra.
    expect(foraDaDupla(arquivo, corpo("mcp:read", "").replace("skill_versions", "crm_tasks"))).toEqual([]);
    // Só sessão (`requireRole`): não há token para cobrar.
    expect(foraDaDupla(arquivo, corpo("mcp:read", "").replace("resolveAuthDual(req, {", "requireRole({"))).toEqual([]);
    // A chamada num ajudante, fora do método exportado, não passa calada.
    const comAjudante = "async function porta(req) {\n  return await resolveAuthDual(req, {});\n}\n" + corpo("config:read", '    tokenRole: "admin",\n');
    expect(foraDaDupla(arquivo, comAjudante)).toEqual([`${arquivo}: resolveAuthDual fora de método exportado`]);
  });
});

// ---------------------------------------------------------------------------
// 5. Varredura das ferramentas: a que toca uma tabela de instrução nasce com o campo.
// ---------------------------------------------------------------------------

/** Ferramenta de arquivo que toca tabela de instrução e não declara o campo, com o motivo. */
const SEM_ESCOPO_DE_CONFIGURACAO: Readonly<Record<string, string>> = {
  crm_list_ai_agents:
    "Lista nome, canal, pausa e o número das versões de cada assistente, sem o texto das instruções. " +
    "A listagem da API entrega esse texto só ao token que lê a configuração.",
  crm_search_knowledge:
    "É a consulta aos materiais que o atendimento faz a cada resposta: o assistente e as integrações " +
    "que respondem clientes a chamam com `mcp:read`.",
};

const PASTA_DAS_FERRAMENTAS = "lib/mcp/tools";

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
    // A listagem do MCP não seleciona o texto das instruções; a da API seleciona, e o entrega pela regra de alcance.
    const fonte = fonteDe("agentes.ts");
    const listagem = fonte.slice(fonte.indexOf('name: "crm_list_ai_agents"'), fonte.indexOf('name: "crm_get_ai_agent_version"'));
    expect(listagem.length).toBeGreaterThan(200);
    expect(listagem).not.toContain("system_prompt");
    expect(fonteDoArquivo("app/api/v1/ai/agents/route.ts")).toMatch(/const AGENT_COLUMNS =\s*"[^"]*\bsystem_prompt\b/);
  });

  it("toda ferramenta de config:write está numa das duas listas, e a marca foraDaConexao bate com a lista", () => {
    const deEscrita = allTools.filter((t) => t.escopoDeConfiguracao === "config:write");
    const naTela = Object.keys(FORA_DA_CONEXAO);
    expect(deEscrita.map((t) => t.name).sort()).toEqual([...PREPARAM, ...naTela].sort());
    expect(deEscrita.filter((t) => t.foraDaConexao === true).map((t) => t.name).sort()).toEqual([...naTela].sort());
    // A marca é só de ferramenta de `config:write`.
    expect(allTools.filter((t) => t.foraDaConexao && t.escopoDeConfiguracao !== "config:write").map((t) => t.name)).toEqual([]);
  });

  it("toda ferramenta com a marca tem a sua recusa escrita, com o código próprio na frente", () => {
    for (const [nome, codigo] of Object.entries(FORA_DA_CONEXAO)) {
      const texto = recusaDeConfiguracao(definicao(nome), LER_E_ALTERAR, "admin") ?? "";
      expect(texto.startsWith(codigo), `${nome}: ${texto}`).toBe(true);
    }
    // Ferramenta com a marca e sem texto próprio recebe a recusa geral, nunca a passagem.
    const semTexto = recusaDeConfiguracao(
      { name: "crm_nova", requiresScope: "mcp:write", escopoDeConfiguracao: "config:write", foraDaConexao: true },
      LER_E_ALTERAR,
      "admin",
    );
    expect(semTexto).toMatch(/^feito_na_tela: /);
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
// 6. O turno do assistente que atende.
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
    // A anotação é uma linha; o aviso na Central de quando ela nasce pendente é outra tabela.
    const anotacoes = banco.inseridos.filter((i) => i.tabela === "org_memory_entries");
    expect(anotacoes).toHaveLength(1);
    expect(anotacoes[0]).toMatchObject({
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
// 7. O índice do manual diz o que o token alcança.
// ---------------------------------------------------------------------------

type Indice = {
  seu_token: {
    papel: string;
    escreve: boolean;
    configura: { le: boolean; altera: boolean; publica: boolean };
    regra?: string;
  };
};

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
/** Com e sem `mcp:write`: a ferramenta de alterar pede os dois escopos. */
const BASES: string[][] = [["mcp:read"], ["mcp:read", "mcp:write"]];
/** Cada token comum e a conexão por autorização de mesmos escopos. */
const MARCAS: string[][] = [[], [ESCOPO_SO_MCP]];
const TOKENS = PAPEIS.flatMap((papel) =>
  BASES.flatMap((base) =>
    CONJUNTOS.flatMap((config) => MARCAS.map((marca): [Role, string[]] => [papel, [...base, ...config, ...marca]])),
  ),
);

describe("crm_get_guide — seu_token.configura reflete o token", () => {
  it("administrador com os dois escopos lê e altera; com um só, só o que o escopo dá", async () => {
    const base = ["mcp:read", "mcp:write"];
    expect((await indiceDoGuia("admin", [...base, "config:read", "config:write"])).seu_token.configura).toEqual({
      le: true,
      altera: true,
      publica: true,
    });
    expect((await indiceDoGuia("admin", [...base, "config:read"])).seu_token.configura).toEqual({
      le: true,
      altera: false,
      publica: false,
    });
    expect((await indiceDoGuia("admin", [...base, "config:write"])).seu_token.configura).toEqual({
      le: false,
      altera: true,
      publica: true,
    });
    expect((await indiceDoGuia("admin", base)).seu_token.configura).toEqual({ le: false, altera: false, publica: false });
  });

  it("administrador com config:write e sem mcp:write não altera; com config:read e sem mcp:read não lê", async () => {
    const config = ["config:read", "config:write"];
    expect((await indiceDoGuia("admin", ["mcp:read", ...config])).seu_token).toMatchObject({
      escreve: false,
      configura: { le: true, altera: false, publica: false },
    });
    expect((await indiceDoGuia("admin", ["mcp:write", ...config])).seu_token.configura).toEqual({
      le: false,
      altera: true,
      publica: true,
    });
  });

  it("papel abaixo de administrador não configura, com ou sem os escopos", async () => {
    for (const papel of ["agent", "ai_operator", "manager"] as const) {
      const indice = await indiceDoGuia(papel, ["mcp:read", "mcp:write", "config:read", "config:write"]);
      expect(indice.seu_token.configura, papel).toEqual({ le: false, altera: false, publica: false });
    }
  });

  it('a conexão "Ler e alterar" lê, prepara e não publica, e o índice leva a regra de onde concluir', async () => {
    const indice = await indiceDoGuia("admin", LER_E_ALTERAR);
    expect(indice.seu_token).toEqual({
      papel: "admin",
      escreve: true,
      configura: { le: true, altera: true, publica: false },
      regra: REGRA_DA_CONEXAO_QUE_PREPARA,
    });
    // O teto do índice em `lib/mcp/guia/guia.test.ts`, com a regra mais longa das duas.
    expect(JSON.stringify(indice).length).toBeLessThanOrEqual(2000);
    expect(REGRA_DA_CONEXAO_QUE_PREPARA).toContain("Publicar, voltar versão e anotar aprendizado");
  });

  it('a conexão "Somente ler" lê, e o índice leva a regra de quem só lê', async () => {
    expect((await indiceDoGuia("admin", SOMENTE_LER)).seu_token).toEqual({
      papel: "admin",
      escreve: false,
      configura: { le: true, altera: false, publica: false },
      regra: REGRA_DO_TOKEN_QUE_SO_LE,
    });
  });

  it("o token comum que altera também publica, e o índice dele não leva regra", async () => {
    const indice = await indiceDoGuia("admin", ["mcp:read", "mcp:write", "config:read", "config:write"]);
    expect(indice.seu_token.regra).toBeUndefined();
  });

  // O índice e o servidor respondem a mesma pergunta por caminhos diferentes:
  // para cada token, o que o índice anuncia é o que a chamada de verdade aceita.
  it.each(TOKENS)("papel %s com %j: o índice anuncia o que o servidor aceita", async (papel, escopos) => {
    const passa = async (nome: string): Promise<boolean> => {
      espiarHandler(nome);
      const resultado = await chamarPelaRota(nome, FERRAMENTAS_DE_CONFIGURACAO[nome]!.args, papel, escopos);
      return resultado.isError !== true;
    };

    const { configura } = (await indiceDoGuia(papel, escopos)).seu_token;

    expect(configura.le).toBe(await passa("crm_get_org_memory"));
    expect(configura.altera).toBe(await passa("crm_save_ai_agent_draft"));
    expect(configura.publica).toBe(await passa("crm_publish_ai_agent_version"));
    expect(configura.publica).toBe(await passa("crm_save_org_memory"));
  });
});
