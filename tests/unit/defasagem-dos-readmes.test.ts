import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  codigoDeSaida,
  compararReadmes,
  formatarRelatorio,
  type Relatorio,
} from "@/scripts/defasagem-dos-readmes.leitura";

/**
 * O RELATÓRIO DE DEFASAGEM ENTRE O README EM PORTUGUÊS E A TRADUÇÃO.
 *
 * ## O buraco que este teste guarda
 *
 * O selo de tradução (`scripts/selar-traducao.selo.ts`) declara, com razão
 * medida, que os READMEs ficam FORA dele: são o arquivo mais editado do
 * repositório, e selá-los transformaria cada conserto num PR bloqueado até duas
 * re-traduções. O desfecho realista não seria "traduções em dia" — seria alguém
 * rodar `--todas` sem traduzir, que é o único jeito de o selo morrer.
 *
 * A decisão está certa e deixa um buraco: sem selo e sem nada no lugar, a
 * tradução atrasada só aparece quando alguém repara. Este relatório é o que
 * ocupa o lugar — ele MEDE e AVISA, e não impede merge.
 *
 * ## Por que a régua compara forma, e não texto
 *
 * Título de seção é traduzido (`## Atualizar` × `## Updating`): comparar texto
 * daria 100% de divergência em par em dia. O que sobrevive à tradução é a
 * FORMA — quantas seções de cada nível, em que ordem — e o que os blocos de
 * código FAZEM, não o que os comentários dizem. Medido nos READMEs de hoje: uma
 * comparação linha a linha das cercas acusa 13 falsos positivos (`SEU_IP` ×
 * `YOUR_IP`, comentário traduzido na mesma linha do comando); a contagem de
 * blocos por seção acusa exatamente 1, que é dívida real.
 */

const RAIZ = path.resolve(__dirname, "../..");
const FIXTURES = path.join(RAIZ, "tests", "fixtures", "readmes");

function ler(nome: string): string {
  return readFileSync(path.join(RAIZ, nome), "utf8");
}

function par(original: string, traducao: string): Relatorio {
  return compararReadmes(
    { nome: original, conteudo: ler(original) },
    { nome: traducao, conteudo: ler(traducao) },
  );
}

function fixture(nome: string): string {
  return readFileSync(path.join(FIXTURES, nome), "utf8");
}

describe("defasagem dos READMEs — acha o que falta", () => {
  const pt = { nome: "pt.md", conteudo: fixture("pt.md") };
  const en = { nome: "en.md", conteudo: fixture("en.md") };

  it("aponta a SEÇÃO que só existe no original", () => {
    const r = compararReadmes(pt, en);
    const secoes = r.achados.filter((a) => a.tipo === "secao");

    expect(secoes).toHaveLength(1);
    expect(secoes[0]?.lado).toBe("traducao");
    expect(secoes[0]?.quantidade).toBe(1);
    // A contagem é o que se pode AFIRMAR. Nomear a seção pela posição foi
    // medido e erra (no par pt→es apontava "Agradecimentos" quando a que falta
    // é "Estrutura"), e apontar a seção errada ensina a ignorar o relatório.
    expect(secoes[0]?.detalhe).toContain("nível 3: 1 no original, 0 na tradução");
  });

  it("aponta o BLOCO de código que só existe no original", () => {
    const r = compararReadmes(pt, en);
    const blocos = r.achados.filter((a) => a.tipo === "bloco");

    expect(blocos).toHaveLength(1);
    expect(blocos[0]?.lado).toBe("traducao");
    expect(blocos[0]?.quantidade).toBe(1);
    // O comando é o que identifica o bloco: comentário é traduzido, comando não.
    expect(blocos[0]?.detalhe).toContain("SYSTEM_UPDATE_WINDOW");
  });

  it("na direção inversa, o lado do achado inverte junto", () => {
    const r = compararReadmes(en, pt);

    expect(r.achados.length).toBeGreaterThan(0);
    expect(r.achados.every((a) => a.lado === "original")).toBe(true);
  });

  it("par em dia não produz achado nenhum", () => {
    const r = compararReadmes(pt, pt);

    expect(r.achados).toEqual([]);
    expect(r.emDia).toBe(true);
  });

  it("estrutura divergente suspende o bloco em vez de apontar a seção errada", () => {
    // Caso medido no par pt→es: um H2 a menos faz todo ordinal seguinte
    // escorregar, e a comparação por posição acusa bloco de "Testes" dentro de
    // "Documentación". Aqui o `## Updating` sumiu inteiro — o relatório tem de
    // dizer que a estrutura divergiu e NÃO inventar achado de bloco.
    const original = {
      nome: "orig.md",
      conteudo:
        "# T\n\n## A\n\n```bash\num\n```\n\n## B\n\n```bash\ndois\n```\n\n## C\n\n```bash\ntres\n```\n",
    };
    const traducao = {
      nome: "trad.md",
      conteudo: "# T\n\n## A\n\n```bash\num\n```\n\n## C\n\n```bash\ntres\n```\n",
    };

    const r = compararReadmes(original, traducao);

    expect(r.blocosComparados).toBe(false);
    expect(r.achados.filter((a) => a.tipo === "bloco")).toEqual([]);
    expect(r.achados.filter((a) => a.tipo === "secao")).toHaveLength(1);
    expect(formatarRelatorio(r)).toContain("NÃO comparados");
  });

  it("o relatório é legível em pt-BR e nomeia as duas seções", () => {
    const texto = formatarRelatorio(compararReadmes(pt, en));

    expect(texto).toContain("Atualizar");
    expect(texto).toContain("Updating");
    expect(texto).toContain("SYSTEM_UPDATE_WINDOW");
  });
});

describe("defasagem dos READMEs — os READMEs de verdade", () => {
  it("a leitura não varre zero: README.md tem dezenas de seções e blocos", () => {
    // A mesma vacidade que o selo de tradução guarda: lista vazia devolveria
    // "nada falta" e seria indistinguível de um parser quebrado.
    const r = par("README.md", "README.en.md");

    expect(r.secoes.original).toBeGreaterThanOrEqual(30);
    expect(r.blocos.original).toBeGreaterThanOrEqual(10);
    expect(r.secoes.traducao).toBeGreaterThanOrEqual(30);
    expect(r.blocos.traducao).toBeGreaterThanOrEqual(10);
  });

  it("aplicado a si mesmo, o README não acusa defasagem", () => {
    const r = par("README.md", "README.md");

    expect(r.achados).toEqual([]);
    expect(r.emDia).toBe(true);
  });

  it("não inventa achado assimétrico: A→B e B→A são espelhos", () => {
    // A prova de falso positivo que NÃO congela a dívida: não importa quanta
    // defasagem exista hoje ou amanhã, o que o original deve à tradução tem de
    // ser exatamente o que a tradução deve ao original, com a mesma quantidade.
    // Um parser que só olhasse um lado, ou que contasse errado numa direção,
    // reprova aqui — e o teste continua verde quando alguém zera a dívida.
    const ida = par("README.md", "README.en.md");
    const volta = par("README.en.md", "README.md");

    // O lado entra na chave invertido na volta: o que a ida diz faltar na
    // tradução, a volta diz faltar no original. Não se afirma QUAL lado deve —
    // isso dependeria do README de hoje e travaria quem edita só um deles.
    const chave = (r: Relatorio, inverter: boolean) =>
      r.achados
        .map((a) => {
          const lado = inverter === (a.lado === "traducao") ? "original" : "traducao";
          return `${a.tipo}:${a.quantidade}:${lado}`;
        })
        .sort()
        .join("|");

    expect(chave(volta, true)).toBe(chave(ida, false));
  });

  it("TODO achado do par real aponta para uma seção que existe no arquivo", () => {
    const r = par("README.md", "README.en.md");
    const pt = ler("README.md");
    const en = ler("README.en.md");

    for (const a of r.achados) {
      // O nome é opcional (seção não se nomeia pela contagem); quando vem, tem
      // de existir no arquivo de onde ele diz que veio.
      if (a.secaoDoOriginal)
        expect(pt, `seção inventada: ${a.secaoDoOriginal}`).toContain(a.secaoDoOriginal);
      if (a.secaoDaTraducao)
        expect(en, `seção inventada: ${a.secaoDaTraducao}`).toContain(a.secaoDaTraducao);
      expect(a.detalhe.length).toBeGreaterThan(0);
    }
  });
});

describe("defasagem dos READMEs — o relatório nunca bloqueia por padrão", () => {
  const comDivida = compararReadmes(
    { nome: "pt.md", conteudo: fixture("pt.md") },
    { nome: "en.md", conteudo: fixture("en.md") },
  );

  it("com defasagem presente, o código de saída é 0", () => {
    expect(comDivida.emDia).toBe(false);
    expect(codigoDeSaida(comDivida, false)).toBe(0);
  });

  it("`--falhar` é opt-in: só então a defasagem vira código 1", () => {
    expect(codigoDeSaida(comDivida, true)).toBe(1);
  });

  it("par em dia sai 0 mesmo com `--falhar`", () => {
    const emDia = compararReadmes(
      { nome: "pt.md", conteudo: fixture("pt.md") },
      { nome: "pt.md", conteudo: fixture("pt.md") },
    );
    expect(codigoDeSaida(emDia, true)).toBe(0);
  });
});

describe("README drift CLI", () => {
  const pair = [
    "--original",
    "tests/fixtures/readmes/pt.md",
    "--traducao",
    "tests/fixtures/readmes/en.md",
  ];

  function run(...args: string[]) {
    return spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/defasagem-dos-readmes.ts", ...args],
      { cwd: RAIZ, encoding: "utf8" },
    );
  }

  it("reports drift without failing when pnpm forwards the leading separator", () => {
    const result = run("--", ...pair);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("SYSTEM_UPDATE_WINDOW");
    expect(result.stderr).toContain("código de saída 0");
  });

  it.each([
    { mode: "with", prefix: ["--"] },
    { mode: "without", prefix: [] },
  ])("reports the --falhar exit code $mode the separator", ({ prefix }) => {
    const result = run(...prefix, ...pair, "--falhar");
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("código de saída 1");
    expect(result.stderr).not.toContain("código de saída 0");
  });

  it("still rejects unknown options after the separator", () => {
    const result = run("--", "--unknown");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("argumento desconhecido: --unknown");
  });
});
