/**
 * Planilha grande, requisição pequena: a TELA divide o CSV em lotes e os envia
 * um de cada vez.
 *
 * As rotas de importação (`/api/v1/contacts/import`, `/api/v1/leads/import`)
 * recusam acima de `CSV_MAX_DATA_ROWS` linhas por requisição, e de propósito:
 * cada linha custa vários statements (dedup, insert, `emit_event`, auditoria)
 * dentro de UM request, e subir o teto só trocaria o 422 por um timeout do
 * proxy no meio do arquivo — com parte das linhas gravadas e a tela sem saber
 * quais. Quem opera com volume, porém, tem planilhas de milhares de linhas, e
 * dividir à mão no Excel é o trabalho que a tela deve fazer.
 *
 * A divisão acontece aqui, no navegador, com a MESMA leitura da rota
 * (`lib/csv/texto.ts`): mesma decisão de charset, mesmo parser RFC 4180. Cada
 * lote leva o cabeçalho original e sai como CSV UTF-8 com vírgula — e guarda o
 * número que cada linha tinha na planilha original, para que o erro "Linha 2"
 * do terceiro lote seja mostrado como a linha 1.002 que a pessoa vê no Excel.
 *
 * O servidor não muda: o teto por requisição continua sendo dele.
 */
import {
  CSV_MAX_BYTES,
  CSV_MAX_DATA_ROWS,
  decodificarBytesDeTexto,
  lerCsvDeImportacao,
} from "./texto";

/** Folga para o envelope multipart e para o cabeçalho repetido em cada lote. */
const FOLGA_DE_BYTES = 256 * 1024;

/**
 * Teto da PLANILHA inteira lida no navegador. Não é regra de negócio: é o que
 * cabe na memória de uma aba sem travar a tela (o texto, as células e os lotes
 * coexistem). 50 MB de CSV são centenas de milhares de contatos.
 */
export const PLANILHA_MAX_BYTES = 50 * 1024 * 1024;

export interface Lote {
  /** O CSV do lote: cabeçalho original + as linhas, UTF-8, vírgula. */
  texto: string;
  /** `linhasOriginais[k]` é o número, na planilha original, da k-ésima linha de dados do lote. */
  linhasOriginais: number[];
}

/**
 * A planilha não pôde ser dividida. `erro` é uma frase FIXA (a chave do
 * dicionário — o chamador traduz); `complemento` é o dado que muda (número,
 * tamanho) e vai colado depois da frase traduzida, fora da chave.
 */
export interface ErroDaPlanilha {
  erro: string;
  complemento?: string;
}

export interface PlanilhaEmLotes {
  cabecalho: string[];
  lotes: Lote[];
  /** Linhas de dados da planilha (as em branco não contam). */
  totalDeLinhas: number;
}

/** A célula volta ao CSV com aspas quando precisa — RFC 4180. */
function celula(valor: string): string {
  return /[",\r\n]/.test(valor) ? `"${valor.replace(/"/g, '""')}"` : valor;
}

function registro(cells: string[]): string {
  return cells.map(celula).join(",");
}

const bytesDe = (texto: string): number => new TextEncoder().encode(texto).length;

/**
 * Divide o texto da planilha em lotes de no máximo `linhasPorLote` linhas e
 * `bytesPorLote` bytes. Linha inteiramente em branco é descartada (as duas rotas
 * já a ignorariam ou a recusariam como "sem nome").
 */
export function dividirEmLotes(
  texto: string,
  opcoes: { linhasPorLote?: number; bytesPorLote?: number } = {},
): PlanilhaEmLotes | ErroDaPlanilha {
  const linhasPorLote = Math.min(opcoes.linhasPorLote ?? CSV_MAX_DATA_ROWS, CSV_MAX_DATA_ROWS);
  const bytesPorLote = Math.min(
    opcoes.bytesPorLote ?? CSV_MAX_BYTES - FOLGA_DE_BYTES,
    CSV_MAX_BYTES - FOLGA_DE_BYTES,
  );

  const csv = lerCsvDeImportacao(texto);
  if (csv.erro !== undefined) return { erro: csv.erro };
  const registros = csv.linhas.filter(({ cells }) =>
    cells.some((c) => c.trim() !== ""),
  );
  if (registros.length === 0) return { erro: "A planilha está vazia." };
  const [primeiro, ...dados] = registros;
  if (dados.length === 0) return { erro: "CSV vazio ou sem linhas de dados." };

  const cabecalho = primeiro!.cells;
  const linhaDoCabecalho = registro(cabecalho);
  const bytesDoCabecalho = bytesDe(linhaDoCabecalho) + 1;

  const lotes: Lote[] = [];
  let atual: string[] = [];
  let originais: number[] = [];
  let bytes = bytesDoCabecalho;

  const fechar = () => {
    if (atual.length === 0) return;
    lotes.push({
      texto: [linhaDoCabecalho, ...atual].join("\n") + "\n",
      linhasOriginais: originais,
    });
    atual = [];
    originais = [];
    bytes = bytesDoCabecalho;
  };

  for (const { cells, rowNumber } of dados) {
    const linha = registro(cells);
    const custo = bytesDe(linha) + 1;
    if (bytesDoCabecalho + custo > bytesPorLote)
      return {
        erro: "Uma linha da planilha é grande demais para importar. Reduza o conteúdo dela e tente novamente. Linha:",
        complemento: ` ${rowNumber}`,
      };
    if (atual.length >= linhasPorLote || (atual.length > 0 && bytes + custo > bytesPorLote))
      fechar();
    atual.push(linha);
    originais.push(rowNumber);
    bytes += custo;
  }
  fechar();

  return { cabecalho, lotes, totalDeLinhas: dados.length };
}

/**
 * Lê o arquivo escolhido (bytes → texto com a regra de charset da rota) e divide.
 * As mensagens são as da tela — o chamador traduz.
 */
export async function lerPlanilhaEmLotes(
  arquivo: Blob,
): Promise<PlanilhaEmLotes | ErroDaPlanilha> {
  if (arquivo.size > PLANILHA_MAX_BYTES) {
    // Mesma chave das rotas de importação: a frase fixa, o tamanho à parte.
    return {
      erro: "Arquivo maior que ",
      complemento: `${Math.floor(PLANILHA_MAX_BYTES / 1024 / 1024)}MB.`,
    };
  }
  const decodificado = decodificarBytesDeTexto(await arquivo.arrayBuffer());
  if ("binario" in decodificado) {
    return {
      erro: "Este arquivo não parece ser um CSV de texto. No Excel use “Salvar como” → “CSV UTF-8 (delimitado por vírgulas)”.",
    };
  }
  return dividirEmLotes(decodificado.texto);
}

/** A linha que a rota apontou no lote, traduzida para a linha da planilha original. */
export function linhaNaPlanilha(lote: Lote, linhaNoLote: number): number {
  // As duas rotas numeram 1 = cabeçalho, 2 = primeira linha de dados.
  return lote.linhasOriginais[linhaNoLote - 2] ?? linhaNoLote;
}

/** Falha de um lote, já classificada. */
export class FalhaDoLote extends Error {
  constructor(
    message: string,
    /** Status HTTP; `null` quando a requisição nem teve resposta (rede caiu, aba suspensa). */
    readonly status: number | null,
  ) {
    super(message);
    this.name = "FalhaDoLote";
  }
}

/**
 * Pode reenviar o MESMO lote sem risco de gravar duas vezes?
 *
 * Só quem deduplica no servidor pode. A rota de contatos pula quem já existe
 * por telefone/e-mail, então reenviar um lote que caiu no meio só completa o
 * que faltou. A de negócios NÃO deduplica (dois cards iguais são legítimos), e
 * um lote cuja resposta se perdeu pode ter sido gravado inteiro — reenviar
 * duplicaria. Por isso a política é do chamador, não daqui.
 */
export function falhaQueSeReenvia(falha: unknown): boolean {
  if (!(falha instanceof FalhaDoLote)) return true; // TypeError do fetch: rede
  return falha.status === null || falha.status === 429 || falha.status >= 500;
}

/**
 * O servidor RECUSOU o conteúdo do lote (4xx que não é 429): cabeçalho
 * inválido, funil sem etapa aberta, sessão sem permissão. Não é resultado
 * incerto — a rota respondeu, e responder de novo daria o mesmo erro. A tela
 * mostra o recado da rota como ele veio, sem o aviso de "pode ter entrado em
 * parte", que aqui seria falso e assustaria quem só precisa corrigir a planilha.
 */
export function falhaRecusada(falha: unknown): boolean {
  return (
    falha instanceof FalhaDoLote &&
    falha.status !== null &&
    falha.status >= 400 &&
    falha.status < 500 &&
    falha.status !== 429
  );
}

export interface DesfechoDosLotes<R> {
  /** Um resultado por lote concluído, na ordem. */
  resultados: R[];
  /** Índice do lote que parou a importação; ausente quando todos entraram. */
  parouNoLote?: number;
  motivo?: string;
  cancelado?: boolean;
  /** O lote que parou foi recusado pela rota (`falhaRecusada`), não perdido no caminho. */
  recusado?: boolean;
}

/**
 * Envia os lotes EM SEQUÊNCIA — nunca em paralelo: dois lotes simultâneos
 * correriam o mesmo dedup ao mesmo tempo e criariam o contato repetido que o
 * dedup existe para impedir. E a sequência dá à pessoa um progresso honesto.
 *
 * Para no primeiro lote que falha (depois das retentativas permitidas) e diz
 * qual: os anteriores já estão gravados, e `aPartirDe` retoma dali.
 */
export async function enviarEmLotes<R>(
  lotes: Lote[],
  enviar: (lote: Lote, indice: number) => Promise<R>,
  opcoes: {
    /** O servidor deduplica? Então falha de rede/5xx/429 reenvia o lote. */
    reenviarComSeguranca: boolean;
    tentativas?: number;
    aPartirDe?: number;
    aoConcluirLote?: (indice: number, resultado: R) => void;
    cancelado?: () => boolean;
    esperar?: (ms: number) => Promise<void>;
    /** A cada tentativa que falha, com a falha — o chamador decide se o resultado ficou incerto. */
    aoFalhar?: (indice: number, falha: unknown) => void;
  },
): Promise<DesfechoDosLotes<R>> {
  const tentativas = opcoes.reenviarComSeguranca ? Math.max(1, opcoes.tentativas ?? 3) : 1;
  const esperar = opcoes.esperar ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const resultados: R[] = [];

  for (let i = opcoes.aPartirDe ?? 0; i < lotes.length; i += 1) {
    if (opcoes.cancelado?.()) return { resultados, parouNoLote: i, cancelado: true };
    let ultimaFalha: unknown;
    for (let t = 1; t <= tentativas; t += 1) {
      try {
        const r = await enviar(lotes[i]!, i);
        resultados.push(r);
        opcoes.aoConcluirLote?.(i, r);
        ultimaFalha = undefined;
        break;
      } catch (err) {
        ultimaFalha = err;
        opcoes.aoFalhar?.(i, err);
        if (t === tentativas || !falhaQueSeReenvia(err)) break;
        await esperar(1000 * 2 ** (t - 1));
      }
    }
    if (ultimaFalha !== undefined) {
      return {
        resultados,
        parouNoLote: i,
        motivo: ultimaFalha instanceof Error ? ultimaFalha.message : String(ultimaFalha),
        ...(falhaRecusada(ultimaFalha) ? { recusado: true } : {}),
      };
    }
  }
  return { resultados };
}
