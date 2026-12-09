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
 * `metadata` e `settings` são legíveis por QUALQUER membro da organização, então
 * a senha nunca é gravada em claro: `proxyParaGravar()` a cifra (AES-GCM, a
 * mesma chave `AI_CRED_AES_KEY` das chaves de IA) em `senha_cifrada`, e só
 * `lerProxyGravado()` a abre — em memória, para montar o `config.proxy` do
 * transporte. Ela NUNCA volta para a tela, para o log nem para resposta de API:
 * `proxyParaTela()` monta o payload de leitura sem a chave, e só diz `tem_senha`.
 */
import type { LookupAddress } from "node:dns";

import type { SupabaseClient } from "@supabase/supabase-js";

import { resolverDestinosPublicos } from "@/lib/automation/outbound-ip";
import { cifrarSegredo, decifrarSegredo } from "@/lib/extensions/segredo-do-modulo";
import { logger } from "@/lib/logger";

/** Chave do proxy por número dentro de `channel_sessions.metadata`. */
export const METADATA_PROXY = "proxy";
/** Chave do proxy padrão dentro de `organizations.settings`. */
export const SETTINGS_PROXY = "proxy";
/**
 * Marca, no `metadata` do número ou no `settings` da empresa, que um proxy
 * gravado pelo CRM foi REMOVIDO. Sem ela, a conexão não teria como distinguir
 * "nunca houve proxy" (não toque: pode haver um posto à mão no painel do
 * transporte) de "o operador tirou o proxy" (limpe na próxima reconexão).
 *
 * ponytail: a marca não se apaga. Depois da primeira remoção, o CRM passa a
 * mandar no `config.proxy` daquele número (ou de todos os números da empresa
 * sem proxy próprio): um proxy posto à mão DEPOIS disso some na reconexão.
 */
export const PROXY_REMOVIDO = "proxy_removido";

export const PROXY_SCHEMES = ["http", "https", "socks5"] as const;
export type ProxyScheme = (typeof PROXY_SCHEMES)[number];

export interface ProxyDeSaida {
  scheme: ProxyScheme;
  /** `host:porta`, como o WAHA espera em `config.proxy.server`. */
  servidor: string;
  usuario: string | null;
  /** Em claro, só em memória. No banco mora `senha_cifrada` (`proxyParaGravar`). */
  senha: string | null;
}

/** A forma que vai para o jsonb: sem `senha`, por construção. */
export interface ProxyGravado {
  scheme: ProxyScheme;
  servidor: string;
  usuario: string | null;
  senha_cifrada?: string;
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

export const PROXY_SENHA_DE_NOVO =
  "O servidor ou o usuário do proxy mudou. Informe a senha de novo.";

const ENDERECO = /^(?:(http|https|socks5):\/\/)?(\[[0-9a-fA-F:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?):(\d{1,5})$/i;
const USUARIO = /^[^\s:]{1,200}$/;
const SENHA_MAXIMA = 200;

/**
 * O corpo que a tela envia. `senha` ausente = manter a que já está gravada,
 * desde que servidor e usuário sejam os mesmos (ver `normalizarProxyDeSaida`).
 */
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
  anterior: ProxyDeSaida | null = null,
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

  const servidor = `${host}:${porta}`;

  // `senha` AUSENTE não é senha vazia: significa "mantenha a que já está
  // gravada". A senha guardada só é reaproveitada quando o servidor (esquema,
  // host e porta) e o usuário não mudaram; mudou algum deles, a tela precisa
  // mandar a senha de novo, e a recusa diz isso em vez de gravar sem senha.
  let senha: string | null;
  if (entrada.senha === undefined) {
    const mesmoServidor = anterior !== null && anterior.scheme === scheme
      && anterior.servidor.toLowerCase() === servidor.toLowerCase() && anterior.usuario === usuario;
    if (usuario && anterior?.senha && !mesmoServidor) return { ok: false, motivo: PROXY_SENHA_DE_NOVO };
    senha = usuario && mesmoServidor ? (anterior?.senha ?? null) : null;
  } else if (entrada.senha === null || entrada.senha === "") senha = null;
  else if (typeof entrada.senha === "string" && entrada.senha.length <= SENHA_MAXIMA && !/[\u0000-\u001f]/.test(entrada.senha)) senha = entrada.senha;
  else return { ok: false, motivo: PROXY_INVALIDO };

  return { ok: true, proxy: { scheme, servidor, usuario, senha } };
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
      senha: null,
    },
  );
  if (!resultado.ok) return null;
  if (typeof bruto.senha_cifrada !== "string" || !resultado.proxy.usuario) return resultado.proxy;
  try {
    return { ...resultado.proxy, senha: decifrarSegredo(bruto.senha_cifrada) };
  } catch (erro) {
    // Chave trocada ou ausente: o proxy segue valendo sem senha, e quem opera
    // descobre pelo log. A frase do erro é fixa e não ecoa o conteúdo.
    logger.warn("[proxy-de-saida] senha do proxy não pôde ser aberta; segue sem senha", {
      servidor: resultado.proxy.servidor,
      erro: erro instanceof Error ? erro.message : "desconhecido",
    });
    return resultado.proxy;
  }
}

/**
 * O que vai para o jsonb. Cifra a senha; sem `AI_CRED_AES_KEY` utilizável,
 * lança `ChaveDeCifraAusenteError` — e quem grava devolve a frase dela ao
 * operador em vez de guardar a senha em claro.
 */
export function proxyParaGravar(proxy: ProxyDeSaida): ProxyGravado {
  return {
    scheme: proxy.scheme,
    servidor: proxy.servidor,
    usuario: proxy.usuario,
    ...(proxy.usuario && proxy.senha ? { senha_cifrada: cifrarSegredo(proxy.senha) } : {}),
  };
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
  return precedenciaDoProxy(lerProxyDoCanal(metadataDoCanal), lerProxyDaEmpresa(settingsDaEmpresa));
}

/** A precedência em si, para quem já tem os dois lidos (o cartão da tela). */
export function precedenciaDoProxy(doNumero: ProxyDeSaida | null, daEmpresa: ProxyDeSaida | null): ProxyDeSaida | null {
  return doNumero ?? daEmpresa;
}

function temMarca(valor: unknown): boolean {
  return Boolean(valor && typeof valor === "object" && !Array.isArray(valor)
    && (valor as Record<string, unknown>)[PROXY_REMOVIDO] === true);
}

/**
 * O que a CONEXÃO passa ao transporte: o proxy resolvido; sem ele, `null`
 * (tire o proxy da sessão) só quando um proxy do CRM foi removido do número ou
 * da empresa (`PROXY_REMOVIDO`); senão `undefined` (não toque — um proxy posto
 * à mão no painel do transporte fica).
 */
export function proxyParaAConexao(
  metadataDoCanal: unknown,
  settingsDaEmpresa: unknown,
): ProxyDeSaida | null | undefined {
  const resolvido = resolverProxyDeSaida(metadataDoCanal, settingsDaEmpresa);
  if (resolvido) return resolvido;
  return temMarca(metadataDoCanal) || temMarca(settingsDaEmpresa) ? null : undefined;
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
  password: string | null;
} | null {
  const bruto = config?.proxy;
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  const proxy = bruto as Record<string, unknown>;
  if (typeof proxy.server !== "string") return null;
  return {
    scheme: typeof proxy.scheme === "string" ? proxy.scheme.toLowerCase() : "http",
    server: proxy.server,
    username: typeof proxy.username === "string" ? proxy.username : "",
    password: typeof proxy.password === "string" ? proxy.password : null,
  };
}

/**
 * A config da sessão já tem este proxy? Compara o que o transporte devolve. A
 * senha entra na comparação quando ele a devolve (medido no WAHA
 * noweb-2026.10.1: o GET da sessão traz `config.proxy.password`); sem isso, uma
 * troca SÓ de senha gravada sem reconectar nunca chegaria à sessão. Se uma
 * versão não a devolver, a comparação ignora a senha — e o PATCH confirmado
 * na tela segue aplicando com `forcarProxy`.
 */
export function proxyConfereNaConfig(
  config: Record<string, unknown> | null | undefined,
  proxy: ProxyDeSaida | null,
): boolean {
  const atual = lerProxyDaConfig(config);
  if (!proxy) return atual === null;
  if (!atual) return false;
  return atual.scheme === proxy.scheme && atual.server === proxy.servidor && atual.username === (proxy.usuario ?? "")
    && (atual.password === null || !proxy.usuario || atual.password === (proxy.senha ?? ""));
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

export type RecusaDoDestino = "rede_interna" | "nao_resolve" | "ipv6_literal";

/**
 * O servidor do proxy resolve para destino público? Quem abre a conexão com ele
 * é o transporte da VPS, então destino interno é recusado. `null` = pode usar.
 *
 * O servidor precisa ser um nome ou um IPv4: literal IPv6 é recusado antes da
 * classificação, em qualquer forma. Nome e IPv4 nunca têm ":", então o teste é
 * o caractere e não exige normalizar IPv6.
 */
export async function recusaDoDestinoDoProxy(proxy: ProxyDeSaida): Promise<RecusaDoDestino | null> {
  const destino = await destinoConferidoDoProxy(proxy);
  return "recusa" in destino ? destino.recusa : null;
}

/**
 * A mesma conferência, devolvendo os endereços aprovados. Quem abre a conexão
 * no próprio app passa esses endereços ao socket (`lookupFixo`), e a conexão
 * vai ao mesmo endereço que a conferência aprovou.
 */
export async function destinoConferidoDoProxy(
  proxy: ProxyDeSaida,
): Promise<{ recusa: RecusaDoDestino } | { enderecos: LookupAddress[] }> {
  const host = proxy.servidor.slice(0, proxy.servidor.lastIndexOf(":"));
  if (host.includes(":")) return { recusa: "ipv6_literal" };
  try {
    return { enderecos: await resolverDestinosPublicos(host) };
  } catch (erro) {
    return {
      recusa: erro instanceof Error && erro.message === "unsafe_url:private_ip" ? "rede_interna" : "nao_resolve",
    };
  }
}

/** O proxy gravado não passou na conferência de destino na hora de usar. Frase fixa. */
export class ProxyRecusadoError extends Error {
  constructor(readonly recusa: RecusaDoDestino) {
    super("O proxy de saída configurado para este número não pôde ser usado. Confira o endereço em Conexões.");
    this.name = "ProxyRecusadoError";
  }
}

/**
 * A resolução usada no caminho de CONEXÃO: lê o padrão da empresa e aplica a
 * régua única (`proxyParaAConexao`). É esta que `connect-waha` e a reconexão
 * chamam — nenhum dos dois repete a precedência. `undefined` = não mexa.
 *
 * O destino é conferido de novo AQUI, e não só na gravação pela rota: o
 * `metadata` também é gravável por outros caminhos. Recusado, lança
 * `ProxyRecusadoError` e a conexão falha — nunca cai para o IP da VPS, que
 * desfaria a separação que o recurso promete.
 *
 * ponytail: o transporte resolve o nome de novo ao conectar; um DNS que muda
 * entre esta conferência e a conexão dele passa. Fechar isso exige mandar o
 * IP conferido ao transporte, o que quebra proxy https por nome.
 */
export async function resolverProxyDaConexao(
  db: SupabaseClient,
  organizationId: string,
  metadataDoCanal: unknown,
): Promise<ProxyDeSaida | null | undefined> {
  const { data } = await db.from("organizations").select("settings").eq("id", organizationId).maybeSingle();
  const proxy = proxyParaAConexao(metadataDoCanal, (data as { settings?: unknown } | null)?.settings);
  if (!proxy) return proxy;
  const recusa = await recusaDoDestinoDoProxy(proxy);
  if (!recusa) return proxy;
  logger.warn("[proxy-de-saida] proxy gravado recusado na hora de usar", { organizationId, recusa });
  throw new ProxyRecusadoError(recusa);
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
