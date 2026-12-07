/**
 * PROXY DE SAÍDA DO NÚMERO (e o padrão da empresa) — issue #4916, F1 + F4.
 *
 * ─── O problema ────────────────────────────────────────────────────────────
 *
 * Toda conexão por QR da instalação sai pelo mesmo IP público da VPS. Numa
 * instalação com várias empresas, ou vários números de uma empresa, o risco é
 * concentrado: um IP marcado derruba todos os números juntos. O WAHA aceita
 * proxy POR SESSÃO em `config.proxy` (`server`, `scheme`, `username`,
 * `password` — doc oficial "Proxy / Session Proxy Configuration"), então o que
 * falta é o CRM permitir informar e repassar o dado.
 *
 * ─── Onde mora cada coisa ──────────────────────────────────────────────────
 *
 * - Por NÚMERO: `channel_sessions.metadata.proxy`, o mesmo lugar da opção por
 *   conexão da #999 (`guardar_historico`) — jsonb já existente, sem migration.
 * - Padrão da EMPRESA: `organizations.settings.proxy`, o mesmo mecanismo de
 *   `settings.prospecting.provider`.
 *
 * A REGRA DA CASA é uma só, e esta função é a única cópia dela: o proxy do
 * número vence; sem ele, vale o da empresa; sem nenhum dos dois, não há proxy
 * e a sessão sai exatamente como saía antes desta fatia.
 *
 * ─── A senha ───────────────────────────────────────────────────────────────
 *
 * A senha vai para o `metadata` porque o WAHA precisa dela em texto para
 * autenticar no proxy, mas ela NUNCA volta para a tela, para o log nem para
 * resposta de API: `proxyParaTela()` monta o payload de leitura sem a chave, e
 * só diz `tem_senha`. Cifra em repouso (F2 da issue) é fatia própria — este
 * módulo é o único lugar que precisaria mudar.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** Chave do proxy por número dentro de `channel_sessions.metadata`. */
export const METADATA_PROXY = "proxy";
/** Chave do proxy padrão dentro de `organizations.settings`. */
export const SETTINGS_PROXY = "proxy";

export const PROXY_SCHEMES = ["http", "https", "socks5"] as const;
export type ProxyScheme = (typeof PROXY_SCHEMES)[number];

export interface ProxyDeSaida {
  scheme: ProxyScheme;
  /** `host:porta`, como o WAHA espera em `config.proxy.server`. */
  servidor: string;
  usuario: string | null;
  senha: string | null;
}

/** O que a TELA recebe. Sem `senha`, por construção — não é filtro de última hora. */
export interface ProxyParaTela {
  endereco: string;
  scheme: ProxyScheme;
  servidor: string;
  usuario: string | null;
  tem_senha: boolean;
}

/** Mensagem única de recusa, em pt-BR. A rota e a tela usam a MESMA frase. */
export const PROXY_INVALIDO =
  "Endereço de proxy inválido. Use host:porta, http://host:porta, https://host:porta ou socks5://host:porta.";

export const PROXY_USUARIO_INVALIDO =
  "Usuário do proxy inválido. Use até 200 caracteres, sem espaços nem dois-pontos.";

const ENDERECO = /^(?:(http|https|socks5):\/\/)?(\[[0-9a-fA-F:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?):(\d{1,5})$/i;
const USUARIO = /^[^\s:]{1,200}$/;
const SENHA_MAXIMA = 200;

/** O corpo que a tela envia. `senha` ausente = manter a que já está gravada. */
export interface ProxyInformado {
  endereco: string;
  usuario?: string | null;
  senha?: string | null;
}

export type ResultadoDoProxy =
  | { ok: true; proxy: ProxyDeSaida }
  | { ok: false; motivo: string };

/**
 * Normaliza e valida o que veio da tela: `host:porta` (esquema http, o default
 * do WAHA) ou URL com esquema `http`, `https` ou `socks5`.
 *
 * Credencial NÃO entra no endereço: `http://usuario:senha@host:3128` é recusado
 * com a instrução de usar os campos próprios. Aceitar as duas formas daria duas
 * verdades sobre onde a senha mora — e a que vem na URL apareceria em log de
 * acesso de qualquer camada do caminho.
 */
export function normalizarProxyDeSaida(
  entrada: ProxyInformado,
  senhaAnterior: string | null = null,
): ResultadoDoProxy {
  const endereco = typeof entrada.endereco === "string" ? entrada.endereco.trim() : "";
  if (!endereco || /\s/.test(endereco) || endereco.includes("@")) {
    return { ok: false, motivo: PROXY_INVALIDO };
  }
  const casou = ENDERECO.exec(endereco);
  if (!casou) return { ok: false, motivo: PROXY_INVALIDO };
  const [, esquema, host, portaTexto] = casou;
  const porta = Number(portaTexto);
  if (!Number.isInteger(porta) || porta < 1 || porta > 65535) {
    return { ok: false, motivo: PROXY_INVALIDO };
  }
  const scheme = ((esquema ?? "http").toLowerCase() as ProxyScheme);
  if (!PROXY_SCHEMES.includes(scheme)) return { ok: false, motivo: PROXY_INVALIDO };

  const usuarioBruto = entrada.usuario ?? null;
  const usuario = typeof usuarioBruto === "string" && usuarioBruto.trim() ? usuarioBruto.trim() : null;
  if (usuario && !USUARIO.test(usuario)) return { ok: false, motivo: PROXY_USUARIO_INVALIDO };

  // `senha` AUSENTE não é senha vazia: significa "mantenha a que já está
  // gravada". Sem isso, trocar só o endereço apagaria a credencial em silêncio.
  let senha: string | null;
  if (entrada.senha === undefined) senha = usuario ? senhaAnterior : null;
  else if (entrada.senha === null || entrada.senha === "") senha = null;
  else if (typeof entrada.senha === "string" && entrada.senha.length <= SENHA_MAXIMA && !/[\u0000-\u001f]/.test(entrada.senha)) senha = entrada.senha;
  else return { ok: false, motivo: PROXY_INVALIDO };

  return { ok: true, proxy: { scheme, servidor: `${host}:${porta}`, usuario, senha } };
}

/**
 * Lê um proxy JÁ GRAVADO (metadata da conexão ou settings da empresa).
 *
 * Forma errada ou endereço inválido conta como AUSENTE, e não como erro: um
 * `metadata` editado à mão não pode derrubar a conexão do número inteira. Quem
 * grava é sempre `normalizarProxyDeSaida`, então o caso é de dado legado.
 */
export function lerProxyGravado(valor: unknown): ProxyDeSaida | null {
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) return null;
  const bruto = valor as Record<string, unknown>;
  if (typeof bruto.servidor !== "string") return null;
  const scheme = typeof bruto.scheme === "string" ? bruto.scheme.toLowerCase() : "http";
  const resultado = normalizarProxyDeSaida(
    {
      endereco: `${scheme}://${bruto.servidor}`,
      usuario: typeof bruto.usuario === "string" ? bruto.usuario : null,
      senha: typeof bruto.senha === "string" ? bruto.senha : null,
    },
  );
  return resultado.ok ? resultado.proxy : null;
}

/** O proxy do NÚMERO (chave ausente = não tem). */
export function lerProxyDoCanal(metadata: unknown): ProxyDeSaida | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  return lerProxyGravado((metadata as Record<string, unknown>)[METADATA_PROXY]);
}

/** O proxy PADRÃO da empresa (`organizations.settings.proxy`). */
export function lerProxyDaEmpresa(settings: unknown): ProxyDeSaida | null {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return null;
  return lerProxyGravado((settings as Record<string, unknown>)[SETTINGS_PROXY]);
}

/**
 * A RÉGUA ÚNICA da issue: número, senão empresa, senão nada.
 *
 * Devolve `null` quando nenhum dos dois tem proxy — e é esse `null` que mantém
 * a instalação sem proxy byte a byte como era antes (o corpo de
 * `createSession` continua sem a chave `proxy`).
 */
export function resolverProxyDeSaida(metadataDoCanal: unknown, settingsDaEmpresa: unknown): ProxyDeSaida | null {
  return lerProxyDoCanal(metadataDoCanal) ?? lerProxyDaEmpresa(settingsDaEmpresa);
}

/** Payload de leitura: NUNCA carrega a senha. */
export function proxyParaTela(proxy: ProxyDeSaida | null): ProxyParaTela | null {
  if (!proxy) return null;
  return {
    endereco: `${proxy.scheme}://${proxy.servidor}`,
    scheme: proxy.scheme,
    servidor: proxy.servidor,
    usuario: proxy.usuario,
    tem_senha: Boolean(proxy.senha),
  };
}

/** O objeto que entra em `config.proxy` do WAHA — ou `undefined` para não tocar. */
export function proxyParaConfigDoWaha(proxy: ProxyDeSaida): Record<string, unknown> {
  return {
    scheme: proxy.scheme,
    server: proxy.servidor,
    ...(proxy.usuario ? { username: proxy.usuario, password: proxy.senha ?? "" } : {}),
  };
}

function lerProxyDaConfig(config: Record<string, unknown> | null | undefined): {
  scheme: string;
  server: string;
  username: string;
} | null {
  const bruto = config?.proxy;
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  const proxy = bruto as Record<string, unknown>;
  if (typeof proxy.server !== "string") return null;
  return {
    scheme: typeof proxy.scheme === "string" ? proxy.scheme.toLowerCase() : "http",
    server: proxy.server,
    username: typeof proxy.username === "string" ? proxy.username : "",
  };
}

/**
 * A config da sessão já tem este proxy? Compara o que o WAHA devolve — ele não
 * devolve a senha, então uma troca SÓ de senha não muda este veredito. É por
 * isso que o PATCH da tela aplica na hora quando o operador confirma: essa
 * passagem não depende da comparação.
 */
export function proxyConfereNaConfig(
  config: Record<string, unknown> | null | undefined,
  proxy: ProxyDeSaida | null,
): boolean {
  const atual = lerProxyDaConfig(config);
  if (!proxy) return atual === null;
  if (!atual) return false;
  return atual.scheme === proxy.scheme && atual.server === proxy.servidor && atual.username === (proxy.usuario ?? "");
}

/**
 * Grava (ou remove) `config.proxy` sobre a config que o WAHA devolveu,
 * preservando todo o resto — `ignore`, `noweb`, `webhooks`.
 *
 * `proxy === null` APAGA a chave: sem isso, "voltar a sair pelo IP da VPS" não
 * teria caminho, porque o PUT manda a config inteira e a chave antiga voltaria.
 */
export function aplicarProxyNaConfig(config: Record<string, unknown>, proxy: ProxyDeSaida | null): void {
  if (proxy) config.proxy = proxyParaConfigDoWaha(proxy);
  else delete config.proxy;
}

/**
 * Lê o proxy padrão da empresa. `null` = sem padrão. Organização inexistente é
 * o mesmo que sem padrão: quem chama é o fluxo de conexão, e falha de leitura
 * de settings não pode impedir um número de conectar.
 */
export async function carregarProxyDaEmpresa(
  db: SupabaseClient,
  organizationId: string,
): Promise<ProxyDeSaida | null> {
  const { data, error } = await db.from("organizations").select("settings").eq("id", organizationId).maybeSingle();
  if (error || !data) return null;
  return lerProxyDaEmpresa((data as { settings?: unknown }).settings);
}

/**
 * A resolução usada no caminho de CONEXÃO: lê o padrão da empresa e aplica a
 * régua única (`resolverProxyDeSaida`). É esta que `connect-waha` e a
 * reconexão chamam — nenhum dos dois repete a precedência.
 */
export async function resolverProxyDaConexao(
  db: SupabaseClient,
  organizationId: string,
  metadataDoCanal: unknown,
): Promise<ProxyDeSaida | null> {
  const { data } = await db.from("organizations").select("settings").eq("id", organizationId).maybeSingle();
  return resolverProxyDeSaida(metadataDoCanal, (data as { settings?: unknown } | null)?.settings);
}

/**
 * Remove o proxy do `metadata` antes de um canal sair numa RESPOSTA.
 *
 * A senha é write-only: a lista de Conexões já recorta o `metadata` para o que a
 * tela usa, mas as rotas que devolvem o canal recém-reservado (conectar e
 * onboarding) devolvem o `metadata` inteiro. Sem esta poda, a senha do proxy
 * voltaria no corpo da criação — o vazamento que a F2 da issue proíbe.
 */
export function semProxyNoMetadata(metadata: unknown): Record<string, unknown> | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return (metadata as null) ?? null;
  const { [METADATA_PROXY]: _proxy, ...resto } = metadata as Record<string, unknown>;
  return resto;
}
