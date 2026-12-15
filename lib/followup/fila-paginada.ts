/**
 * A fila de IA › Follow-ups em páginas numeradas, com total e ordenação global.
 *
 * A rota `/api/v1/ai/followups/queue` pagina por cursor desde a Task 7.1, e a
 * tela acumulava página sobre página com "Carregar mais": a lista crescia sem
 * fim, sem dizer quanto faltava, e só sabia uma ordem (o próximo disparo). Este
 * módulo é o modo "página": a rota o usa quando a chamada traz `page`, e o modo
 * cursor continua igual para quem já integra por ele.
 *
 * Puro — sem Supabase, sem React. A rota busca as CHAVES de ordenação das duas
 * fontes (enrollments e promessas), este módulo ordena e corta a página, e a
 * rota hidrata só as linhas da página.
 */
import { STATUS_CANCELAVEIS } from "./vocabulario";

export const ORDENS_DA_FILA = ["next_fire_at", "status", "flow"] as const;
export type OrdemDaFila = (typeof ORDENS_DA_FILA)[number];
export type DirecaoDaOrdem = "asc" | "desc";

/**
 * O filtro "Em andamento": o que ainda vai disparar. É o padrão da tela — a fila
 * abria cheia de Cancelado e Concluído, e o que pede atenção ficava no meio.
 * Para enrollment é a mesma lista do que dá para cancelar (`STATUS_CANCELAVEIS`);
 * para promessa, a agendada.
 */
export const STATUS_EM_ANDAMENTO = "live" as const;
export const STATUS_DE_ENROLLMENT_EM_ANDAMENTO = STATUS_CANCELAVEIS;

/**
 * A ordem em que os status aparecem quando se ordena por status: primeiro o que
 * está andando, depois o que parou, depois o que terminou. Enrollment e promessa
 * se intercalam pelo significado, não pela origem.
 */
const ORDEM_DOS_STATUS: readonly string[] = [
  "active",
  "waiting_reply",
  "coletando",
  "agendada",
  "dormente",
  "paused_manual",
  "paused_handoff",
  "completed",
  "concluída",
  "não disparada",
  "cancelled",
  "cancelada",
  "dead",
];

export function posicaoDoStatus(status: string): number {
  const i = ORDEM_DOS_STATUS.indexOf(status);
  return i === -1 ? ORDEM_DOS_STATUS.length : i;
}

/** O mínimo para ordenar uma linha da fila, venha ela de onde vier. */
export interface ChaveDaFila {
  source: "enrollment" | "promise";
  id: string;
  next_fire_at: string | null;
  status: string;
  /** Nome do fluxo; null para promessa e para fluxo apagado. */
  flow_name: string | null;
}

function porId(a: ChaveDaFila, b: ChaveDaFila): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Próximo disparo: null (já disparou, terminou) vai sempre para o fim, nas duas direções. */
function porDisparo(a: ChaveDaFila, b: ChaveDaFila, dir: DirecaoDaOrdem): number {
  if (a.next_fire_at === null && b.next_fire_at === null) return 0;
  if (a.next_fire_at === null) return 1;
  if (b.next_fire_at === null) return -1;
  const d = Date.parse(a.next_fire_at) - Date.parse(b.next_fire_at);
  // Postgres preserves microseconds while Date.parse truncates to milliseconds.
  // Compare the remaining fractional digits before falling back to the id.
  const fracao = (valor: string) => (valor.match(/\.(\d+)/)?.[1] ?? "").padEnd(9, "0").slice(3, 9);
  const restoA = fracao(a.next_fire_at);
  const restoB = fracao(b.next_fire_at);
  const resultado = d || (restoA < restoB ? -1 : restoA > restoB ? 1 : 0);
  return dir === "asc" ? resultado : -resultado;
}

const colacao = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });

/**
 * Comparador total e estável: a chave pedida, depois o próximo disparo (sempre
 * ascendente — o desempate que faz sentido para quem opera), depois o id. Sem o
 * id no fim, duas linhas iguais trocariam de página entre um clique e outro.
 */
export function compararNaFila(ordem: OrdemDaFila, dir: DirecaoDaOrdem) {
  return (a: ChaveDaFila, b: ChaveDaFila): number => {
    let r = 0;
    if (ordem === "status") {
      r = posicaoDoStatus(a.status) - posicaoDoStatus(b.status);
      if (dir === "desc") r = -r;
    } else if (ordem === "flow") {
      // Sem fluxo (promessa) vai para o fim nas duas direções, como o null da data.
      if (a.flow_name === null && b.flow_name !== null) r = 1;
      else if (a.flow_name !== null && b.flow_name === null) r = -1;
      else if (a.flow_name !== null && b.flow_name !== null) {
        r = colacao.compare(a.flow_name, b.flow_name);
        if (dir === "desc") r = -r;
      }
    } else {
      r = porDisparo(a, b, dir);
    }
    if (r !== 0) return r;
    if (ordem !== "next_fire_at") {
      const d = porDisparo(a, b, "asc");
      if (d !== 0) return d;
    }
    return porId(a, b);
  };
}

/**
 * Teto de chaves lidas por fonte quando a ordem NÃO é a do banco.
 *
 * Ordenar por status/fluxo exige a fila inteira em memória: sem teto, uma fila
 * de 50 mil enrollments custaria ~50 fatias de PostgREST MAIS ~500 requests de
 * nome de fluxo, em série, por clique de página — timeout de proxy numa VPS
 * pequena, não lentidão. Acima do teto a rota devolve a ordem do recorte lido
 * (o que dispara mais cedo) e avisa em `meta.ordem_parcial`. O tamanho da fila
 * (`meta.total`) continua sendo a contagem exata do banco.
 */
export const TETO_DE_CHAVES_POR_FONTE = 20_000;

/**
 * Quantas chaves cada fonte precisa entregar para a página `pagina` sair certa.
 *
 * Pela data, o banco já ordena: a página N da união está garantidamente dentro
 * das primeiras `N × tamanho` linhas de cada fonte (o mesmo argumento do
 * "k-way merge" do modo cursor). Pelas outras ordens não há atalho: lê-se tudo,
 * até o teto acima — abaixo dele a ordem continua sendo a da fila inteira.
 */
export function janelaPorFonte(ordem: OrdemDaFila, pagina: number, tamanho: number): number {
  if (ordem === "next_fire_at") return pagina * tamanho;
  return TETO_DE_CHAVES_POR_FONTE;
}

export interface PaginaDaFila {
  chaves: ChaveDaFila[];
  total: number;
  total_de_paginas: number;
  /** A página pedida passou do fim: a rota devolve a última que existe. */
  pagina: number;
}

/**
 * Junta as duas fontes, ordena e corta a página.
 *
 * `total` vem do banco (contagem exata por fonte), não do tamanho do que foi
 * lido: pela data a rota lê só até a página pedida, e o total precisa dizer o
 * tamanho da fila inteira.
 */
export function cortarPagina(
  fontes: { chaves: ChaveDaFila[] }[],
  total: number,
  ordem: OrdemDaFila,
  dir: DirecaoDaOrdem,
  paginaPedida: number,
  tamanho: number,
): PaginaDaFila {
  const totalDePaginas = Math.max(1, Math.ceil(total / tamanho));
  const pagina = Math.min(Math.max(1, paginaPedida), totalDePaginas);
  const todas = fontes.flatMap((f) => f.chaves).sort(compararNaFila(ordem, dir));
  // Com a ordem parcial (fila acima do teto de leitura), a página pedida pode
  // passar do que foi lido: devolve a última página que existe no recorte, não
  // uma página vazia no meio de uma fila que sabidamente tem linha.
  const ultimaLegivel = Math.max(1, Math.ceil(todas.length / tamanho));
  const paginaServida = Math.min(pagina, ultimaLegivel);
  const inicio = (paginaServida - 1) * tamanho;
  return {
    chaves: todas.slice(inicio, inicio + tamanho),
    total,
    total_de_paginas: totalDePaginas,
    pagina: paginaServida,
  };
}
