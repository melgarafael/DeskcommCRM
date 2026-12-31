import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { NAV_DESTINATIONS } from "@/lib/navigation/registry";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { REGISTRO_DE_IDIOMAS } from "@/lib/i18n/registro";
import {
  COBERTURA_MINIMA_DAS_TELAS_PRINCIPAIS,
  FRASES_MINIMAS_ESPERADAS,
  TELAS_PRINCIPAIS,
  avaliarCoberturaDasTelasPrincipais,
  coberturaDoIdioma,
  idiomasQueNaoAtendem,
  type CoberturaDeTelasPrincipais,
} from "@/lib/i18n/telas-principais";

import { coberturaDoCatalogo, medirFrasesDasTelasPrincipais } from "./helpers/regua-de-telas-principais";

/**
 * A RÉGUA DE `telas_principais` — o nível que faz um idioma aparecer sem
 * cobrar a tradução de toda frase do produto.
 *
 * ─── O que estava errado ───────────────────────────────────────────────────
 *
 * O registro (`lib/i18n/registro.ts`) tem três níveis, e `telas_principais`
 * aparecia para quem usa desde a fatia 1. Só que a régua dele "ainda não
 * existia", e o teste anterior a este arquivo REPROVAVA qualquer idioma que
 * declarasse o nível. O efeito prático: o único caminho para um idioma novo
 * aparecer era `completo`, que cobra aquele idioma em todo PR que acrescentar
 * uma frase em português — o contrário da decisão do dono (doc de decisão 18,
 * Decisão 2 b: do terceiro idioma em diante, frase sem tradução cai no
 * português e não reprova ninguém).
 *
 * ─── O que este arquivo faz ────────────────────────────────────────────────
 *
 * Mede as telas principais, e aprova quem atende a régua em vez de reprovar
 * quem declara o nível. As duas caras estão aqui, com idioma FICTÍCIO, além da
 * promoção real do inglês, porque uma régua que só é exercitada no dia em que
 * alguém a usa é uma régua não testada:
 *
 *   1. um idioma fictício que ATENDE passa (é o que o nível promete);
 *   2. um idioma fictício que NÃO atende é recusado, com o número do que falta.
 *
 * ─── O que este arquivo NÃO faz ────────────────────────────────────────────
 *
 * Não traduz nada. O catálogo é lido como dado pelo teste; o caminho de render
 * importa o catálogo somente em `lib/i18n/catalogos.ts`.
 */

const RAIZ = join(__dirname, "..", "..");

/** O catálogo de um idioma, lido como dado — nunca importado (ver o cabeçalho). */
function catalogo(codigo: string): Record<string, string> {
  return JSON.parse(readFileSync(join(RAIZ, "lib", "i18n", "traducoes", `${codigo}.json`), "utf8")) as Record<
    string,
    string
  >;
}

/**
 * A medição é feita UMA vez e compartilhada: o fecho de imports das 16 rotas
 * custa uma varredura do AST do produto inteiro, e repetir por caso triplicaria
 * o tempo do gate sem medir nada de novo.
 */
const MEDICAO = medirFrasesDasTelasPrincipais(TELAS_PRINCIPAIS.map((tela) => tela.href));

/**
 * A cobertura de um idioma, como o gate a mede.
 *
 * A língua-chave do produto é `traduzidas = total` por CONSTRUÇÃO: a chave do
 * dicionário É o texto, e é por isso que `lib/i18n/traducoes/pt-BR.json` não
 * existe. Sem esta linha, o `readFileSync` do catálogo estouraria com ENOENT.
 */
function medir(codigo: string): CoberturaDeTelasPrincipais {
  const total = MEDICAO.frases.size;
  if (codigo === IDIOMA_PADRAO) return { traduzidas: total, total };
  return coberturaDoCatalogo(catalogo(codigo), MEDICAO.frases);
}

/** Um catálogo FICTÍCIO com as `n` primeiras frases das telas principais. */
function catalogoFicticio(proporcao: number): Record<string, string> {
  const todas = [...MEDICAO.frases];
  const quantas = Math.round(todas.length * proporcao);
  return Object.fromEntries(todas.slice(0, quantas).map((frase, i) => [frase, `xx-${i}`]));
}

describe("a régua de telas principais vem do registro de navegação", () => {
  it("são os destinos do menu lateral — derivados, não digitados", () => {
    // A lista tem de ser EXATAMENTE o filtro do registro. Se alguém a escrever
    // à mão, uma tela nova no menu deixa de entrar na régua em silêncio e o
    // idioma passa a aparecer com a tela principal pela metade.
    const doMenu = NAV_DESTINATIONS.filter((destino) => destino.sidebar === true).map((destino) => ({
      href: destino.href,
      label: destino.label,
    }));
    expect(TELAS_PRINCIPAIS).toEqual(doMenu);
  });

  it("toda tela da régua tem uma pasta de rota de verdade", () => {
    const semPasta = TELAS_PRINCIPAIS.filter((tela) => {
      try {
        readFileSync(join(RAIZ, `app${tela.href}`, "page.tsx"), "utf8");
        return false;
      } catch {
        return true;
      }
    });
    expect(semPasta.map((tela) => tela.href), "rota da régua sem `page.tsx` em app/").toEqual([]);
  });

  it("a régua não está vazia — 8 telas é o piso que separa menu de lista paralela", () => {
    expect(TELAS_PRINCIPAIS.length).toBeGreaterThanOrEqual(8);
  });
});

describe("a medição alcança as telas, não só a pasta da rota", () => {
  it("achou frases de verdade — varredura vazia aprovaria todo mundo", () => {
    expect(MEDICAO.frases.size).toBeGreaterThanOrEqual(FRASES_MINIMAS_ESPERADAS);
    expect(MEDICAO.arquivosVarridos).toBeGreaterThan(100);
  });

  it("cada tela da régua contribui com frases", () => {
    const mudas = [...MEDICAO.porTela.entries()].filter(([, medida]) => medida.frases === 0);
    expect(mudas.map(([href]) => href)).toEqual([]);
  });

  it("o Inbox mede o Inbox, e não as duas frases do page.tsx", () => {
    // Controle positivo do fecho de imports: a pasta `app/app/inbox` tem duas
    // chaves próprias (o Inbox inteiro mora em `@/components/inbox/InboxLayout`).
    // Uma medição que devolvesse 2 aqui estaria medindo a casca, e a régua
    // inteira passaria a ser cumprível com uma tela traduzida.
    const inbox = MEDICAO.porTela.get("/app/inbox");
    expect(inbox, "o Inbox saiu do menu lateral — a régua mudou de assunto").toBeTruthy();
    expect(inbox?.frases ?? 0).toBeGreaterThan(100);
    expect(inbox?.arquivos ?? 0).toBeGreaterThan(50);
  });
});

describe("as duas caras, com idioma fictício", () => {
  it("um idioma que ATENDE é aceito — é o que o nível promete", () => {
    const ficticio = { codigo: "xx-atende", nivel: "telas_principais" as const };
    const cobertura = coberturaDoCatalogo(catalogoFicticio(0.8), MEDICAO.frases);
    const veredito = avaliarCoberturaDasTelasPrincipais(cobertura);

    expect(cobertura.traduzidas / cobertura.total).toBeGreaterThanOrEqual(
      COBERTURA_MINIMA_DAS_TELAS_PRINCIPAIS,
    );
    expect(veredito.atende).toBe(true);
    expect(veredito.faltam).toBe(0);
    expect(idiomasQueNaoAtendem([ficticio], () => cobertura)).toEqual([]);
  });

  it("um idioma que NÃO atende é recusado, com o número do que falta", () => {
    const ficticio = { codigo: "xx-pela-metade", nivel: "telas_principais" as const };
    const cobertura = coberturaDoCatalogo(catalogoFicticio(0.5), MEDICAO.frases);
    const veredito = avaliarCoberturaDasTelasPrincipais(cobertura);

    expect(veredito.atende).toBe(false);
    // "faltam" é a distância até o PISO, não a porcentagem que falta: é o que a
    // mensagem de falha precisa dizer para quem for traduzir.
    expect(veredito.faltam).toBeGreaterThan(0);
    expect(idiomasQueNaoAtendem([ficticio], () => cobertura).map((linha) => linha.codigo)).toEqual([
      "xx-pela-metade",
    ]);
  });

  it("medição vazia REPROVA em vez de passar — zero de zero não é cobertura", () => {
    // Esta é a sabotagem que o PR prova: esvaziar a lista de telas zera a
    // medição, e uma régua que dividisse 0/0 aprovaria todos os idiomas.
    expect(() => avaliarCoberturaDasTelasPrincipais({ traduzidas: 0, total: 0 })).toThrow(/medição vazia/);
  });
});

describe("os idiomas de verdade", () => {
  it("só quem declara `telas_principais` é cobrado pela régua", () => {
    const recusados = idiomasQueNaoAtendem(REGISTRO_DE_IDIOMAS, (codigo) =>
      coberturaDoIdioma(codigo, medir),
    );
    expect(
      recusados.map((linha) => linha.codigo),
      "estes idiomas declaram `telas_principais` sem atender a régua: complete as telas principais " +
        "ou reverta a promoção",
    ).toEqual([]);
  });

  it("a VARIANTE é medida pela base — o catálogo dela só tem as diferenças", () => {
    // A prova de que a conta da régua mudou de fato: o arquivo do `pt-PT` sozinho
    // fica ABAIXO do limiar (é um dicionário de diferenças, não uma tradução) e,
    // medido pela base declarada em `varianteDe`, atende. Se a régua voltasse a
    // medir o arquivo, a primeira asserção continuaria verde e a segunda não.
    const soOArquivo = coberturaDoCatalogo(catalogo("pt-PT"), MEDICAO.frases);
    expect(soOArquivo.traduzidas / soOArquivo.total).toBeLessThan(
      COBERTURA_MINIMA_DAS_TELAS_PRINCIPAIS,
    );

    const pelaBase = coberturaDoIdioma("pt-PT", medir);
    expect(pelaBase).toEqual(medir("pt-BR"));
    expect(avaliarCoberturaDasTelasPrincipais(pelaBase).atende).toBe(true);
  });

  it("variante de base INCOMPLETA é recusada — não herda promessa que a base não cumpre", () => {
    // Idiomas fictícios: esta recusa não existe no registro de hoje, e um caminho
    // que só roda no dia do erro é um caminho não testado.
    const registro = [
      { codigo: "xx-base", nivel: "telas_principais" as const },
      { codigo: "xx-filha", nivel: "telas_principais" as const, varianteDe: "xx-base" },
    ];
    expect(() => coberturaDoIdioma("xx-filha", () => ({ traduzidas: 10, total: 10 }), registro)).toThrow(
      /não a cumpre/,
    );
  });

  it("variante que aponta para uma base ausente é recusada", () => {
    const registro = [
      { codigo: "xx-orfa", nivel: "telas_principais" as const, varianteDe: "xx-nao-existe" },
    ];
    expect(() => coberturaDoIdioma("xx-orfa", () => ({ traduzidas: 10, total: 10 }), registro)).toThrow(
      /não está no registro/,
    );
  });

  it("o nível `completo` continua sem régua nenhuma — o espanhol não afrouxa", () => {
    // Esta fatia não toca o `completo`: o espanhol continua cobrando TODA frase
    // de tela em `tests/unit/i18n-espanhol-cobre-a-tela.test.ts`. Um idioma
    // `completo` que estivesse abaixo de 2/3 aqui não é problema DESTA régua.
    const completos = REGISTRO_DE_IDIOMAS.filter((idioma) => idioma.nivel === "completo");
    expect(completos.map((idioma) => idioma.codigo)).toEqual(["pt-BR", "es"]);
  });
});
