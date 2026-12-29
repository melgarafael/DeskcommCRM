// @vitest-environment node
/**
 * Prova cruzada com o ASSINADOR REAL (desenho: C14).
 *
 * Os outros testes assinam com `node:crypto` aqui mesmo — provam o verificador
 * contra ele próprio. O par de `__fixtures__/` saiu do kit de assinatura, que
 * mora FORA deste repositório: um arquivo assinado por ele com uma chave
 * descartável (id `LOCAL`, a privada já apagada) e a pública correspondente.
 * Este arquivo prova que o que o assinador de verdade grava é o que o
 * verificador de verdade aceita: o prefixo de domínio, o base64 da assinatura e
 * a string `conteudo` byte a byte.
 *
 * `AGORA` é fixo, dentro da validade do exemplo: os recados dele vencem, e um
 * teste que lesse o relógio passaria a falhar sozinho.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { verificarArquivo, type ContextoDaVerificacao } from "./assinatura";
import type { ChaveDeRecados } from "./chaves";
import { recadosVisiveis } from "./exibicao";

const PASTA = path.join(process.cwd(), "lib/recados/__fixtures__");
const ASSINADO = JSON.parse(readFileSync(path.join(PASTA, "assinado-de-teste.json"), "utf8")) as {
  assinaturas: Array<{ chave: string; assinatura: string }>;
  conteudo: string;
};
// O kit entrega a pública já como a linha que entra em `chaves.ts`.
const linha = /id: "([A-Z0-9]{1,8})", papel: "(uso|reserva)", spki: "([A-Za-z0-9+/=]+)"/.exec(
  readFileSync(path.join(PASTA, "chave-publica-de-teste.txt"), "utf8"),
);
if (!linha) throw new Error("chave-publica-de-teste.txt não tem a linha { id, papel, spki }");
const CHAVE: ChaveDeRecados = { id: linha[1]!, papel: linha[2] as ChaveDeRecados["papel"], spki: linha[3]! };

const AGORA = Date.parse("2026-12-23T12:00:00Z");
const ctx = (chaves: readonly ChaveDeRecados[]): ContextoDaVerificacao => ({
  chaves,
  revogadas: new Set(),
  pisos: new Map(),
  agora: AGORA,
});

/** Troca UM caractere, mantendo o tamanho e o alfabeto (letra por outra letra). */
function comUmByteTrocado(texto: string, posicao: number): string {
  const atual = texto[posicao];
  if (atual === undefined || !/[A-Za-z]/.test(atual)) throw new Error(`a posição ${posicao} não é uma letra`);
  return texto.slice(0, posicao) + (atual === "x" ? "y" : "x") + texto.slice(posicao + 1);
}

describe("o arquivo do assinador real", () => {
  it("é a chave de teste do kit: id LOCAL, de uso — o mesmo id que a chave do `.env` recebe", () => {
    expect(CHAVE).toMatchObject({ id: "LOCAL", papel: "uso" });
    expect(ASSINADO.assinaturas.map((a) => a.chave)).toEqual(["LOCAL"]);
  });

  it("com a chave de teste → aceito, com os dois recados e nenhum descartado", () => {
    const r = verificarArquivo(ASSINADO, ctx([CHAVE]));
    if (r.situacao !== "aceito") throw new Error(`esperava aceito, veio ${r.situacao}`);
    expect(r.arquivo.recados.map((x) => [x.id, x.tipo])).toEqual([
      ["exemplo-versao-corrige-audio", "aviso"],
      ["exemplo-oportunidade-sem-botao", "oportunidade"],
    ]);
    expect(r.arquivo.descartados).toBe(0);
    expect(r.conteudoNovo).toBe(true);
    expect(r.pisos.get("LOCAL")).toBe(Date.parse(r.arquivo.emitidoEm));
    // E o que foi aceito está dentro da validade em `AGORA`: é o que a tela mostraria.
    expect(
      recadosVisiveis(r.arquivo.recados, { agora: AGORA, aviso: true, oportunidade: true, marcas: {} }),
    ).toHaveLength(2);
  });

  it("1 byte trocado no conteúdo → recusado", () => {
    const posicao = ASSINADO.conteudo.indexOf("Exemplo");
    expect(posicao).toBeGreaterThan(0);
    const adulterado = { ...ASSINADO, conteudo: comUmByteTrocado(ASSINADO.conteudo, posicao + 1) };
    expect(adulterado.conteudo).toHaveLength(ASSINADO.conteudo.length);
    expect(verificarArquivo(adulterado, ctx([CHAVE]))).toEqual({ situacao: "recusado" });
  });

  it("1 byte trocado na assinatura → recusado", () => {
    const [original] = ASSINADO.assinaturas;
    const adulterado = {
      ...ASSINADO,
      assinaturas: [{ chave: "LOCAL", assinatura: comUmByteTrocado(original!.assinatura, 1) }],
    };
    expect(verificarArquivo(adulterado, ctx([CHAVE]))).toEqual({ situacao: "recusado" });
  });

  it("sem a chave (esta imagem não a conhece) → não é aceito: `atualize`, e nada é lido", () => {
    expect(verificarArquivo(ASSINADO, ctx([]))).toEqual({ situacao: "atualize" });
  });

  it("outra chave sob o mesmo id → recusado", () => {
    // A SPKI de outra chave Ed25519 qualquer: a do kit com o último byte da chave trocado.
    const bytes = Buffer.from(CHAVE.spki, "base64");
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0x01;
    const outra: ChaveDeRecados = { ...CHAVE, spki: bytes.toString("base64") };
    expect(verificarArquivo(ASSINADO, ctx([outra]))).toEqual({ situacao: "recusado" });
  });
});
