/**
 * Corta a release: lê os fragmentos de `.changes/`, calcula o número, monta a
 * seção do CHANGELOG e apaga os fragmentos consumidos.
 *
 * Ninguém digita o número. Essa é a propriedade que faz duas sessões de
 * trabalho paralelas não colidirem: enquanto a escolha era humana, ela dependia
 * de ler `git tag` e somar um — e duas sessões que leem a mesma lista no mesmo
 * dia chegam ao mesmo número.
 *
 * Casca fina de I/O: a decisão toda mora em `lib/release/`, que é typechecado
 * (`tsconfig.typecheck.json` exclui `scripts/**`, então lógica aqui chegaria
 * verde na `main` sem `tsc` nunca a ter olhado).
 *
 *   pnpm release:conferir     # não escreve; diz que número sairia
 *   pnpm release:cortar       # escreve o CHANGELOG e apaga os fragmentos
 *   ... --major               # só quando o dono pede: nenhum fragmento produz major
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { calcularBump, type ConferenciasDaNovidade, type Fragmento, parseFragmento, proximaVersao } from "../lib/release/fragmento";
import { aplicarNoChangelog, montarSecao } from "../lib/release/montar-secao";
import {
  capacidadesSemNovidade,
  itensDeNovidade,
  registrarNovidades,
  serializarNovidades,
} from "../lib/release/montar-novidades";
import { ARQUIVO_VAZIO, lerArquivoDeNovidades } from "../lib/novidades/tipos";

const RAIZ = path.resolve(__dirname, "..");
const DIR_FRAGMENTOS = path.join(RAIZ, ".changes");
const CHANGELOG = path.join(RAIZ, "CHANGELOG.md");
const NOVIDADES = path.join(RAIZ, "lib", "novidades", "novidades.json");
const REPO = "melgarafael/DeskcommCRM";

const compararUrl = (de: string, para: string) => `https://github.com/${REPO}/compare/${de}...${para}`;

/** `.gitkeep` e qualquer não-`.md` ficam de fora; o diretório guarda só fragmento. */
export function arquivosDeFragmento(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort();
}

function lerFragmentos(dir: string, conferencias: ConferenciasDaNovidade): Fragmento[] {
  const problemas: string[] = [];
  const lidos: Fragmento[] = [];
  for (const arquivo of arquivosDeFragmento(dir)) {
    try {
      lidos.push(parseFragmento(arquivo, fs.readFileSync(path.join(dir, arquivo), "utf8"), conferencias));
    } catch (erro) {
      problemas.push(`  ${arquivo}: ${erro instanceof Error ? erro.message : String(erro)}`);
    }
  }
  if (problemas.length > 0) {
    throw new Error(`fragmento(s) inválido(s):\n${problemas.join("\n")}`);
  }
  return lidos;
}

/**
 * A base é a seção mais nova do CHANGELOG, não a maior tag — o repositório
 * carrega `v1.1.1-jmpo.1` e `jmpo/v1.4.0`, que existem justamente para não
 * colidir com a numeração daqui.
 */
function versaoBase(changelog: string): string {
  for (const linha of changelog.split("\n")) {
    const m = /^##\s+\[(\d+\.\d+\.\d+)\]/.exec(linha);
    if (m?.[1]) return m[1];
  }
  throw new Error("CHANGELOG.md sem nenhuma seção `## [X.Y.Z]`");
}

/** Só para conferência: um aviso, nunca uma recusa — o CI clona raso e não vê tag. */
function maiorTagLocal(): string | null {
  try {
    const saida = execFileSync("git", ["tag", "--list", "v*.*.*"], { cwd: RAIZ, encoding: "utf8" });
    const versoes = saida
      .split("\n")
      .map((t) => t.trim().replace(/^v/, ""))
      .filter((t) => /^\d+\.\d+\.\d+$/.test(t))
      .sort((a, b) => {
        const [A, B] = [a.split(".").map(Number), b.split(".").map(Number)];
        return (A[0]! - B[0]!) || (A[1]! - B[1]!) || (A[2]! - B[2]!);
      });
    return versoes.at(-1) ?? null;
  } catch {
    return null;
  }
}

/** Sem o arquivo, parte do vazio; com ele torto, o corte para (`lerArquivoDeNovidades`). */
function lerNovidades() {
  if (!fs.existsSync(NOVIDADES)) return ARQUIVO_VAZIO;
  let cru: unknown;
  try {
    cru = JSON.parse(fs.readFileSync(NOVIDADES, "utf8"));
  } catch (erro) {
    const causa = erro instanceof Error ? erro.message : String(erro);
    throw new Error(`${path.relative(RAIZ, NOVIDADES)} não é um JSON legível → ${causa}`);
  }
  return lerArquivoDeNovidades(cru);
}

function hoje(): string {
  // Data local, não UTC: a seção é lida por quem opera no Brasil, e `toISOString`
  // vira o dia anterior a cada release cortada depois das 21h.
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export async function main(argv: readonly string[]): Promise<number> {
  const escrever = argv.includes("--escrever");
  const soAVersao = argv.includes("--versao-do-changelog");
  const pedidoMajor = argv.includes("--major");
  const conhecidos = new Set(["--escrever", "--versao-do-changelog", "--major"]);
  const desconhecido = argv.find((a) => !conhecidos.has(a));
  if (desconhecido) {
    process.stderr.write(`argumento desconhecido: ${desconhecido}\n`);
    return 2;
  }

  // O workflow de release usa isto para saber se o merge que acabou de entrar
  // na main trouxe uma versão nova. Imprime só o número, sem mais nada, para
  // caber num `$(...)`.
  if (soAVersao) {
    process.stdout.write(`${versaoBase(fs.readFileSync(CHANGELOG, "utf8"))}\n`);
    return 0;
  }

  // O catálogo de navegação e a marca só entram aqui: `--versao-do-changelog`,
  // que o `release.yml` roda no job de tag, não carrega o grafo do aplicativo.
  const { conferenciasDoApp } = await import("../lib/release/conferencias-do-app");
  const fragmentos = lerFragmentos(DIR_FRAGMENTOS, conferenciasDoApp());
  const changelog = fs.readFileSync(CHANGELOG, "utf8");
  const base = versaoBase(changelog);

  if (fragmentos.length === 0) {
    const tag = maiorTagLocal();
    // Terceiro desfecho, e não uma recusa: depois de `--escrever` o estado
    // normal da branch de release é exatamente este — `.changes/` vazio e a
    // seção nova à frente da última tag, porque a tag só nasce no merge.
    if (tag && tag !== base) {
      process.stdout.write(`já cortado: ${base} aguarda a tag (última publicada: ${tag})\n`);
      return 0;
    }
    process.stderr.write(
      "nenhum fragmento em `.changes/`: não há versão a cortar.\n" +
        "Todo PR que muda comportamento traz o seu — docs/doctrine/versionamento.md.\n",
    );
    return 1;
  }

  const bump = calcularBump(fragmentos.map((f) => f.impacto), pedidoMajor);
  const versao = proximaVersao(base, bump);
  const data = hoje();
  const secao = montarSecao(fragmentos, versao, data);

  process.stdout.write(`${base} + ${bump} = ${versao}  (${fragmentos.length} fragmento(s))\n`);
  for (const f of fragmentos) {
    process.stdout.write(`  ${f.impacto.padEnd(16)} ${f.secao.padEnd(11)} ${f.titulo}\n`);
  }

  // Tudo o que vai ser gravado é calculado ANTES do primeiro `writeFileSync`:
  // arquivo de novidades torto, ou release que o schema recusa, para o corte
  // inteiro em vez de deixar o CHANGELOG novo e as novidades velhas.
  const novidadesAntes = lerNovidades();
  const changelogNovo = aplicarNoChangelog(changelog, secao, base, compararUrl);
  const novidadesNovas = serializarNovidades(registrarNovidades(novidadesAntes, fragmentos, versao, data));
  const itens = itensDeNovidade(fragmentos).length;
  process.stdout.write(`  novidades para quem usa: ${itens} item(ns)\n`);
  for (const arquivo of capacidadesSemNovidade(fragmentos)) {
    process.stdout.write(
      `  AVISO: ${arquivo} é capacidade_nova sem \`novidade\`/\`tela\`. Se a mudança aparecer para quem usa, descreva-a nesses campos; se não, ignore este aviso.\n`,
    );
  }

  if (!escrever) {
    process.stdout.write("\n(conferência: nada foi escrito — use --escrever)\n");
    return 0;
  }

  fs.writeFileSync(CHANGELOG, changelogNovo);
  fs.writeFileSync(NOVIDADES, novidadesNovas);
  for (const f of fragmentos) fs.rmSync(path.join(DIR_FRAGMENTOS, f.arquivo));
  process.stdout.write(`\nCHANGELOG.md atualizado; ${fragmentos.length} fragmento(s) consumido(s).\n`);
  process.stdout.write("A tag NÃO é criada aqui — ela nasce no CI, do merge do PR de release.\n");
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (codigo) => process.exit(codigo),
    (erro: unknown) => {
      process.stderr.write(`${erro instanceof Error ? erro.message : String(erro)}\n`);
      process.exit(1);
    },
  );
}
