/**
 * O que um token alcança nas ferramentas de configuração do assistente — as que
 * declaram `escopoDeConfiguracao`. A regra mora só aqui: a guarda de
 * `lib/mcp/server.ts` decide por `recusaDeConfiguracao`, `crm_get_guide`
 * anuncia `alcanceDeConfiguracao` em `seu_token.configura`, e a listagem de
 * `/api/v1/ai/agents` entrega o texto das instruções a quem `le`.
 *
 * Dois tipos de token:
 *   - o token comum (tela API Tokens, chave de integração) alcança com o papel
 *     de administrador, o escopo de MCP da ferramenta e o escopo de
 *     configuração — a mesma dupla que a rota da API cobra;
 *   - a conexão por autorização (o token que o banco emite com `aud:mcp`,
 *     sempre de administrador) lê com `mcp:read` e prepara com `mcp:write`. As
 *     ferramentas marcadas com `foraDaConexao` ela não executa, com qualquer
 *     escopo: são feitas por uma pessoa na tela ou por um token comum.
 *
 * Só importa tipos: `lib/mcp/guia/index.ts` lê este arquivo, e o guia não
 * importa nada que alcance banco ou rede.
 */
import type { Role } from "@/lib/auth/types";

import type { McpToolDefinition } from "./types";

/** O valor de `ESCOPO_SO_MCP` (`./auth`), repetido para este arquivo seguir sem import de execução. */
const MARCA_DA_CONEXAO = "aud:mcp";

export interface AlcanceDeConfiguracao {
  /** O token é a conexão por autorização. */
  conexao: boolean;
  /** Alcança as ferramentas de `escopoDeConfiguracao: "config:read"`. */
  le: boolean;
  /** Alcança as de `config:write` sem a marca `foraDaConexao`: rascunho e teste. */
  altera: boolean;
  /** Alcança as de `config:write` com a marca `foraDaConexao`. */
  publica: boolean;
}

export function alcanceDeConfiguracao(scopes: readonly string[], role: Role): AlcanceDeConfiguracao {
  const tem = (escopo: string): boolean => scopes.includes(escopo);
  const administra = role === "admin";
  if (tem(MARCA_DA_CONEXAO)) {
    return { conexao: true, le: administra && tem("mcp:read"), altera: administra && tem("mcp:write"), publica: false };
  }
  const altera = administra && tem("mcp:write") && tem("config:write");
  return { conexao: false, le: administra && tem("mcp:read") && tem("config:read"), altera, publica: altera };
}

const COM_TOKEN =
  "Um aplicativo conectado com token de administrador e a permissão config:write também faz. " +
  "Diga isso à pessoa; repetir a chamada por esta conexão devolve a mesma resposta.";

/** O que a conexão recebe ao chamar uma ferramenta `foraDaConexao`: onde a pessoa faz, na tela. */
const NA_TELA: Record<string, string> = {
  crm_publish_ai_agent_version:
    "publicar_e_na_tela: esta conexão prepara e testa o rascunho; publicar é feito por uma pessoa na tela Agentes " +
    "(menu Agente de IA): abrir o assistente e usar o botão Publicar. O rascunho continua salvo. " +
    COM_TOKEN,
  crm_rollback_ai_agent:
    "voltar_versao_e_na_tela: voltar a uma versão anterior é feito por uma pessoa na tela Agentes (menu Agente de " +
    "IA): abrir o assistente, aba Desempenho, Histórico de versões, botão Reverter. " +
    COM_TOKEN,
  crm_save_org_memory:
    "aprendizado_e_na_tela: anotar aprendizado é feito por uma pessoa na tela Memória (Agente de IA › Ver tudo em " +
    "IA), botão Novo aprendizado. " +
    COM_TOKEN,
};

type FerramentaDeConfiguracao = Pick<
  McpToolDefinition,
  "name" | "requiresScope" | "escopoDeConfiguracao" | "foraDaConexao"
>;

/**
 * `null` quando o token alcança a ferramenta; senão, o texto da recusa. Quem
 * decide é `alcanceDeConfiguracao`; o resto da função só escolhe o texto, na
 * ordem em que cada tipo de token é cobrado: no token comum o escopo e depois
 * o papel, como em `resolveAuthDual` (`lib/api/auth-dual.ts`); na conexão o
 * papel vem primeiro.
 */
export function recusaDeConfiguracao(
  tool: FerramentaDeConfiguracao,
  scopes: readonly string[],
  role: Role,
): string | null {
  if (tool.escopoDeConfiguracao === undefined) return null;
  const alcance = alcanceDeConfiguracao(scopes, role);
  const alcanca =
    tool.escopoDeConfiguracao === "config:read" ? alcance.le : tool.foraDaConexao ? alcance.publica : alcance.altera;
  if (alcanca) return null;

  const semEscopo = (escopo: string): string => `Token missing required scope '${escopo}'.`;
  const semPapel = `Role '${role}' insufficient (required: 'admin').`;
  if (alcance.conexao) {
    if (role !== "admin") return semPapel;
    if (tool.foraDaConexao) {
      return (
        NA_TELA[tool.name] ??
        `feito_na_tela: esta ação é feita por uma pessoa na tela do CRM, no menu Agente de IA. ${COM_TOKEN}`
      );
    }
    return semEscopo(tool.requiresScope);
  }
  if (!scopes.includes(tool.escopoDeConfiguracao)) return semEscopo(tool.escopoDeConfiguracao);
  return role === "admin" ? semEscopo(tool.requiresScope) : semPapel;
}
