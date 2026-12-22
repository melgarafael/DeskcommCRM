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

import { gravarSeAusente, linhasDaInstalacao, voltarAoAmbiente } from "@/lib/instalacao/config";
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
  CHAVES_REVOGADAS: "RECADOS_CHAVES_REVOGADAS",
} as const;

export function chaveDoPiso(idDaChave: string): string {
  return `RECADOS_PISO_${idDaChave}`;
}

export type Marca = "anunciado" | "visto" | "dispensado";

const MarcasSchema = z.record(z.string(), z.enum(["anunciado", "visto", "dispensado"]));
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
  /** Por id de chave, em ms. */
  readonly pisos: ReadonlyMap<string, number>;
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

/** Lê tudo numa consulta. `idsDasChaves` dá nome às linhas de piso. */
export async function lerEstadoDosRecados(idsDasChaves: readonly string[]): Promise<EstadoDosRecados | "erro"> {
  const linhas = await linhasDaInstalacao([...Object.values(CHAVE), ...idsDasChaves.map(chaveDoPiso)]);
  if (linhas === "erro") return "erro";

  const marcas = MarcasSchema.safeParse(json(linhas.get(CHAVE.MARCAS)) ?? {});
  if (!marcas.success) logger.warn("recados: RECADOS_MARCAS ilegível — tratando como sem marca");
  const faixa = FaixaSchema.safeParse(json(linhas.get(CHAVE.FAIXA_EM_EXIBICAO)));

  const pisos = new Map<string, number>();
  for (const id of idsDasChaves) {
    const piso = instante(linhas.get(chaveDoPiso(id)));
    if (piso !== null) pisos.set(id, piso);
  }

  return {
    linhas,
    avisoExibidoEm: instante(linhas.get(CHAVE.AVISO_EXIBIDO_EM)),
    estreiaFechadaEm: instante(linhas.get(CHAVE.ESTREIA_FECHADA_EM)),
    apresentacaoVistaEm: instante(linhas.get(CHAVE.APRESENTACAO_VISTA_EM)),
    pediuParaVerEm: instante(linhas.get(CHAVE.PEDIU_PARA_VER_EM)),
    primeiraBuscaEm: instante(linhas.get(CHAVE.PRIMEIRA_BUSCA_EM)),
    marcas: marcas.success ? marcas.data : {},
    faixaEmExibicao: faixa.success ? { ids: faixa.data.ids, desde: Date.parse(faixa.data.desde) } : null,
    ultimaFaixaOportunidadeEm: instante(linhas.get(CHAVE.ULTIMA_FAIXA_OPORTUNIDADE_EM)),
    revogadas: new Set(
      (linhas.get(CHAVE.CHAVES_REVOGADAS) ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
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

export function faixaParaGravar(faixa: FaixaEmExibicao): string {
  return JSON.stringify({ ids: faixa.ids, desde: iso(faixa.desde) });
}
