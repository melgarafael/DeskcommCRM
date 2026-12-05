/**
 * Scraper: os links de cada empresa encontrada, para quem vai orçar olhar o lead antes.
 *
 * O Google Maps entrega o endereço da ficha e um único site, que às vezes já é a rede social. As
 * outras redes a ponte acha na página inicial do site (`buscarRedesDoSite`), e tudo vai para
 * `contacts.custom_fields`, onde a aba Leads já mostra os links (`lib/leads/links-de-contato.ts`).
 */
import { chaveDoLink, lerLinks, normalizarLink, type TipoDeLink } from "@/lib/leads/links-de-contato";

import type { EmpresaEncontrada } from "./regras";

type Rede = Extract<TipoDeLink, "instagram" | "facebook" | "linkedin" | "tiktok" | "youtube">;

const HOSTS_DAS_REDES: readonly (readonly [Rede, RegExp])[] = [
  ["instagram", /(^|\.)instagram\.com$/i],
  ["facebook", /(^|\.)(facebook|fb)\.com$/i],
  ["linkedin", /(^|\.)linkedin\.com$/i],
  ["tiktok", /(^|\.)tiktok\.com$/i],
  ["youtube", /(^|\.)(youtube\.com|youtu\.be)$/i],
];

/** Botão de compartilhar, post solto e pixel de anúncio apontam para a rede, mas não são o perfil. */
const NAO_E_PERFIL = /^\/(p|reel|reels|tv|stories|explore|share|sharer|sharer\.php|dialog|plugins|tr|embed|watch|intent|login|hashtag|legal|privacy|policy)(\/|$)/i;

function urlValida(bruta: string): URL | null {
  const normal = normalizarLink(bruta.replace(/&amp;/g, "&"));
  if (!normal) return null;
  try {
    return new URL(normal);
  } catch {
    return null;
  }
}

/** A rede do endereço, ou `null` quando ele é um site comum. */
export function redeDoLink(bruto: string): Rede | null {
  const url = urlValida(bruto);
  if (!url) return null;
  return HOSTS_DAS_REDES.find(([, host]) => host.test(url.hostname))?.[0] ?? null;
}

/** Os perfis citados numa página, no máximo um por rede. */
export function redesNoHtml(html: string): string[] {
  const achadas = new Map<Rede, string>();
  for (const [bruto] of html.matchAll(/https?:\/\/[^\s"'<>\\)]+/gi)) {
    const url = urlValida(bruto);
    const rede = url && redeDoLink(url.href);
    if (!url || !rede || achadas.has(rede)) continue;
    if (url.pathname === "/" || NAO_E_PERFIL.test(url.pathname)) continue;
    achadas.set(rede, url.href);
  }
  return [...achadas.values()];
}

/** O que vai para a ficha do contato: Maps, site e redes, sem chave vazia. */
export function linksDaEmpresa(empresa: Pick<EmpresaEncontrada, "link" | "website" | "redes">): Record<string, string> {
  const links: Record<string, string> = {};
  const maps = normalizarLink(empresa.link);
  if (maps) links[chaveDoLink("google_meu_negocio")] = maps;
  for (const bruto of [empresa.website, ...empresa.redes]) {
    const normal = normalizarLink(bruto);
    if (!normal) continue;
    const chave = chaveDoLink(redeDoLink(normal) ?? "site");
    links[chave] ??= normal;
  }
  return links;
}

/** Soma os links à ficha sem trocar o que a equipe já tinha preenchido. */
export function somarLinksNaFicha(
  customFields: Record<string, unknown> | null | undefined,
  links: Record<string, string>,
): Record<string, unknown> {
  const jaPreenchidos = new Set(Object.keys(lerLinks(customFields)).map((tipo) => chaveDoLink(tipo as TipoDeLink)));
  const novos = Object.entries(links).filter(([chave]) => !jaPreenchidos.has(chave));
  return { ...(customFields ?? {}), ...Object.fromEntries(novos) };
}

/** Endereço da rede interna não é site de empresa: a ponte roda na máquina da empresa. */
function podeVisitar(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return !(host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || /^[\d.]+$/.test(host) || host.startsWith("["));
}

const TETO_DA_PAGINA = 1_500_000;

const EMAIL_NO_HTML = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Arquivo com arroba no nome (logo@2x.png) e serviço de terceiro não são contato da empresa. */
const NAO_E_CONTATO = /\.(png|jpe?g|gif|svg|webp|css|js|ico)$/i;
const DOMINIO_DE_TERCEIRO = /(^|\.)(sentry\.io|sentry-next\.wixpress\.com|wixpress\.com|wix\.com|example\.(com|org)|exemplo\.com(\.br)?|seudominio\.com(\.br)?|seuemail\.com|email\.com|domain\.com|yourdomain\.com|schema\.org|w3\.org|godaddy\.com|cloudflare\.com)$/i;
const CAIXA_DE_ROBO = /^(no-?reply|nao-?responda|donotreply|mailer-daemon|postmaster|webmaster|test|teste|user|usuario|nome|name|seu-?email)$/i;

const MAXIMO_DE_PAGINAS_DE_CONTATO = 6;
const CARA_DE_CONTATO = /contat|contact|fale|atendimento|sobre|about|quem-somos|empresa/i;

/** Os links do próprio site que têm cara de página de contato, na ordem em que aparecem. */
export function linksDeContato(html: string, base: URL): string[] {
  const achados: string[] = [];
  for (const [, href] of html.matchAll(/href=["']([^"'#]+)["']/gi)) {
    if (!href || !CARA_DE_CONTATO.test(href) || /\.(png|jpe?g|svg|css|js|pdf)(\?|$)/i.test(href)) continue;
    try {
      const url = new URL(href, base);
      if (url.host === base.host && !achados.includes(url.pathname)) achados.push(url.pathname);
    } catch {
      // href torto é só um link a menos.
    }
  }
  return achados;
}

/** Os e-mails de contato citados numa página: primeiro os de `mailto:`, no máximo três. */
export function emailsNoHtml(html: string): string[] {
  const limpo = html.replace(/&#0*64;|&commat;|%40/gi, "@");
  const dosLinks = [...limpo.matchAll(/mailto:([^"'?\s>]+)/gi)].map((m) => m[1]!);
  const achados = new Set<string>();
  for (const bruto of [...dosLinks, ...(limpo.match(EMAIL_NO_HTML) ?? [])]) {
    const email = bruto.trim().toLowerCase().replace(/\.$/, "");
    const [caixa, dominio] = email.split("@");
    if (!caixa || !dominio || NAO_E_CONTATO.test(email) || DOMINIO_DE_TERCEIRO.test(dominio) || CAIXA_DE_ROBO.test(caixa)) continue;
    // Sem `%` na caixa: link codificado com @ (tiktok.com%2f@perfil) não é e-mail.
    if (!/^[a-z0-9._+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(email)) continue;
    // O exemplo que o formulário do site mostra dentro do campo.
    if (/^(meu|seu|sua|seunome|exemplo|example|nome|fulano|usuario|teste)$/.test(caixa)) continue;
    achados.add(email);
    if (achados.size === 3) break;
  }
  return [...achados];
}

/**
 * Visita a página inicial e devolve as redes citadas nela. Site fora do ar, lento ou que recusa
 * é só uma empresa sem rede encontrada: a busca nunca falha por isso.
 */
export async function buscarRedesDoSite(website: string, prazoMs = 8_000): Promise<string[]> {
  return (await lerSite(website, prazoMs)).redes;
}

async function htmlDaPagina(url: URL, prazoMs: number): Promise<string | null> {
  try {
    const resposta = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(prazoMs),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; CRM)", Accept: "text/html" },
    });
    if (!resposta.ok || !podeVisitar(new URL(resposta.url || url.href))) return null;
    if (!(resposta.headers.get("content-type") ?? "").includes("html")) return null;
    return (await resposta.text()).slice(0, TETO_DA_PAGINA);
  } catch {
    return null;
  }
}

/** Redes e e-mails do site. Sem e-mail na página inicial, tenta a página de contato. */
export async function lerSite(website: string, prazoMs = 8_000): Promise<{ redes: string[]; emails: string[] }> {
  const url = urlValida(website);
  if (!url || redeDoLink(url.href) || !podeVisitar(url)) return { redes: [], emails: [] };
  const inicial = await htmlDaPagina(url, prazoMs);
  if (inicial === null) return { redes: [], emails: [] };
  const redes = redesNoHtml(inicial);
  let emails = emailsNoHtml(inicial);
  // Sem e-mail na inicial: as páginas que o próprio site aponta primeiro, depois as de costume.
  const paginas = [...new Set([...linksDeContato(inicial, url), "/contato", "/contatos", "/contact", "/fale-conosco", "/sobre", "/quem-somos"])];
  for (const caminho of paginas.slice(0, MAXIMO_DE_PAGINAS_DE_CONTATO)) {
    if (emails.length) break;
    const pagina = await htmlDaPagina(new URL(caminho, url.origin), prazoMs);
    if (pagina) emails = emailsNoHtml(pagina);
  }
  return { redes, emails };
}

/** Preenche `redes` das empresas, poucas por vez para não pesar na conexão da máquina. */
export async function comRedes<T extends EmpresaEncontrada>(empresas: T[], porVez = 6): Promise<T[]> {
  const saida = [...empresas];
  let proxima = 0;
  const trabalhar = async () => {
    while (proxima < saida.length) {
      const i = proxima++;
      const empresa = saida[i]!;
      if (!empresa.website.trim()) continue;
      const site = await lerSite(empresa.website);
      saida[i] = { ...empresa, redes: site.redes, emails: empresa.emails.trim() || site.emails.join(", ") };
    }
  };
  await Promise.all(Array.from({ length: porVez }, trabalhar));
  return saida;
}
