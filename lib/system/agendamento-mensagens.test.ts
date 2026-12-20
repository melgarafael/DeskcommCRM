import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";

import {
  MENSAGEM_ATUALIZACAO_EM_ANDAMENTO,
  MENSAGENS_DO_AGENDAMENTO,
} from "./agendamento-mensagens";

const ler = (idioma: string) =>
  JSON.parse(readFileSync(`lib/i18n/traducoes/${idioma}.json`, "utf8")) as Record<string, string>;

describe("mensagens que o servidor devolve ao painel do agendamento", () => {
  const en = ler("en");
  const fr = ler("fr");

  it("a lista cobre as frases de 409 e 422 e a constante compartilhada do 'em andamento'", () => {
    expect(MENSAGENS_DO_AGENDAMENTO).toContain(MENSAGEM_ATUALIZACAO_EM_ANDAMENTO);
    expect(MENSAGEM_ATUALIZACAO_EM_ANDAMENTO).toBe("Já existe uma atualização em andamento.");
    expect(new Set(MENSAGENS_DO_AGENDAMENTO).size).toBe(MENSAGENS_DO_AGENDAMENTO.length);
  });

  it.each(MENSAGENS_DO_AGENDAMENTO.map((m) => [m]))("tem es, en e fr: %s", (mensagem) => {
    expect(DICIONARIO[mensagem]?.es, `es: ${mensagem}`).toBeTruthy();
    expect(en[mensagem], `en: ${mensagem}`).toBeTruthy();
    expect(fr[mensagem], `fr: ${mensagem}`).toBeTruthy();
  });
});
