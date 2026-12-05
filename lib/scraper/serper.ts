/**
 * Busca de empresas pela Serper (google.serper.dev/maps), no lugar do programa local que
 * raspava o Google Maps (pedido de 27/11/2026: o programa travava e pedia captcha).
 *
 * Devolve o MESMO formato que o programa entregava (`EmpresaEncontrada`), então o resto da
 * ponte (raio, redes do site, checagem de WhatsApp, gravação) não muda.
 *
 * Custo medido em 27/11/2026: 3 créditos por página, 20 empresas por página, todas com
 * telefone. A chave mora só no ambiente do servidor (`SERPER_API_KEY`), nunca no código.
 */
import { lerEmpresas, termoDaBusca, zoomDoRaio, type EmpresaEncontrada } from "./regras";

const ENDERECO = "https://google.serper.dev/maps";
const POR_PAGINA = 20;

/** O que a Serper devolve em cada lugar (só o que usamos). */
interface LugarDaSerper {
  title?: string;
  address?: string;
  phoneNumber?: string;
  website?: string;
  type?: string;
  types?: string[];
  rating?: number;
  ratingCount?: number;
  latitude?: number;
  longitude?: number;
  cid?: string;
  placeId?: string;
}

/**
 * Quantas páginas pedir: metade dos achados costuma cair no filtro de WhatsApp (fixo de
 * loja não tem), então busca o dobro do pedido, com teto para não queimar crédito.
 */
export function paginasParaPedir(quantidade: number): number {
  return Math.min(25, Math.max(1, Math.ceil((quantidade * 2) / POR_PAGINA)));
}

/** "R. X, 259 - Praia do Canto, Vitória - ES, 29055-570, Brasil" → bairro e cidade. */
export function bairroECidade(endereco: string): { borough: string; city: string } {
  const partes = endereco.split(",").map((p) => p.trim());
  const iCidade = partes.findIndex((p) => / - [A-Z]{2}$/.test(p));
  if (iCidade < 0) return { borough: "", city: "" };
  const city = partes[iCidade]!.replace(/ - [A-Z]{2}$/, "").trim();
  const anterior = partes[iCidade - 1] ?? "";
  const borough = anterior.includes(" - ") ? anterior.split(" - ").pop()!.trim() : "";
  return { borough, city };
}

/** Um lugar da Serper no formato da ponte. */
export function lugarParaEmpresa(l: LugarDaSerper): EmpresaEncontrada | null {
  const [empresa] = lerEmpresas([
    {
      title: l.title ?? "",
      address: l.address ?? "",
      link: l.cid ? `https://maps.google.com/?cid=${l.cid}` : l.placeId ? `https://maps.google.com/maps/place/?q=place_id:${l.placeId}` : "",
      category: l.type ?? l.types?.[0] ?? "",
      phone: l.phoneNumber ?? "",
      website: l.website ?? "",
      review_rating: l.rating ?? 0,
      review_count: l.ratingCount ?? 0,
      emails: "",
      ...bairroECidade(l.address ?? ""),
      redes: [],
      latitude: l.latitude ?? 0,
      longitude: l.longitude ?? 0,
    },
  ]);
  return empresa ?? null;
}

export class ErroDaSerper extends Error {}

/** Busca as empresas do nicho no local (ou ao redor de um ponto), página por página. */
export async function buscarNaSerper(entrada: {
  chave: string;
  nicho: string;
  local: string;
  quantidade: number;
  idioma?: string;
  centro?: { lat: number; lon: number } | null;
  raioKm?: number;
  buscar?: typeof fetch;
}): Promise<EmpresaEncontrada[]> {
  const buscar = entrada.buscar ?? fetch;
  const vistos = new Set<string>();
  const empresas: EmpresaEncontrada[] = [];
  const paginas = paginasParaPedir(entrada.quantidade);
  // Da página 2 em diante a Serper exige `ll`; sem centro, vale o que a página 1 devolver.
  let ll = entrada.centro ? `@${entrada.centro.lat},${entrada.centro.lon},${zoomDoRaio(entrada.raioKm ?? 5)}z` : undefined;

  for (let page = 1; page <= paginas; page++) {
    const resposta = await buscar(ENDERECO, {
      method: "POST",
      headers: { "X-API-KEY": entrada.chave, "Content-Type": "application/json" },
      body: JSON.stringify({
        q: termoDaBusca(entrada.nicho, entrada.local),
        gl: "br",
        hl: entrada.idioma === "en" ? "en" : entrada.idioma === "es" ? "es" : "pt-br",
        page,
        ...(ll ? { ll } : {}),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (resposta.status === 401 || resposta.status === 403) throw new ErroDaSerper("A chave da Serper foi recusada. Confira a SERPER_API_KEY.");
    if (resposta.status === 402 || resposta.status === 429) {
      // Sem crédito no meio: fica com o que já veio, se veio algo.
      if (empresas.length > 0) break;
      throw new ErroDaSerper("A Serper recusou por falta de créditos ou excesso de pedidos.");
    }
    if (!resposta.ok) {
      // Página seguinte que falha não perde o que já veio.
      if (empresas.length > 0) break;
      throw new ErroDaSerper(`A Serper respondeu ${resposta.status}.`);
    }
    const corpo = (await resposta.json()) as { places?: LugarDaSerper[]; ll?: string };
    if (!ll && typeof corpo.ll === "string") ll = corpo.ll;
    const lugares = corpo.places ?? [];
    let novos = 0;
    for (const l of lugares) {
      const chaveDoLugar = l.cid ?? l.placeId ?? `${l.title}|${l.address}`;
      if (vistos.has(chaveDoLugar)) continue;
      vistos.add(chaveDoLugar);
      const e = lugarParaEmpresa(l);
      if (e) {
        empresas.push(e);
        novos++;
      }
    }
    // Página curta ou repetida: o Google não tem mais o que mostrar.
    if (lugares.length < POR_PAGINA || novos === 0) break;
  }
  return empresas;
}
