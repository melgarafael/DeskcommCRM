/**
 * GEMINI PELA CONTA GOOGLE (CODE ASSIST) — O VOCABULÁRIO, SEM I/O.
 *
 * O plano de consumidor do Gemini **não** vira cota da Developer API: chave do
 * AI Studio é outra carteira. O caminho que a conta Google oferece é o Cloud
 * Code Assist, o mesmo backend que o Gemini CLI usa — e ele fala um dialeto
 * próprio, que este módulo traduz:
 *
 *   - endpoint `https://cloudcode-pa.googleapis.com/v1internal:<método>`;
 *   - corpo embrulhado em `{ model, project, user_prompt_id, request }`, onde
 *     `request` é exatamente o corpo que o SDK do Google geraria;
 *   - resposta embrulhada em `{ response: <resposta do Gemini> }`;
 *   - streaming em SSE, com CADA evento embrulhado do mesmo jeito.
 *
 * Medido nos relatos de campo do ecossistema (issue #578 do zeroclaw-labs,
 * #67609 do openclaw, doc do provider Gemini do ZeroClaw): mandar o token OAuth
 * para `generativelanguage.googleapis.com/v1beta` devolve
 * `403 ACCESS_TOKEN_SCOPE_INSUFFICIENT` — o escopo do consentimento é
 * `cloud-platform`, e só o endpoint do Code Assist o aceita.
 *
 * ## Por que aqui e não dentro do adaptador
 *
 * Tudo neste arquivo é função pura sobre strings/JSON: montar a URL de
 * consentimento, montar os corpos de troca e de renovação, embrulhar o pedido,
 * desembrulhar a resposta e desembrulhar um evento de SSE. A parte que erra é a
 * tradução, e ela precisa ser exercitável sem rede e sem conta Google. Quem faz
 * I/O (fetch, banco) são `login-gemini.ts` e as rotas.
 *
 * ## O que este módulo NÃO promete
 *
 * O `client_id` do Gemini CLI é público, mas é de um cliente do tipo "installed
 * app": o redirect registrado nele é o loopback do CLI (`127.0.0.1`), não um
 * domínio nosso. Por isso a configuração é por instalação
 * (`GOOGLE_CODE_ASSIST_CLIENT_ID`/`_SECRET`), e sem ela o recurso fica
 * desligado com a mensagem dizendo o que configurar — em vez de um botão que
 * termina em `redirect_uri_mismatch`.
 */

/** O `provider` da linha de credencial. Um por empresa, como a assinatura da OpenAI. */
export const PROVEDOR_GEMINI_ASSINATURA = "google-assinatura";

/** O rótulo da linha na tela de Credenciais. */
export const ROTULO_DO_LOGIN_GEMINI = "Assinatura do Google (Gemini)";

export const ENDPOINT_CODE_ASSIST = "https://cloudcode-pa.googleapis.com";

/** Só este escopo: é o que o Code Assist aceita (ver `403 ACCESS_TOKEN_SCOPE_INSUFFICIENT`). */
export const ESCOPO_CODE_ASSIST = "https://www.googleapis.com/auth/cloud-platform";

export const ENDPOINT_DE_AUTORIZACAO = "https://accounts.google.com/o/oauth2/v2/auth";
export const ENDPOINT_DE_TOKEN = "https://oauth2.googleapis.com/token";

/**
 * As duas variáveis que a instalação precisa declarar. Sem elas o recurso fica
 * desligado — e a tela diz o nome delas, não "erro inesperado".
 *
 * `_SECRET` é opcional para clientes públicos com PKCE, mas o Google emite
 * segredo para o tipo "Web application", que é o único com redirect https
 * nosso. Guardamos e mandamos quando existir.
 */
export const VARIAVEIS_DO_GEMINI = [
  "GOOGLE_CODE_ASSIST_CLIENT_ID",
  "GOOGLE_CODE_ASSIST_CLIENT_SECRET",
] as const;

export interface ConfigDoGeminiCodeAssist {
  clientId: string;
  clientSecret: string | null;
  redirectUri: string;
}

/** O caminho do callback — a URL que a instalação registra no app OAuth do Google. */
export const CAMINHO_DO_CALLBACK = "/api/v1/ai/credentials/gemini/callback";

function texto(valor: string | undefined | null): string | null {
  const limpo = (valor ?? "").trim();
  return limpo === "" ? null : limpo;
}

/**
 * Lê a configuração da instalação. Devolve `null` quando falta qualquer peça —
 * e `null` é a resposta que a tela transforma em "configure isto", nunca em
 * exceção: um recurso opcional mal configurado não pode derrubar a tela de
 * credenciais inteira.
 */
export function lerConfigDoGeminiCodeAssist(
  env: Record<string, string | undefined> = process.env,
  baseUrl?: string | null,
): ConfigDoGeminiCodeAssist | null {
  const clientId = texto(env.GOOGLE_CODE_ASSIST_CLIENT_ID);
  const base = texto(baseUrl) ?? texto(env.APP_URL) ?? texto(env.NEXT_PUBLIC_APP_URL);
  if (!clientId || !base) return null;
  return {
    clientId,
    clientSecret: texto(env.GOOGLE_CODE_ASSIST_CLIENT_SECRET),
    redirectUri: `${base.replace(/\/+$/, "")}${CAMINHO_DO_CALLBACK}`,
  };
}

/** O que falta para o recurso ligar — na ordem em que a pessoa deve ler. */
export function variaveisFaltando(
  env: Record<string, string | undefined> = process.env,
  baseUrl?: string | null,
): string[] {
  const faltando: string[] = [];
  if (!texto(env.GOOGLE_CODE_ASSIST_CLIENT_ID)) faltando.push("GOOGLE_CODE_ASSIST_CLIENT_ID");
  const base = texto(baseUrl) ?? texto(env.APP_URL) ?? texto(env.NEXT_PUBLIC_APP_URL);
  if (!base) faltando.push("APP_URL");
  return faltando;
}

export interface PedidoDeAutorizacao {
  config: ConfigDoGeminiCodeAssist;
  state: string;
  codeChallenge: string;
  /** Sugestão de conta; o Google ainda pergunta (`prompt=consent`). */
  loginHint?: string | null;
}

/**
 * A URL de consentimento.
 *
 * `access_type=offline` + `prompt=consent` são o que faz o Google devolver
 * `refresh_token` — sem eles vem só o `access_token` de uma hora, e a empresa
 * teria de reconectar todo dia (mesma armadilha documentada em
 * `lib/agenda/google/oauth.ts`). PKCE S256 porque o segredo do cliente não é
 * segredo de verdade num app distribuído.
 */
export function urlDeAutorizacao(p: PedidoDeAutorizacao): string {
  const url = new URL(ENDPOINT_DE_AUTORIZACAO);
  url.searchParams.set("client_id", p.config.clientId);
  url.searchParams.set("redirect_uri", p.config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", `${ESCOPO_CODE_ASSIST} openid email profile`);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("code_challenge", p.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", p.state);
  const hint = texto(p.loginHint ?? null);
  if (hint) url.searchParams.set("login_hint", hint);
  return url.toString();
}

/** Corpo do POST de troca do código pelo par de tokens. */
export function corpoDaTroca(p: {
  config: ConfigDoGeminiCodeAssist;
  code: string;
  codeVerifier: string;
}): Record<string, string> {
  return {
    client_id: p.config.clientId,
    ...(p.config.clientSecret ? { client_secret: p.config.clientSecret } : {}),
    code: p.code,
    code_verifier: p.codeVerifier,
    grant_type: "authorization_code",
    redirect_uri: p.config.redirectUri,
  };
}

/** Corpo do POST de renovação. `refresh_token` do Google NÃO rotaciona, mas o access expira em 1 h. */
export function corpoDaRenovacao(p: {
  config: ConfigDoGeminiCodeAssist;
  refreshToken: string;
}): Record<string, string> {
  return {
    client_id: p.config.clientId,
    ...(p.config.clientSecret ? { client_secret: p.config.clientSecret } : {}),
    refresh_token: p.refreshToken,
    grant_type: "refresh_token",
  };
}

/** O par que fica gravado (cifrado) na linha da empresa. */
export interface TokensDoGemini {
  access_token: string;
  refresh_token: string;
  /** `expires_at` absoluto em segundos — o `expires_in` do Google é relativo. */
  expires_at: number | null;
  /** O projeto que o Code Assist atribuiu (`loadCodeAssist`), usado no envelope. */
  projeto: string | null;
  email?: string;
  scopes: string[];
}

/** `expires_in` (segundos, relativo) → instante absoluto. */
export function instanteDeExpiracao(
  expiresIn: number | string | null | undefined,
  agora = Date.now(),
): number | null {
  const segundos = typeof expiresIn === "string" ? Number(expiresIn) : expiresIn;
  if (typeof segundos !== "number" || !Number.isFinite(segundos) || segundos <= 0) return null;
  return Math.floor(agora / 1000) + segundos;
}

/**
 * O projeto sai de `loadCodeAssist`, em dois lugares possíveis conforme a conta:
 * `cloudaicompanionProject` quando já existe, e dentro de
 * `currentTier`/`allowedTiers` quando o backend devolve o objeto. Sem projeto o
 * envelope é recusado pelo Code Assist, então isto é pré-condição de conexão,
 * não detalhe.
 */
export function lerProjetoDeLoadCodeAssist(resposta: unknown): string | null {
  if (typeof resposta !== "object" || resposta === null) return null;
  const raiz = resposta as Record<string, unknown>;
  const direto = raiz.cloudaicompanionProject;
  if (typeof direto === "string" && direto.trim() !== "") return direto;
  if (typeof direto === "object" && direto !== null) {
    const id = (direto as Record<string, unknown>).id;
    if (typeof id === "string" && id.trim() !== "") return id;
  }
  // Algumas contas devolvem `{ currentTier: { id } }` e nenhum projeto — aí não
  // há como inferir o projeto, e é honesto devolver null (a rota pede para
  // escolher o projeto) em vez de mandar string vazia e levar 400 do backend.
  return null;
}

/** O pedido que o Code Assist espera, montado a partir do corpo do SDK. */
export interface EnvelopeDeGeracao {
  model: string;
  project: string;
  user_prompt_id: string;
  request: unknown;
}

export function envelopeDeGeracao(p: {
  modelo: string;
  projeto: string;
  corpo: unknown;
  idDoPedido: string;
}): EnvelopeDeGeracao {
  return {
    model: p.modelo,
    project: p.projeto,
    user_prompt_id: p.idDoPedido,
    request: p.corpo,
  };
}

/** `{ response: X }` → `X`. Sem envelope, devolve o que veio (defensivo). */
export function desembrulharResposta<T>(json: unknown): T {
  if (typeof json === "object" && json !== null && "response" in (json as Record<string, unknown>)) {
    return (json as Record<string, unknown>).response as T;
  }
  return json as T;
}

/**
 * Uma linha de SSE do Code Assist → a linha que o SDK do Google entende.
 *
 * O Code Assist manda `data: {"response":{"candidates":[...]}}`; o SDK espera
 * `data: {"candidates":[...]}`. `[DONE]`, linhas vazias, comentários (`:`) e
 * campos que não são `data:` voltam como estão — o consumidor decide.
 */
export function desembrulharEventoSse(linha: string): string {
  const prefixo = "data:";
  if (!linha.startsWith(prefixo)) return linha;
  const bruto = linha.slice(prefixo.length).trim();
  if (bruto === "" || bruto === "[DONE]") return linha;
  let json: unknown;
  try {
    json = JSON.parse(bruto);
  } catch {
    // Evento corrompido não pode derrubar o stream inteiro: repassa como veio e
    // deixa o SDK reclamar, que é onde o erro fica visível com contexto.
    return linha;
  }
  return `${prefixo} ${JSON.stringify(desembrulharResposta(json))}`;
}

/** O nome do modelo na URL do SDK (`/v1beta/models/<modelo>:streamGenerateContent`). */
export function modeloDaUrl(url: string): { modelo: string; metodo: string } | null {
  const casamento = /\/models\/([^:/?]+):([A-Za-z]+)/.exec(url);
  if (!casamento) return null;
  const [, modelo, metodo] = casamento;
  // Com `noUncheckedIndexedAccess`, um grupo de captura é `string | undefined`.
  // O regex acima garante os dois, mas o tipo não sabe — e um `!` aqui viraria
  // o mesmo furo que a checagem existe para evitar.
  if (!modelo || !metodo) return null;
  return { modelo: decodeURIComponent(modelo), metodo };
}
