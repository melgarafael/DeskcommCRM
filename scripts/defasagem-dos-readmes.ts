/**
 * RELATÓRIO DE DEFASAGEM entre a documentação em português e a tradução.
 *
 * ## O que este script faz
 *
 * Lista o que está no original e não está na tradução — e vice-versa — em duas
 * dimensões que sobrevivem à tradução: a forma das seções (quantas de cada
 * nível) e os blocos de código (quantos por seção, e o comando do que ficou sem
 * par). Sai **0 sempre**: é relatório, não catraca.
 *
 * ## Por que ele não bloqueia
 *
 * Decisão da casa, e a razão está medida em `scripts/selar-traducao.selo.ts`:
 * os READMEs são o arquivo mais editado do repositório; um gate que reprovasse
 * tradução atrasada travaria entrega de código por uma questão de idioma, e o
 * desfecho realista seria alguém "consertando" o gate sem traduzir. O que
 * funciona é avisar: o mantenedor vê a dívida quando quiser vê-la.
 *
 * `--falhar` existe para o dia em que o dono decidir que a dívida está paga e
 * quiser o gate de verdade. Até então, quem paga o custo decide — não o script.
 *
 * ## Uso
 *
 *   pnpm defasagem:readmes                      # README.md → README.en.md
 *   pnpm defasagem:readmes -- --original README.md --traducao README.es.md
 *   pnpm defasagem:readmes -- --falhar          # rc=1 quando há defasagem
 *
 * stdout: nada. stderr: o relatório legível, como pede `scripts/README.md`
 * (stdout é para saída consumível por pipe, e este relatório é para gente).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  codigoDeSaida,
  compararReadmes,
  formatarRelatorio,
  type Documento,
} from "./defasagem-dos-readmes.leitura";

const RAIZ = path.resolve(__dirname, "..");
const ORIGINAL_PADRAO = "README.md";
const TRADUCAO_PADRAO = "README.en.md";

function argumento(argv: readonly string[], nome: string): string | null {
  const i = argv.indexOf(nome);
  if (i === -1) return null;
  const valor = argv[i + 1];
  return valor && !valor.startsWith("--") ? valor : null;
}

/**
 * Lê um documento do repositório. `null` quando não existe — quem chama decide
 * se é erro de uso (rc=2) ou um par a pular, e este arquivo não mistura as duas
 * coisas num `process.exit` no meio da leitura.
 */
function ler(nome: string): Documento | null {
  try {
    return { nome, conteudo: readFileSync(path.join(RAIZ, nome), "utf8") };
  } catch {
    return null;
  }
}

function main(argv: readonly string[]): number {
  const conhecidos = new Set(["--original", "--traducao", "--falhar"]);
  const desconhecido = argv.find((a) => a.startsWith("--") && !conhecidos.has(a));
  if (desconhecido) {
    process.stderr.write(`argumento desconhecido: ${desconhecido}\n`);
    return 2;
  }

  const original = ler(argumento(argv, "--original") ?? ORIGINAL_PADRAO);
  const traducao = ler(argumento(argv, "--traducao") ?? TRADUCAO_PADRAO);

  if (!original || !traducao) {
    const faltando = !original
      ? (argumento(argv, "--original") ?? ORIGINAL_PADRAO)
      : (argumento(argv, "--traducao") ?? TRADUCAO_PADRAO);
    process.stderr.write(`arquivo não encontrado: ${faltando} (a partir de ${RAIZ})\n`);
    return 2;
  }

  const relatorio = compararReadmes(original, traducao);
  const falhar = argv.includes("--falhar");
  process.stderr.write(`${formatarRelatorio(relatorio, falhar)}\n`);

  return codigoDeSaida(relatorio, falhar);
}

// pnpm 9 forwards the leading separator in the documented commands.
const args = process.argv.slice(2);
process.exit(main(args[0] === "--" ? args.slice(1) : args));
