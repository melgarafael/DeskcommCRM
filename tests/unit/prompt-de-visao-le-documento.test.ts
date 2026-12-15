/**
 * O PROMPT DA VISÃO LÊ O DOCUMENTO (#6163).
 *
 * O prompt do worker era fixo e pedia "1-2 frases" para qualquer imagem. Uma
 * descrição de duas frases nunca carrega os 11 dígitos de um CPF, então a foto
 * de RG/CNH chegava ao agente como "foto de documento" e nada mais — e o
 * atendente (ou o agente) pedia tudo de novo.
 *
 * Aqui se mede o TEXTO do prompt e o fato de ele morar num módulo só (o worker
 * deixa de ter o literal solto no meio da chamada). O que um provedor real
 * transcreve de uma foto nítida NÃO se prova por teste unitário: isso é
 * acurácia de OCR/visão, e fica declarado no PR como não medido.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PROMPT_DA_VISAO } from "@/lib/messaging/media/prompt-de-visao";

const RAIZ = join(__dirname, "..", "..");
const WORKER = readFileSync(
  join(RAIZ, "workers", "media-derive-worker.ts"),
  "utf8",
);

describe("prompt-de-visao-le-documento", () => {
  it("o prompt pede os campos do documento", () => {
    // o documento é nomeado, e o que o agente precisa dele também.
    expect(PROMPT_DA_VISAO).toMatch(/documento/i);
    expect(PROMPT_DA_VISAO).toMatch(/nome/i);
    expect(PROMPT_DA_VISAO).toMatch(/n[úu]mero/i);
    expect(PROMPT_DA_VISAO).toMatch(/data/i);
    expect(PROMPT_DA_VISAO).toMatch(/CPF/i);
    // e manda transcrever, não resumir.
    expect(PROMPT_DA_VISAO).toMatch(/transcrev/i);
    // o limite de 1-2 frases não vale mais para documento.
    expect(PROMPT_DA_VISAO).not.toMatch(/1-2 frases|1 a 2 frases/);
  });

  it("campo ilegivel fica vazio: o prompt proibe deduzir", () => {
    expect(PROMPT_DA_VISAO).toMatch(/ileg[íi]vel|n[ãa]o aparece/i);
    expect(PROMPT_DA_VISAO).toMatch(/n[ãa]o (invent|deduz|chut|complete)/i);
  });

  it("imagem que nao e documento continua com descricao curta", () => {
    expect(PROMPT_DA_VISAO).toMatch(/n[ãa]o for um documento/i);
  });

  it("cerca de fonte: o worker usa o prompt do modulo, sem literal solto", () => {
    expect(WORKER).toContain("@/lib/messaging/media/prompt-de-visao");
    expect(WORKER).toContain("PROMPT_DA_VISAO");
    expect(WORKER).not.toContain(
      "Descreva objetivamente esta imagem em 1-2 frases",
    );
  });
});
