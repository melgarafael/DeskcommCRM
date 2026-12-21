/**
 * O AGRADECIMENTO VAI UMA VEZ POR PESSOA, NUNCA PARA BOT NEM PARA O DONO, E O SORTEIO É REPRODUZÍVEL.
 *
 * A decisão de `scripts/agradecimento-no-merge.mjs` é exercitada aqui sem o GitHub;
 * a entrada e saída (`gh api`) só a primeira execução real prova. No fim, as
 * propriedades de segurança do workflow, lidas por conteúdo como em
 * `tests/unit/acolhida-nao-toca-no-fork.test.ts`.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  ANCORA,
  escolherCandidatos,
  grupoDoSorteio,
  jaAgradecido,
  mergeAnterior,
  textoDoAgradecimento,
} from "../../scripts/agradecimento-no-merge.mjs";

const pr = (numero: number, login: string, mergedAt: string, tipo = "User") => ({
  numero,
  login,
  tipo,
  mergedAt,
  titulo: `PR ${numero}`,
});

describe("quem recebe", () => {
  it("bot e dono nunca; de cada pessoa, só o merge mais antigo da janela", () => {
    const { candidatos, pulados } = escolherCandidatos(
      [
        pr(10, "dependabot[bot]", "2026-12-22T01:00:00Z", "Bot"),
        pr(11, "renovate", "2026-12-22T01:00:00Z", "Bot"),
        pr(12, "MelgaRafael", "2026-12-22T01:00:00Z"),
        pr(14, "ana", "2026-12-22T03:00:00Z"),
        pr(13, "Ana", "2026-12-22T02:00:00Z"),
        pr(15, "bia", "2026-12-22T02:00:00Z"),
      ],
      "melgarafael",
    );
    expect(candidatos.map((c) => c.numero).sort()).toEqual([13, 15]);
    expect(Object.fromEntries(pulados.map((p) => [p.pr.numero, p.motivo]))).toEqual({
      10: "bot",
      11: "bot",
      12: "dono do repositório",
      14: "não é o primeiro da pessoa: #13 antes",
    });
  });

  it("merge anterior desde o lançamento tira a vez — empate no segundo desempata pelo número", () => {
    const atual = pr(20, "ana", "2026-12-23T00:00:00Z");
    expect(mergeAnterior(atual, [atual])).toBeNull();
    expect(mergeAnterior(atual, [atual, pr(5, "ana", "2026-12-22T00:00:00Z")])?.numero).toBe(5);
    expect(mergeAnterior(atual, [atual, pr(19, "ana", "2026-12-23T00:00:00Z")])?.numero).toBe(19);
    expect(mergeAnterior(atual, [atual, pr(21, "ana", "2026-12-23T00:00:00Z")])).toBeNull();
  });

  it("a âncora de uma rodada anterior impede o segundo comentário", () => {
    const corpo = textoDoAgradecimento({ login: "ana", titulo: "x", grupo: "controle" });
    expect(jaAgradecido(["outro comentário", corpo])).toBe(true);
    expect(jaAgradecido(["<!-- triagem-de-pr:v1:pass=1 -->"])).toBe(false);
  });
});

describe("o sorteio", () => {
  it("é a paridade do último hex do sha256 do login em minúsculas, e o desligar manda a estrela a todos", () => {
    for (const login of ["ana", "Bia", "webtecnica", "samirhvbr", "x-y"]) {
      const ultimo = createHash("sha256").update(login.toLowerCase()).digest("hex").slice(-1);
      const esperado = parseInt(ultimo, 16) % 2 === 0 ? "estrela" : "controle";
      expect(grupoDoSorteio(login)).toBe(esperado);
      expect(grupoDoSorteio(login.toUpperCase())).toBe(esperado);
      expect(grupoDoSorteio(login, false)).toBe("estrela");
    }
  });
});

describe("o texto", () => {
  it("os dois grupos recebem o mesmo agradecimento; só o da estrela tem o pedido", () => {
    const com = textoDoAgradecimento({ login: "ana", titulo: "Corrige X", grupo: "estrela" });
    const sem = textoDoAgradecimento({ login: "ana", titulo: "Corrige X", grupo: "controle" });
    expect(com.startsWith(`${ANCORA} grupo=estrela -->`)).toBe(true);
    expect(sem.startsWith(`${ANCORA} grupo=controle -->`)).toBe(true);
    expect(com).toContain("**Star**");
    expect(sem).not.toMatch(/estrela|Star/);
    expect(com.replace(/\n\nUm pedido à parte[^\n]*/, "").replace("estrela", "controle")).toBe(sem);
    expect(com).toContain("CONTRIBUTING.md#pegando-uma-issue--o-protocolo");
  });

  it("o título do PR não menciona ninguém nem quebra o code span", () => {
    const t = textoDoAgradecimento({ login: "ana", titulo: "chama @org/time e `x`\nlinha", grupo: "controle" });
    expect(t).toContain("`` chama @org/time e `x` linha ``");
  });

  it("a porta para a próxima contribuição aponta para uma seção que existe", () => {
    expect(readFileSync(join(process.cwd(), "CONTRIBUTING.md"), "utf8")).toContain(
      "### Pegando uma issue — o protocolo",
    );
  });
});

describe("o workflow", () => {
  const linhas = readFileSync(join(process.cwd(), ".github/workflows/agradecimento.yml"), "utf8")
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("#"));
  const texto = linhas.join("\n");

  it("roda só por relógio ou à mão, só no repositório do dono, com o mínimo de permissão", () => {
    expect(texto).toMatch(/^on:\n {2}schedule:\n {4}- cron: "[^"]+"\n {2}workflow_dispatch:\n/m);
    expect(texto).not.toMatch(/pull_request/);
    expect(texto).toMatch(/^permissions:\n {2}contents: read\n {2}pull-requests: write\n\n/m);
    expect(texto).toContain("if: github.repository_owner == 'melgarafael'");
  });

  it("nenhum `${{ }}` em `run:` — os valores entram por `env:`", () => {
    const runs = linhas.filter((l) => /^\s+(?:- )?run:/.test(l));
    expect(runs).toEqual(["        run: node scripts/agradecimento-no-merge.mjs"]);
  });
});
