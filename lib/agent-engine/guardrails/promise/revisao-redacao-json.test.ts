import { describe, expect, it } from "vitest";
import { redigirDadosJson, scrubMessage } from "@/lib/sentry/scrub";
import { pacoteFactualDaRevisao } from "./contrato-contexto";

const contato = "contato@example.invalid";
const texto = `Linha inicial\n${contato}\t${contato}\r${contato}`;
describe("formato do contexto quando é necessário ocultar um e-mail", () => {
  it("reproduz o erro anterior e conserva as quebras sem divulgar dados", () => {
    const dados = { texto, [contato]: [contato, 7, false, null] };
    expect(() => JSON.parse(scrubMessage(JSON.stringify(dados)))).toThrow(SyntaxError);
    expect(redigirDadosJson(dados)).toEqual({
      texto: "Linha inicial\n[EMAIL]\t[EMAIL]\r[EMAIL]",
      "[EMAIL]": ["[EMAIL]", 7, false, null],
    });
  });

  it("mantém parseável o pacote entregue à revisão", () => {
    const pacote = pacoteFactualDaRevisao({ candidate: texto });
    expect(JSON.stringify(pacote)).toContain("[EMAIL]");
    expect(JSON.stringify(pacote)).not.toContain(contato);
  });
});
