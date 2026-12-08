/**
 * A PROVA DE QUE O TRÁFEGO SAI PELO PROXY — issue #4916, F3 — e a cidade do IP
 * de saída (F5).
 *
 * ─── O que o #5829 provou, e o que ele deixou de fora ──────────────────────
 *
 * A F1/F4 (PR #5829) mostram que o proxy ESTÁ CONFIGURADO: `config.proxy` vai no
 * corpo da sessão, `proxyConfereNaConfig` diz se a sessão já está com ele e
 * `resolverProxyDeSaida` decide número → empresa → nada. Nada disso mede o que a
 * F3 pede: que o tráfego REALMENTE saia por ele. Endereço errado, usuário sem
 * permissão e provedor fora do ar passam por todas essas conferências e o número
 * continua saindo pelo IP da VPS — que é exatamente o risco que a issue existe
 * para eliminar. Aqui a pergunta é outra: "por onde este proxy sai?".
 *
 * ─── Como se prova ─────────────────────────────────────────────────────────
 *
 * Duas chamadas ao MESMO eco de IP, com o MESMO transporte: uma direta (sem
 * proxy) e uma pelo proxy do número. O que prova a saída é a DIFERENÇA:
 *
 *   direto = 198.51.100.7   pelo proxy = 203.0.113.9   → passou pelo proxy
 *   direto = 198.51.100.7   pelo proxy = 198.51.100.7  → NÃO passou: acusa
 *
 * Comparar o IP observado com o IP do PRÓPRIO servidor de proxy não serve:
 * datacenter, residencial e rotativo entregam IPs que não são o do host do
 * proxy, e essa comparação reprovaria proxy que funciona. O IP do proxy não
 * entra em critério nenhum — quem decide é a linha de base direta.
 *
 * A chamada direta é a linha de base; sem ela não há como afirmar nada. Se ela
 * falhar, o resultado é `identidade_indisponivel`: a verificação NÃO declara
 * "passou" por não ter medido. Falha fechada, como a issue pede.
 *
 * ─── A cidade (F5) e o custo ───────────────────────────────────────────────
 *
 * O mesmo eco devolve cidade/UF/país. Isso é resolvido UMA vez, no clique do
 * operador (rota POST), e guardado em `channel_sessions.metadata.proxy_saida`;
 * a tela lê o que está guardado. Nenhuma geolocalização roda no caminho quente
 * (abrir a tela, receber mensagem, listar conexões) e nenhum serviço pago é
 * chamado. O eco padrão (`api.ipify.org`) devolve SÓ o IP: a faixa gratuita de
 * ecos que também devolvem cidade (ex.: ip-api) é restrita a uso não comercial,
 * e toda instalação é de uma empresa. A cidade aparece quando a instalação
 * aponta `PROXY_ECHO_URL` para um eco que a devolva (doc 491).
 *
 * Cidade desconhecida NÃO vira palpite: o campo fica `null` e a tela diz "não
 * identificada". Deduzir "São Paulo" do fuso seria mentir sobre o único dado
 * que a F5 promete.
 */
import type { LookupAddress } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

import type { SupabaseClient } from "@supabase/supabase-js";

import { lookupFixo } from "@/lib/automation/outbound-ip";
import { destinoConferidoDoProxy, resolverProxyDeSaida, type ProxyDeSaida } from "@/lib/channels/proxy-de-saida";
import { logger } from "@/lib/logger";

/** Chave do resultado guardado dentro de `channel_sessions.metadata`. */
export const METADATA_SAIDA = "proxy_saida";

/**
 * Eco de IP padrão. `http://` de propósito: o teste mede ROTA e IP de saída,
 * não transporta segredo nenhum, e o caminho http é o único que o cliente de
 * proxy abaixo cobre sem inventar um túnel TLS que ninguém exercita.
 *
 * O ipify não pede chave, não restringe uso comercial e devolve `{ "ip": ... }`
 * — só o IP, então a cidade fica `null` ("não identificada"). Quem quer a
 * cidade aponta `PROXY_ECHO_URL` para um eco que a devolva.
 */
export const ECHO_PADRAO = "http://api.ipify.org/?format=json";

/** Teto de relógio de cada chamada do teste. Um proxy pendurado não segura a tela. */
export const TETO_DE_SAIDA_MS = 10_000;

const CORPO_MAXIMO = 64 * 1024;
const TEXTO_MAXIMO = 200;

/** O que um eco de IP devolve. Cidade/UF/país podem faltar — e aí ficam `null`. */
export interface SaidaObservada {
  ip: string;
  cidade: string | null;
  uf: string | null;
  pais: string | null;
}

/** O proxy a que uma medição pertence. Sem senha: só o que identifica o proxy. */
export type ProxyMedido = Pick<ProxyDeSaida, "scheme" | "servidor" | "usuario">;

/**
 * O que fica gravado no `metadata` do canal: a observação, o instante dela e o
 * proxy medido — trocar o proxy invalida a medição (ver `lerSaidaDoCanal`).
 */
export interface SaidaGravada extends SaidaObservada {
  /** ISO-8601 de quando a verificação rodou. */
  em: string;
  scheme: string | null;
  servidor: string | null;
  usuario: string | null;
}

export interface RespostaDoEco {
  status: number;
  corpo: string;
}

/**
 * A porta do transporte: quem faz a chamada é injetável para o teste não sair à rede.
 * `enderecosDoProxy` são os endereços que a conferência de destino aprovou; a
 * conexão com o proxy usa esses, e não uma nova resolução do nome.
 */
export type TransporteDeSaida = (
  url: string,
  proxy: ProxyDeSaida | null,
  enderecosDoProxy?: LookupAddress[] | null,
) => Promise<RespostaDoEco>;

export type MotivoDaSaida =
  | "sem_proxy"
  | "esquema_nao_testavel"
  | "identidade_indisponivel"
  | "proxy_indisponivel"
  | "proxy_recusou"
  | "resposta_invalida"
  | "nao_passou_pelo_proxy"
  | "destino_recusado";

export type ResultadoDaSaida =
  | { ok: true; ip: string; ipDireto: string; cidade: string | null; uf: string | null; pais: string | null }
  | { ok: false; motivo: MotivoDaSaida; ipDireto: string | null; ipObservado: string | null };

/** Erro de transporte que já sabe a que motivo pertence — não se adivinha depois. */
export class ErroDeTransporte extends Error {
  constructor(readonly motivo: MotivoDaSaida) {
    super(`transporte_de_saida:${motivo}`);
    this.name = "ErroDeTransporte";
  }
}

function texto(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const limpo = valor.trim();
  return limpo && limpo.length <= TEXTO_MAXIMO ? limpo : null;
}

function ipValido(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const limpo = valor.trim();
  return isIP(limpo) ? limpo : null;
}

/**
 * Lê o corpo de um eco de IP. Aceita as formas reais dos serviços gratuitos
 * (`{ ip | query | ip_address, city, regionName | region, country }`), um IP
 * cru em texto, e recusa o resto — inclusive o `{ status: "fail" }` do ip-api,
 * que vem com HTTP 200 e NÃO é uma medição.
 */
export function extrairSaidaDoCorpo(corpo: string): SaidaObservada | null {
  const bruto = typeof corpo === "string" ? corpo.trim().slice(0, 4096) : "";
  if (!bruto) return null;
  if (bruto.startsWith("{")) {
    let json: unknown;
    try {
      json = JSON.parse(bruto);
    } catch {
      return null;
    }
    if (!json || typeof json !== "object" || Array.isArray(json)) return null;
    const obj = json as Record<string, unknown>;
    if (obj.status === "fail" || obj.success === false) return null;
    const ip = ipValido(obj.ip) ?? ipValido(obj.query) ?? ipValido(obj.ip_address);
    if (!ip) return null;
    return {
      ip,
      cidade: texto(obj.city) ?? texto(obj.cidade),
      uf: texto(obj.regionName) ?? texto(obj.region) ?? texto(obj.state) ?? texto(obj.uf),
      pais: texto(obj.country) ?? texto(obj.country_name) ?? texto(obj.pais),
    };
  }
  const ip = ipValido(bruto);
  return ip ? { ip, cidade: null, uf: null, pais: null } : null;
}

/** O eco desta instalação: `PROXY_ECHO_URL` quando declarado, senão o padrão. */
export function urlDoEco(): string {
  const daInstalacao = process.env.PROXY_ECHO_URL?.trim();
  return daInstalacao || ECHO_PADRAO;
}

async function medir(
  transporte: TransporteDeSaida,
  url: string,
  proxy: ProxyDeSaida | null,
  enderecosDoProxy: LookupAddress[] | null,
): Promise<{ ok: true; saida: SaidaObservada } | { ok: false; motivo: MotivoDaSaida }> {
  let resposta: RespostaDoEco;
  try {
    resposta = await transporte(url, proxy, enderecosDoProxy);
  } catch (erro) {
    if (erro instanceof ErroDeTransporte) return { ok: false, motivo: erro.motivo };
    return { ok: false, motivo: proxy ? "proxy_indisponivel" : "identidade_indisponivel" };
  }
  if (resposta.status === 407) return { ok: false, motivo: "proxy_recusou" };
  if (resposta.status < 200 || resposta.status >= 300) {
    return { ok: false, motivo: proxy ? "proxy_indisponivel" : "identidade_indisponivel" };
  }
  const saida = extrairSaidaDoCorpo(resposta.corpo);
  if (!saida) return { ok: false, motivo: proxy ? "resposta_invalida" : "identidade_indisponivel" };
  return { ok: true, saida };
}

/**
 * A VERIFICAÇÃO da F3. `null` de proxy não é erro de quem chamou: é a resposta
 * honesta de que não há o que provar (a conexão sai pelo IP da instalação, como
 * sempre saiu).
 */
export async function verificarSaidaPeloProxy(
  proxy: ProxyDeSaida | null,
  transporte: TransporteDeSaida = transporteHttp,
  url: string = urlDoEco(),
  enderecosDoProxy: LookupAddress[] | null = null,
): Promise<ResultadoDaSaida> {
  if (!proxy) return { ok: false, motivo: "sem_proxy", ipDireto: null, ipObservado: null };
  if (proxy.scheme === "socks5") {
    // O WAHA fala socks5, mas o teste fala http(s): não se inventa um cliente
    // SOCKS aqui só para dizer "passou" sem ter medido.
    return { ok: false, motivo: "esquema_nao_testavel", ipDireto: null, ipObservado: null };
  }

  const direta = await medir(transporte, url, null, null);
  if (!direta.ok) {
    return { ok: false, motivo: "identidade_indisponivel", ipDireto: null, ipObservado: null };
  }

  const peloProxy = await medir(transporte, url, proxy, enderecosDoProxy);
  if (!peloProxy.ok) {
    return { ok: false, motivo: peloProxy.motivo, ipDireto: direta.saida.ip, ipObservado: null };
  }

  if (peloProxy.saida.ip === direta.saida.ip) {
    return {
      ok: false,
      motivo: "nao_passou_pelo_proxy",
      ipDireto: direta.saida.ip,
      ipObservado: peloProxy.saida.ip,
    };
  }

  return {
    ok: true,
    ip: peloProxy.saida.ip,
    ipDireto: direta.saida.ip,
    cidade: peloProxy.saida.cidade,
    uf: peloProxy.saida.uf,
    pais: peloProxy.saida.pais,
  };
}

function hostEPorta(servidor: string): { host: string; porta: number } | null {
  const corte = servidor.lastIndexOf(":");
  if (corte <= 0) return null;
  const host = servidor.slice(0, corte).replace(/^\[|\]$/g, "");
  const porta = Number(servidor.slice(corte + 1));
  if (!host || !Number.isInteger(porta) || porta < 1 || porta > 65535) return null;
  return { host, porta };
}

function cabecalhoDoProxy(proxy: ProxyDeSaida): Record<string, string> {
  if (!proxy.usuario) return {};
  const credencial = Buffer.from(`${proxy.usuario}:${proxy.senha ?? ""}`).toString("base64");
  return { "Proxy-Authorization": `Basic ${credencial}` };
}

/**
 * O transporte de verdade: `GET` no eco, por um proxy http(s) quando há um.
 *
 * Com proxy, o pedido vai no formato absoluto (`GET http://... HTTP/1.1`) para
 * o host do proxy — é o que a RFC 7230 chama de absolute-form e é a única forma
 * de um proxy http encaminhar sem túnel. Sem proxy, é um GET normal.
 *
 * O caso real descrito (o que os testes NÃO fazem, por não sair à rede): um
 * proxy http público em `203.0.113.9:3128` recebe o pedido absoluto, resolve
 * o host do eco e devolve `{"ip":"203.0.113.9"}`; um proxy que não
 * encaminha responde 407/403 aqui e vira `proxy_recusou`/`proxy_indisponivel`.
 */
export const transporteHttp: TransporteDeSaida = (url, proxy, enderecosDoProxy) =>
  new Promise((resolve, reject) => {
    let alvo: URL;
    try {
      alvo = new URL(url);
    } catch {
      reject(new ErroDeTransporte("identidade_indisponivel"));
      return;
    }
    if (alvo.protocol !== "http:") {
      // Ver o comentário do ECHO_PADRAO: o teste cobre http, e só.
      reject(new ErroDeTransporte("esquema_nao_testavel"));
      return;
    }

    const alvoDoProxy = proxy ? hostEPorta(proxy.servidor) : null;
    if (proxy && !alvoDoProxy) {
      reject(new ErroDeTransporte("proxy_indisponivel"));
      return;
    }
    // Sem endereços conferidos não se conecta ao proxy: o socket só pode ir
    // ao que a conferência de destino aprovou (`destinoConferidoDoProxy`).
    if (proxy && !enderecosDoProxy?.length) {
      reject(new ErroDeTransporte("destino_recusado"));
      return;
    }

    const opcoes = proxy && alvoDoProxy
      ? {
          host: alvoDoProxy.host,
          port: alvoDoProxy.porta,
          method: "GET",
          path: alvo.href,
          headers: { Host: alvo.host, ...cabecalhoDoProxy(proxy) },
          lookup: lookupFixo(alvoDoProxy.host, enderecosDoProxy ?? []),
          // O TLS confere o certificado do PROXY: sem isto, o nome viria do Host do eco.
          ...(proxy.scheme === "https" && isIP(alvoDoProxy.host) === 0 ? { servername: alvoDoProxy.host } : {}),
        }
      : {
          host: alvo.hostname,
          port: alvo.port ? Number(alvo.port) : 80,
          method: "GET",
          path: `${alvo.pathname}${alvo.search}`,
          headers: { Host: alvo.host },
        };

    const disparar = proxy?.scheme === "https" ? httpsRequest : httpRequest;
    const req = disparar({ ...opcoes, timeout: TETO_DE_SAIDA_MS }, (res) => {
      const partes: Buffer[] = [];
      let tamanho = 0;
      res.on("data", (pedaco: Buffer) => {
        if (tamanho >= CORPO_MAXIMO) return;
        tamanho += pedaco.length;
        partes.push(pedaco);
      });
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, corpo: Buffer.concat(partes).toString("utf8") });
      });
      res.on("error", () => reject(new ErroDeTransporte(proxy ? "proxy_indisponivel" : "identidade_indisponivel")));
    });
    req.on("timeout", () => {
      req.destroy(new ErroDeTransporte(proxy ? "proxy_indisponivel" : "identidade_indisponivel"));
    });
    req.on("error", (erro) => {
      reject(erro instanceof ErroDeTransporte ? erro : new ErroDeTransporte(proxy ? "proxy_indisponivel" : "identidade_indisponivel"));
    });
    req.end();
  });

/** O que está gravado no canal, na forma que a tela lê. Lixo = ausente. */
export function lerSaidaGravada(metadata: unknown): SaidaGravada | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const bruto = (metadata as Record<string, unknown>)[METADATA_SAIDA];
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  const obj = bruto as Record<string, unknown>;
  const ip = ipValido(obj.ip);
  if (!ip) return null;
  return {
    ip,
    cidade: texto(obj.cidade),
    uf: texto(obj.uf),
    pais: texto(obj.pais),
    em: texto(obj.em) ?? "",
    scheme: texto(obj.scheme),
    servidor: texto(obj.servidor),
    usuario: texto(obj.usuario),
  };
}

/** A medição gravada pertence a este proxy? Sem proxy, ou medição antiga sem o vínculo, não. */
export function saidaEhDoProxy(saida: SaidaGravada, proxy: ProxyMedido | null): boolean {
  return Boolean(
    proxy &&
      saida.servidor === proxy.servidor &&
      saida.scheme === proxy.scheme &&
      saida.usuario === (proxy.usuario ?? null),
  );
}

export type ResultadoDoTeste =
  | (SaidaGravada & { ok: true; ipDireto: string })
  | { ok: false; motivo: MotivoDaSaida; ipDireto: string | null; ipObservado: string | null };

/**
 * O caminho da rota: lê o proxy EFETIVO do canal (número → empresa, pela régua
 * única do #5829), prova a saída e, quando passou, guarda o resultado no
 * `metadata` do próprio canal — por organização, nunca global.
 *
 * `null` = canal não encontrado nesta organização.
 */
export async function testarSaidaDoCanal(
  db: SupabaseClient,
  organizationId: string,
  canalId: string,
  transporte: TransporteDeSaida = transporteHttp,
  url: string = urlDoEco(),
): Promise<ResultadoDoTeste | null> {
  const [{ data: canal, error }, { data: org }] = await Promise.all([
    db.from("channel_sessions")
      .select("metadata")
      .eq("organization_id", organizationId)
      .eq("id", canalId)
      .is("archived_at", null)
      .maybeSingle(),
    db.from("organizations").select("settings").eq("id", organizationId).maybeSingle(),
  ]);
  if (error || !canal) return null;

  const proxy = resolverProxyDeSaida(
    (canal as { metadata?: unknown }).metadata,
    (org as { settings?: unknown } | null)?.settings,
  );
  if (!proxy) return { ok: false, motivo: "sem_proxy", ipDireto: null, ipObservado: null };
  // O teste abre conexão do app com o host do proxy: confere o destino como a
  // conexão confere (`resolverProxyDaConexao`), porque o metadata também é
  // gravável por outros caminhos. A resolução é uma só, e o teste de saída
  // conecta no mesmo endereço que a checagem aprovou.
  const destino = await destinoConferidoDoProxy(proxy);
  if ("recusa" in destino) {
    return { ok: false, motivo: "destino_recusado", ipDireto: null, ipObservado: null };
  }
  const resultado = await verificarSaidaPeloProxy(proxy, transporte, url, destino.enderecos);
  if (!resultado.ok) return resultado;

  const saida: SaidaGravada = {
    ip: resultado.ip,
    cidade: resultado.cidade,
    uf: resultado.uf,
    pais: resultado.pais,
    em: new Date().toISOString(),
    scheme: proxy.scheme,
    servidor: proxy.servidor,
    usuario: proxy.usuario ?? null,
  };
  // Relê o metadata AGORA: entre a leitura acima e este ponto correram até ~20 s
  // de rede, e um PATCH de proxy salvo nesse meio não pode ser desfeito por uma
  // cópia velha. Só a chave da medição é mesclada.
  // ponytail: ainda resta a janela entre esta releitura e o update (ms); fechar
  // de vez pede um jsonb_set atômico no banco.
  const { data: fresco, error: erroAoReler } = await db
    .from("channel_sessions")
    .select("metadata")
    .eq("organization_id", organizationId)
    .eq("id", canalId)
    .is("archived_at", null)
    .maybeSingle();
  // Canal arquivado no meio do teste (ou releitura falhou): não grava — gravar
  // sobre um metadata vazio apagaria o resto dele.
  let erroAoGravar = erroAoReler?.message ?? (fresco ? null : "canal_sumiu_durante_o_teste");
  if (!erroAoGravar) {
    const metadataFresco = ((fresco as { metadata?: Record<string, unknown> | null }).metadata ?? {}) as Record<string, unknown>;
    const { error } = await db
      .from("channel_sessions")
      .update({ metadata: { ...metadataFresco, [METADATA_SAIDA]: saida } })
      .eq("organization_id", organizationId)
      .eq("id", canalId)
      .select("id")
      .maybeSingle();
    erroAoGravar = error?.message ?? null;
  }
  if (erroAoGravar) {
    // O resultado já é verdadeiro para quem clicou; não guardá-lo só faz a tela
    // pedir o teste de novo. O log diz o que aconteceu, sem ecoar o endereço.
    logger.warn("[saida-pelo-proxy] resultado medido não pôde ser guardado no canal", {
      organizationId,
      canalId,
      erro: erroAoGravar,
    });
  }

  return { ok: true, ...saida, ipDireto: resultado.ipDireto };
}

/**
 * A última verificação gravada neste canal, para o GET do cartão — só se ela
 * foi feita com o proxy que vale AGORA. Depois de trocar o proxy (do número ou
 * da empresa), a medição antiga não descreve mais a saída e some.
 */
export async function lerSaidaDoCanal(
  db: SupabaseClient,
  organizationId: string,
  canalId: string,
  proxyEfetivo: ProxyMedido | null,
): Promise<SaidaGravada | null> {
  const { data, error } = await db
    .from("channel_sessions")
    .select("metadata")
    .eq("organization_id", organizationId)
    .eq("id", canalId)
    .is("archived_at", null)
    .maybeSingle();
  if (error || !data) return null;
  const saida = lerSaidaGravada((data as { metadata?: unknown }).metadata);
  return saida && saidaEhDoProxy(saida, proxyEfetivo) ? saida : null;
}
