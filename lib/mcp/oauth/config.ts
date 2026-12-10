/**
 * OAuth 2.1 do MCP do CRM — endereços, escopos e prazos.
 *
 * O CRM é o servidor de autorização do PRÓPRIO recurso (`/api/mcp`), seguindo a
 * especificação de autorização do MCP: metadados do recurso (RFC 9728), do
 * servidor (RFC 8414), registro dinâmico (RFC 7591), código com PKCE S256 e
 * rotação de refresh token. Existe porque o ChatGPT (e outros clientes) não
 * deixa colar um `Authorization: Bearer dsk_…` — só oferece OAuth ou "sem
 * autenticação" — e chave na URL é proibida (anti-pattern 12).
 *
 * A ORIGEM vem de `NEXT_PUBLIC_APP_URL`, nunca do `Host` da requisição: o
 * `issuer` e o `resource` são o que o cliente confere, e um cabeçalho forjado
 * não pode escolher para onde o consentimento aponta. Instalação com
 * `NEXT_PUBLIC_APP_URL` errado anuncia endereços errados — e o cliente recusa,
 * em vez de conectar no lugar errado.
 */
import { env } from "@/lib/env";

export const ESCOPOS_MCP = ["mcp:read", "mcp:write"] as const;

/**
 * OS DOIS ESCOPOS FINOS DE ESCRITA QUE A CONEXÃO OAuth TAMBÉM RECEBE (#5313).
 *
 * `mcp:write` é o "pode agir no CRM" genérico, e era só ele que a conexão OAuth
 * levava. Só que duas ferramentas de escrita pedem um escopo PRÓPRIO, mais fino
 * (`lib/api/escopos-do-token.ts`): `crm_update_contact` grava a ficha DIRETO só
 * com `contacts:write` — sem ele a mudança vira PROPOSTA —, e
 * `crm_close_conversation` (com pausar/retomar e reabrir a IA) RECUSA sem
 * `conversations:write`. Quem conecta Claude.ai ou ChatGPT não tem onde colar um
 * `dsk_…`, então não tinha como chegar a esses escopos: a única porta é esta.
 *
 * A elevação é EXPLÍCITA e VISÍVEL: entra só quando a pessoa, além de "Ler e
 * alterar", marca a caixa à parte, desmarcada de fábrica, na tela de
 * consentimento (`/oauth/mcp/consentir`), que descreve os dois poderes em texto
 * (doc de decisão 442, opção B — o mesmo padrão da tela API Tokens, onde
 * `contacts:write` também é uma escolha separada). O `escopos` concedido vai para
 * a auditoria. Sem a caixa nada muda: a conexão continua
 * `["mcp:read"]`/`["mcp:read", "mcp:write"]`.
 *
 * ⚠️ NÃO acrescente escopo aqui sem pedido de produto: cada linha desta lista é
 * um poder a mais numa conexão que dura até ser revogada. Os demais escopos de
 * escrita (negócios, agenda, tarefas…) seguem o mesmo padrão quando houver
 * pedido — não por simetria.
 */
export const ESCOPOS_DE_ESCRITA_FINA = ["contacts:write", "conversations:write"] as const;

/** Tudo o que o OAuth do MCP conhece: os dois gerais e os dois finos. */
export const ESCOPOS_CONHECIDOS = [...ESCOPOS_MCP, ...ESCOPOS_DE_ESCRITA_FINA] as const;

export type EscopoMcp = (typeof ESCOPOS_CONHECIDOS)[number];

/** A escolha da tela de consentimento: só ler, ou ler e alterar. */
export type AcessoDoConsentimento = "leitura" | "leitura_e_escrita";

/** Escopos que alteram dados: os que fazem a tela oferecer "Ler e alterar". */
const ESCOPOS_QUE_ALTERAM_DADOS: readonly EscopoMcp[] = ["mcp:write", ...ESCOPOS_DE_ESCRITA_FINA];

/** Prazos, em segundos. */
export const PRAZOS = {
  /** Código de autorização: uso único, o suficiente para o redirecionamento. */
  codigo: 5 * 60,
  /** Access token (`dsk_…`): curto, porque é o que viaja em toda chamada. */
  acesso: 60 * 60,
  /** Refresh token: renovado a cada uso; conexão parada 60 dias pede novo consentimento. */
  refresh: 60 * 24 * 60 * 60,
} as const;

export interface EnderecosOAuth {
  issuer: string;
  recurso: string;
  autorizacao: string;
  token: string;
  registro: string;
  revogacao: string;
  metadadosDoRecurso: string;
  metadadosDoServidor: string;
}

/** Origem pública da instalação (`https://crm.exemplo.com`), sem barra no fim. */
export function origemPublica(): string {
  return new URL(env.NEXT_PUBLIC_APP_URL).origin;
}

export function enderecosOAuth(origem: string = origemPublica()): EnderecosOAuth {
  return {
    issuer: origem,
    recurso: `${origem}/api/mcp`,
    autorizacao: `${origem}/api/mcp/oauth/authorize`,
    token: `${origem}/api/mcp/oauth/token`,
    registro: `${origem}/api/mcp/oauth/register`,
    revogacao: `${origem}/api/mcp/oauth/revoke`,
    metadadosDoRecurso: `${origem}/.well-known/oauth-protected-resource`,
    metadadosDoServidor: `${origem}/.well-known/oauth-authorization-server`,
  };
}

/**
 * `scope` do pedido (lista separada por espaço) → escopos do MCP que ele cita.
 * Escopo desconhecido é ignorado, não recusado: clientes pedem `openid` ou
 * `offline_access` por hábito, e recusar por isso só tranca quem conecta.
 * Pedido vazio = "o que a pessoa escolher na tela".
 */
export function escoposPedidos(scope: string | null | undefined): EscopoMcp[] {
  if (!scope) return [];
  const pedidos = new Set(scope.split(/\s+/).filter(Boolean));
  return ESCOPOS_CONHECIDOS.filter((e) => pedidos.has(e));
}

/** Escrita é oferecida quando o cliente a pediu — ou não pediu nada específico. */
export function escritaOferecida(pedidos: readonly EscopoMcp[]): boolean {
  return pedidos.length === 0 || pedidos.some((e) => ESCOPOS_QUE_ALTERAM_DADOS.includes(e));
}

/**
 * O QUE A CONEXÃO LEVA, decidido na tela de consentimento (#5313).
 *
 * "Somente ler" leva `mcp:read`. "Ler e alterar" leva `mcp:read` e `mcp:write`,
 * como sempre levou. Os dois finos de escrita entram SÓ com a caixa à parte
 * (`escritaDireta`), e sempre junto de `mcp:write`: toda ferramenta de escrita
 * exige `mcp:write` (`requiresScope`), então o escopo fino sozinho não abriria
 * ferramenta nenhuma; o que ele muda é o DESFECHO de duas delas (gravar a ficha
 * direto em vez de propor, e comandar a conversa em vez de recusar).
 *
 * `escritaDireta` com "Somente ler" não eleva nada aqui; a rota recusa essa
 * combinação antes (400), para a tela nunca prometer o que não concede.
 */
export function escoposConcedidos(acesso: AcessoDoConsentimento, escritaDireta: boolean): EscopoMcp[] {
  if (acesso === "leitura") return ["mcp:read"];
  return escritaDireta ? [...ESCOPOS_CONHECIDOS] : [...ESCOPOS_MCP];
}

/** O recurso pedido (RFC 8707) é este MCP? Ausente vale: o recurso é implícito. */
export function recursoConfere(pedido: string | null | undefined, recurso: string): boolean {
  if (!pedido) return true;
  return pedido.replace(/\/+$/, "") === recurso.replace(/\/+$/, "");
}
