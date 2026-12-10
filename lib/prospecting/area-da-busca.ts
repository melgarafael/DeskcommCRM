/**
 * A ÁREA DA BUSCA: um ponto no mapa e um raio em km, a alternativa ao texto
 * "Cidade ou região" quando a pessoa quer um recorte fino ("num raio de 3 km
 * daqui").
 *
 * ─── OPCIONAL, E O TEXTO CONTINUA ──────────────────────────────────────────
 *
 * `location` segue obrigatório no `searchSchema`: é o nome da campanha, a
 * etiqueta e o fallback de todo provedor. Com área, a tela o preenche com o
 * nome do lugar clicado ("Batel, Curitiba"). Busca sem área segue byte a byte
 * como antes.
 *
 * ─── QUEM ACEITA ───────────────────────────────────────────────────────────
 *
 * Cada provedor declara `aceitaArea` no registro (`provedor.ts`). A Serper
 * recebe o centro como `ll` (`@lat,lon,<zoom>z`) e a Apify como
 * `customGeolocation` (um `Point` com `radiusKm`). Scavio e o engine local
 * ainda não: a busca com área para eles é recusada (422) antes de criar a
 * campanha, em vez de virar, em silêncio, uma busca sem raio.
 */
import { z } from "zod";

export const RAIO_MINIMO_KM = 1;
export const RAIO_MAXIMO_KM = 50;
/** Os raios que a tela oferece. Qualquer inteiro entre o mínimo e o máximo passa no schema. */
export const RAIOS_DA_TELA = [1, 3, 5, 10, 20, 50] as const;

export const areaDaBuscaSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
    raio_km: z.number().int().min(RAIO_MINIMO_KM).max(RAIO_MAXIMO_KM),
  })
  .strict();
export type AreaDaBusca = z.infer<typeof areaDaBuscaSchema>;

/**
 * O zoom do mapa que enquadra o raio, para quem pede o centro como `ll`.
 * Cada nível de zoom dobra a escala: 1 km fica em 15, 50 km em 9.
 */
export function zoomDoRaio(raioKm: number): number {
  const raio = Math.min(Math.max(raioKm, RAIO_MINIMO_KM), RAIO_MAXIMO_KM);
  return Math.round(15 - Math.log2(raio));
}

/** Coordenada com 6 casas (≈ 10 cm): o bastante, e sem notação científica na string. */
function coordenada(n: number): string {
  return n.toFixed(6);
}

/** O `ll` da Serper: `@lat,lon,<zoom>z`. */
export function llDaArea(area: AreaDaBusca): string {
  return `@${coordenada(area.lat)},${coordenada(area.lon)},${zoomDoRaio(area.raio_km)}z`;
}

/** O `customGeolocation` do actor de Mapas da Apify: GeoJSON `Point` é `[lon, lat]`. */
export function geolocalizacaoDaApify(area: AreaDaBusca): {
  type: "Point";
  coordinates: [number, number];
  radiusKm: number;
} {
  return { type: "Point", coordinates: [area.lon, area.lat], radiusKm: area.raio_km };
}
