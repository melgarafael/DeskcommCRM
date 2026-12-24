/**
 * O estado do canal de recados em `platform_config` (desenho: C7). Zero
 * migration: cada fato é uma linha de knob, lida numa ida só.
 *
 * A leitura devolve `"erro"` quando o banco não respondeu — e, para o canal, erro
 * é "tudo desligado, nada é buscado". Valor ilegível numa linha que só nós
 * escrevemos degrada para "sem linha", do lado seguro de cada fato: sem
 * `AVISO_EXIBIDO_EM` a busca não é liberada, sem marca o recado reaparece como
 * novo (o pior caso é uma faixa a mais).
 */
import { z } from "zod";

import { gravarSeAusente, linhasDaInstalacao, trocarLinhaDaInstalacao, voltarAoAmbiente } from "@/lib/instalacao/config";
import { logger } from "@/lib/logger";

export const CHAVE = {
  GERAL: "RECADOS_GERAL",
  AVISOS: "RECADOS_AVISOS",
  OPORTUNIDADES: "RECADOS_OPORTUNIDADES",
  AVISO_EXIBIDO_EM: "RECADOS_AVISO_EXIBIDO_EM",
  ESTREIA_FECHADA_EM: "RECADOS_ESTREIA_FECHADA_EM",
  APRESENTACAO_VISTA_EM: "RECADOS_APRESENTACAO_VISTA_EM",
  PEDIU_PARA_VER_EM: "RECADOS_PEDIU_PARA_VER_EM",
  PRIMEIRA_BUSCA_EM: "RECADOS_PRIMEIRA_BUSCA_EM",
  MARCAS: "RECADOS_MARCAS",
  FAIXA_EM_EXIBICAO: "RECADOS_FAIXA_EM_EXIBICAO",
  ULTIMA_FAIXA_OPORTUNIDADE_EM: "RECADOS_ULTIMA_FAIXA_OPORTUNIDADE_EM",
  /** As marcas de piso e as chaves revogadas, numa linha só: mudam juntas ou não mudam. */
  VERIFICADOR: "RECADOS_VERIFICADOR",
  /** Formato anterior das revogadas (ids separados por vírgula). Só é LIDO, e somado ao atual. */
  CHAVES_REVOGADAS: "RECADOS_CHAVES_REVOGADAS",
} as const;

/** Formato anterior das marcas de piso (uma linha por chave). Só é LIDO, e somado ao atual. */
function chaveDoPisoAnterior(idDaChave: string): string {
  return `RECADOS_PISO_${idDaChave}`;
}

export type Marca = "anunciado" | "visto" | "dispensado";

const MarcasSchema = z.record(z.string(), z.enum(["anunciado", "visto", "dispensado"]));
const VerificadorSchema = z.object({
  pisos: z.record(z.string(), z.iso.datetime()),
  revogadas: z.array(z.string()),
});
const VERIFICADOR_VAZIO: z.infer<typeof VerificadorSchema> = { pisos: {}, revogadas: [] };
const FaixaSchema = z.object({ ids: z.array(z.string()).min(1).max(30), desde: z.iso.datetime() });

export interface FaixaEmExibicao {
  readonly ids: readonly string[];
  readonly desde: number;
}

export interface EstadoDosRecados {
  /** As linhas cruas das três chaves (e de qualquer outra lida) — a resolução é de `preferencias.ts`. */
  readonly linhas: ReadonlyMap<string, string>;
  readonly avisoExibidoEm: number | null;
  readonly estreiaFechadaEm: number | null;
  readonly apresentacaoVistaEm: number | null;
  readonly pediuParaVerEm: number | null;
  readonly primeiraBuscaEm: number | null;
  readonly marcas: Readonly<Record<string, Marca>>;
  readonly faixaEmExibicao: FaixaEmExibicao | null;
  readonly ultimaFaixaOportunidadeEm: number | null;
  readonly revogadas: ReadonlySet<string>;
  /** A marca de piso de cada chave, em ms. */
  readonly pisos: ReadonlyMap<string, number>;
}

/** O que o verificador lê e faz andar: as revogadas, as marcas de piso e a linha de onde vieram. */
export interface EstadoDoVerificador {
  readonly revogadas: ReadonlySet<string>;
  readonly pisos: ReadonlyMap<string, number>;
  /** `RECADOS_VERIFICADOR` como está no banco (`null` = sem linha): a gravação só vale se ela ainda for esta. */
  readonly cru: string | null;
}

function instante(valor: string | undefined): number | null {
  if (valor === undefined) return null;
  const ms = Date.parse(valor);
  return Number.isNaN(ms) ? null : ms;
}

function json(valor: string | undefined): unknown {
  if (valor === undefined) return undefined;
  try {
    return JSON.parse(valor) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * O estado do verificador a partir das linhas lidas. O formato anterior (uma
 * linha de piso por chave e a lista de revogadas) é somado ao atual: a marca
 * maior vence, e revogada continua revogada.
 *
 * Linha ilegível vale como linha vazia, e a próxima gravação a refaz. Recusar
 * dali em diante calaria o canal até alguém consertar o banco à mão — e quem
 * consegue estragar a linha consegue apagá-la.
 */
function verificadorDe(linhas: ReadonlyMap<string, string>, idsDasChaves: readonly string[]): EstadoDoVerificador {
  const cru = linhas.get(CHAVE.VERIFICADOR) ?? null;
  const lido = cru === null ? null : VerificadorSchema.safeParse(json(cru));
  if (lido && !lido.success) logger.warn("recados: RECADOS_VERIFICADOR ilegível — tratando como vazio");
  const atual = lido?.success ? lido.data : VERIFICADOR_VAZIO;

  const pisos = new Map<string, number>();
  const subir = (id: string, marca: number | null) => {
    if (marca !== null && marca > (pisos.get(id) ?? Number.NEGATIVE_INFINITY)) pisos.set(id, marca);
  };
  for (const [id, marca] of Object.entries(atual.pisos)) subir(id, Date.parse(marca));
  for (const id of idsDasChaves) subir(id, instante(linhas.get(chaveDoPisoAnterior(id))));

  const anteriores = (linhas.get(CHAVE.CHAVES_REVOGADAS) ?? "").split(",").map((id) => id.trim());
  const revogadas = new Set([...atual.revogadas, ...anteriores].filter((id) => id.length > 0));
  return { revogadas, pisos, cru };
}

const linhasDoVerificador = (idsDasChaves: readonly string[]): string[] => [
  CHAVE.VERIFICADOR,
  CHAVE.CHAVES_REVOGADAS,
  ...idsDasChaves.map(chaveDoPisoAnterior),
];

/** O verificador, relido AGORA — para quando outro processo gravou entre a leitura e a escrita deste. */
export async function lerVerificador(idsDasChaves: readonly string[]): Promise<EstadoDoVerificador | "erro"> {
  const linhas = await linhasDaInstalacao(linhasDoVerificador(idsDasChaves));
  return linhas === "erro" ? "erro" : verificadorDe(linhas, idsDasChaves);
}

/**
 * Faz o verificador andar: soma as revogadas e sobe as marcas, numa linha só e
 * nunca para trás. A gravação é condicionada ao que foi LIDO (`de.cru`): `false`
 * quer dizer que outro processo gravou no meio, nada foi escrito, e quem chama
 * relê e verifica o arquivo de novo contra o estado novo.
 */
export async function avancarVerificador(
  de: EstadoDoVerificador,
  pisos: ReadonlyMap<string, number>,
  revogadas: readonly string[],
): Promise<boolean | "erro"> {
  const marcas = new Map(de.pisos);
  for (const [id, marca] of pisos) {
    if (marca > (marcas.get(id) ?? Number.NEGATIVE_INFINITY)) marcas.set(id, marca);
  }
  const novo = JSON.stringify({
    pisos: Object.fromEntries([...marcas].map(([id, marca]) => [id, iso(marca)])),
    revogadas: [...new Set([...de.revogadas, ...revogadas])],
  });
  if (de.cru !== null) return trocarLinhaDaInstalacao(CHAVE.VERIFICADOR, de.cru, novo);
  const ficou = await gravarSeAusente(CHAVE.VERIFICADOR, novo, { ehSegredo: false });
  return ficou === null ? "erro" : ficou === novo;
}

/** Lê tudo numa consulta. `idsDasChaves` dá nome às linhas de piso do formato anterior. */
export async function lerEstadoDosRecados(idsDasChaves: readonly string[]): Promise<EstadoDosRecados | "erro"> {
  const linhas = await linhasDaInstalacao([...new Set([...Object.values(CHAVE), ...linhasDoVerificador(idsDasChaves)])]);
  if (linhas === "erro") return "erro";

  const marcas = MarcasSchema.safeParse(json(linhas.get(CHAVE.MARCAS)) ?? {});
  if (!marcas.success) logger.warn("recados: RECADOS_MARCAS ilegível — tratando como sem marca");
  const faixa = FaixaSchema.safeParse(json(linhas.get(CHAVE.FAIXA_EM_EXIBICAO)));
  const { revogadas, pisos } = verificadorDe(linhas, idsDasChaves);

  return {
    linhas,
    avisoExibidoEm: instante(linhas.get(CHAVE.AVISO_EXIBIDO_EM)),
    estreiaFechadaEm: instante(linhas.get(CHAVE.ESTREIA_FECHADA_EM)),
    apresentacaoVistaEm: instante(linhas.get(CHAVE.APRESENTACAO_VISTA_EM)),
    pediuParaVerEm: instante(linhas.get(CHAVE.PEDIU_PARA_VER_EM)),
    primeiraBuscaEm: instante(linhas.get(CHAVE.PRIMEIRA_BUSCA_EM)),
    // Sem protótipo: a chave é o id do recado, que vem de fora, e num objeto comum
    // um id igual ao nome de algo herdado seria lido como se tivesse marca.
    marcas: Object.assign(Object.create(null) as Record<string, Marca>, marcas.success ? marcas.data : {}),
    faixaEmExibicao: faixa.success ? { ids: faixa.data.ids, desde: Date.parse(faixa.data.desde) } : null,
    ultimaFaixaOportunidadeEm: instante(linhas.get(CHAVE.ULTIMA_FAIXA_OPORTUNIDADE_EM)),
    revogadas,
    pisos,
  };
}

export const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * Grava um fato "uma vez só" (as horas da estreia, a primeira busca). `true` só
 * quando ESTA chamada gravou — é o que decide se a rota audita.
 */
export async function gravarUmaVez(chave: string, agora: number): Promise<boolean | "erro"> {
  const valor = iso(agora);
  const ficou = await gravarSeAusente(chave, valor, { ehSegredo: false });
  if (ficou === null) return "erro";
  return ficou === valor;
}

export async function apagarFaixaEmExibicao(): Promise<boolean> {
  return (await voltarAoAmbiente(CHAVE.FAIXA_EM_EXIBICAO)).ok;
}

/** As marcas, podadas para os ids do arquivo atual — o JSON não cresce para sempre. */
export function marcasParaGravar(
  marcas: Readonly<Record<string, Marca>>,
  idsDoArquivo: ReadonlySet<string>,
): string {
  return JSON.stringify(Object.fromEntries(Object.entries(marcas).filter(([id]) => idsDoArquivo.has(id))));
}

/**
 * Grava as marcas SÓ se a linha ainda é a que `lidas` trouxe. `false` = outro
 * pedido gravou no meio e nada foi escrito: quem chama relê e refaz a conta.
 * Sem isto, abrir a lista ("visto") e a faixa desenhada atrás dela ("anunciado")
 * leem juntas, e a última a gravar devolve ao banco o que leu antes da outra.
 */
export async function trocarMarcas(lidas: ReadonlyMap<string, string>, novo: string): Promise<boolean | "erro"> {
  const cru = lidas.get(CHAVE.MARCAS);
  if (cru !== undefined) return trocarLinhaDaInstalacao(CHAVE.MARCAS, cru, novo);
  const ficou = await gravarSeAusente(CHAVE.MARCAS, novo, { ehSegredo: false });
  return ficou === null ? "erro" : ficou === novo;
}

export function faixaParaGravar(faixa: FaixaEmExibicao): string {
  return JSON.stringify({ ids: faixa.ids, desde: iso(faixa.desde) });
}
