/**
 * O PROVEDOR `serper`: lugares do Google Maps pela API da Serper
 * (`google.serper.dev/maps`), no mesmo desenho do `scavio`.
 *
 * ─── O QUE ELE RESOLVE ─────────────────────────────────────────────────────
 *
 * Mais uma fonte por API para a Prospecção. A organização escolhe `serper` em
 * `settings.prospecting.provider` e salva a chave dela pelo MESMO `configure`
 * de sempre (`prospecting_settings.credential_encrypted`). Nada aqui toca em
 * `PROVEDOR_PADRAO`, no caminho da Apify ou no schema.
 *
 * ─── SÍNCRONO, COMO O `scavio` ─────────────────────────────────────────────
 *
 * A Serper responde na hora, 20 lugares por página. A execução codifica a
 * busca no próprio id (`serper:<base64url>`): `startSearch` não chama a rede,
 * `readSearch` devolve `SUCCEEDED` e é `readResults` que busca as páginas.
 * O crédito só é gasto quando o resultado vai ser gravado.
 *
 * Da página 2 em diante a Serper exige o centro do mapa (`ll`). A busca só por
 * texto não tem centro, então vale o `ll` que a página 1 devolve. Com área
 * (`area-da-busca.ts`), o `ll` sai dela desde a página 1: o centro clicado e o
 * zoom que enquadra o raio.
 *
 * ─── TRADUÇÃO DE CAMPOS, NA BORDA ──────────────────────────────────────────
 *
 * `itemDaSerper()` devolve os nomes que `normalizeProspect()` (`schema.ts`) já
 * lê. A Serper não informa lugar fechado; o normalizador trata a ausência.
 *
 * ─── A RÉGUA DA CREDENCIAL ─────────────────────────────────────────────────
 *
 * A Serper não documenta rota que confirme a chave sem gastar crédito. A régua
 * é a busca web mínima (`/search`, `num: 1`), que custa 1 crédito, e só roda
 * quando a chave é salva. Antes da rede, a chave de OUTRO provedor (Apify,
 * Scavio), salva antes da troca de escolha, é recusada pelo formato.
 */
import { IDIOMA_PADRAO, IDIOMAS, type Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";

import { areaDaBuscaSchema, llDaArea, type AreaDaBusca } from "./area-da-busca";
import { ProspectingError, type OpcoesDaBusca } from "./provider";
import type { DadosDaExecucao, ProvedorDeBusca } from "./provedor";
import type { SearchInput } from "./schema";

const BASE = "https://google.serper.dev";
const TIMEOUT_MS = 25_000;
/** Lugares por página da busca de Mapas. `page` começa em 1. */
export const POR_PAGINA = 20;
const MARCA = "serper:";

/**
 * O conectivo entre nicho e local, no idioma da busca. `Record<Idioma, …>`:
 * idioma novo no registro sem entrada aqui não compila.
 */
const CONECTIVO: Record<Idioma, string> = {
  "pt-BR": "em",
  "pt-PT": "em",
  es: "en",
  en: "in",
  fr: "à",
  tr: "-",
  uk: "в",
};

/** O `hl` que a Serper entende para cada idioma da casa. */
const HL: Record<Idioma, string> = {
  "pt-BR": "pt-br",
  // `pt-pt` existe no Google; sem a linha, a busca de uma organização portuguesa
  // sairia com `hl` brasileiro e traria o rótulo da empresa em pt-BR.
  "pt-PT": "pt-pt",
  es: "es",
  en: "en",
  fr: "fr",
  tr: "tr",
  uk: "uk",
};

interface BuscaCodificada {
  niche: string;
  location: string;
  limit: number;
  idioma?: Idioma;
  /** Ponto e raio do mapa. Ausente = busca só pelo texto, como antes. */
  area?: AreaDaBusca;
}

function codificar(input: SearchInput, idioma: Idioma): string {
  const carga: BuscaCodificada = {
    niche: input.niche,
    location: input.location,
    limit: input.limit,
    idioma,
    ...(input.area ? { area: input.area } : {}),
  };
  return MARCA + Buffer.from(JSON.stringify(carga), "utf8").toString("base64url");
}

/** FECHADO para id que não é deste provedor (troca de provedor com busca em andamento). */
function decodificar(id: string): BuscaCodificada {
  if (id.startsWith(MARCA)) {
    try {
      const carga = JSON.parse(Buffer.from(id.slice(MARCA.length), "base64url").toString("utf8"));
      if (
        typeof carga?.niche === "string" &&
        typeof carga?.location === "string" &&
        typeof carga?.limit === "number" &&
        (carga.idioma === undefined || IDIOMAS.includes(carga.idioma)) &&
        (carga.area === undefined || areaDaBuscaSchema.safeParse(carga.area).success)
      )
        return carga as BuscaCodificada;
    } catch {
      // cai no erro de baixo
    }
  }
  throw new ProspectingError(
    "Esta busca não foi iniciada pela Serper. Se o provedor da organização mudou, inicie uma nova busca.",
  );
}

/**
 * A credencial é uma coluna só por organização. A chave da Apify
 * (`apify_api_…`) ou da Scavio (`sk_…`), salva antes da troca de escolha,
 * não pode sair para a Serper.
 */
function conferirFormato(chave: string): string {
  const limpa = chave.trim();
  if (!/^[A-Za-z0-9]{20,}$/.test(limpa))
    throw new ProspectingError(
      "A chave salva não é uma chave da Serper. Salve a chave da Serper na tela de prospecção.",
    );
  return limpa;
}

async function pedir(chave: string, caminho: string, corpo: unknown): Promise<unknown> {
  const autorizada = conferirFormato(chave);
  let resposta: Response;
  try {
    resposta = await fetch(`${BASE}${caminho}`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: { "X-API-KEY": autorizada, "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ProspectingError("A Serper não respondeu. A próxima rodada tentará novamente.", 502);
  }
  if (!resposta.ok)
    throw new ProspectingError(
      resposta.status === 401 || resposta.status === 403
        ? "Chave de busca inválida."
        : resposta.status === 402 || resposta.status === 429
          ? "Saldo ou limite de uso insuficiente no provedor de busca."
          : `Busca indisponível (HTTP ${resposta.status}).`,
      502,
    );
  try {
    return await resposta.json();
  } catch {
    throw new ProspectingError("A Serper respondeu com um corpo ilegível.", 502);
  }
}

/** Um lugar da Serper nos nomes que `normalizeProspect()` já lê. */
export function itemDaSerper(lugar: Record<string, unknown>): Record<string, unknown> {
  const cid = typeof lugar.cid === "string" && /^\d+$/.test(lugar.cid) ? lugar.cid : null;
  const tipos = Array.isArray(lugar.types) ? lugar.types : [];
  return {
    title: lugar.title,
    placeId: typeof lugar.placeId === "string" ? lugar.placeId : undefined,
    phone: lugar.phoneNumber,
    categoryName: lugar.type ?? tipos[0],
    address: lugar.address,
    url: cid ? `https://maps.google.com/?cid=${cid}` : undefined,
    website: lugar.website,
    totalScore: lugar.rating,
    reviewsCount: lugar.ratingCount,
  };
}

function lugaresDaPagina(corpo: unknown): Record<string, unknown>[] {
  const lista = (corpo as { places?: unknown } | null)?.places;
  return Array.isArray(lista)
    ? lista.filter((l): l is Record<string, unknown> => !!l && typeof l === "object")
    : [];
}

/**
 * As páginas necessárias para `limit` lugares (no máximo 5). Para na página
 * curta ou sem lugar novo. Falha na PRIMEIRA página sobe (o worker tenta de
 * novo); falha numa página seguinte fica com o que já veio.
 */
async function buscar(chave: string, carga: BuscaCodificada): Promise<Record<string, unknown>[]> {
  const idioma = carga.idioma ?? IDIOMA_PADRAO;
  const q = `${carga.niche} ${CONECTIVO[idioma]} ${carga.location}`;
  const vistos = new Set<string>();
  const itens: Record<string, unknown>[] = [];
  // Com área, o centro do mapa vem dela desde a página 1 e o zoom enquadra o raio.
  let ll: string | undefined = carga.area ? llDaArea(carga.area) : undefined;
  for (let page = 1; itens.length < carga.limit; page += 1) {
    if (page > 1 && !ll) break;
    let corpo: unknown;
    try {
      corpo = await pedir(chave, "/maps", { q, hl: HL[idioma], page, ...(ll ? { ll } : {}) });
    } catch (error) {
      if (page === 1) throw error;
      logger.warn("[prospecting] página da Serper falhou; a busca fica com o que já veio", {
        page,
        encontrados: itens.length,
        error: error instanceof Error ? error.message : String(error),
      });
      break;
    }
    const centro = (corpo as { ll?: unknown } | null)?.ll;
    if (!ll && typeof centro === "string") ll = centro;
    const lugares = lugaresDaPagina(corpo);
    let novos = 0;
    for (const lugar of lugares) {
      const item = itemDaSerper(lugar);
      const chaveDoLugar = typeof item.placeId === "string" ? item.placeId : null;
      if (chaveDoLugar && vistos.has(chaveDoLugar)) continue;
      if (chaveDoLugar) vistos.add(chaveDoLugar);
      itens.push(item);
      novos += 1;
    }
    if (lugares.length < POR_PAGINA || novos === 0) break;
  }
  return itens.slice(0, carga.limit);
}

export const provedorSerper: ProvedorDeBusca = {
  async startSearch(
    _chave,
    input: SearchInput,
    opcoes: OpcoesDaBusca = {},
  ): Promise<DadosDaExecucao> {
    const id = codificar(input, opcoes.idioma ?? IDIOMA_PADRAO);
    return { id, status: "RUNNING", defaultDatasetId: id };
  },
  async readSearch(_chave, id: string): Promise<DadosDaExecucao> {
    decodificar(id);
    // A Serper cobra em créditos: `cost_usd` fica nulo em vez de um número inventado.
    return { id, status: "SUCCEEDED", defaultDatasetId: id };
  },
  async readResults(chave, dataset: string, limit: number): Promise<Record<string, unknown>[]> {
    const carga = decodificar(dataset);
    return buscar(chave, { ...carga, limit: Math.min(limit, carga.limit, 100) });
  },
};

/** A régua de credencial: a busca web mínima (1 crédito), só quando a chave é salva. */
export async function validarCredencialSerper(chave: string): Promise<void> {
  await pedir(chave, "/search", { q: "google", num: 1 });
}
