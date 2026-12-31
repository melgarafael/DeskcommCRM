import { readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";

/**
 * `recusaEmTexto` leva para a tela a mensagem do próprio `OnboardingError`
 * quando a recusa é de acesso (`forbidden`, `mfa_required`), e a tela da chave
 * da IA mostra esse texto por `t()`. Frase de recusa sem entrada no dicionário
 * sai em português para quem usa o sistema em espanhol ou inglês — e a main
 * mostrava traduzido o aviso que ela substituiu.
 *
 * Só os literais escritos em `_shared.ts` entram: mensagem que vem de
 * constante de outro módulo (o acesso permanente) não é desta cerca.
 */
const SHARED = join(process.cwd(), "app/actions/onboarding/_shared.ts");
const CODIGOS_QUE_VAO_PARA_A_TELA = new Set(["forbidden", "mfa_required"]);

function recusasLiterais(): string[] {
  const fonte = ts.createSourceFile(SHARED, readFileSync(SHARED, "utf8"), ts.ScriptTarget.Latest, true);
  const achadas: string[] = [];
  const visita = (no: ts.Node): void => {
    if (ts.isNewExpression(no) && ts.isIdentifier(no.expression) && no.expression.text === "OnboardingError") {
      const [codigo, mensagem] = no.arguments ?? [];
      if (
        codigo && ts.isStringLiteral(codigo) && CODIGOS_QUE_VAO_PARA_A_TELA.has(codigo.text) &&
        mensagem && ts.isStringLiteral(mensagem)
      ) {
        achadas.push(mensagem.text);
      }
    }
    ts.forEachChild(no, visita);
  };
  visita(fonte);
  return achadas;
}

describe("a recusa do onboarding que chega à tela tem tradução", () => {
  const recusas = recusasLiterais();

  it("a sonda acha as recusas de papel e de segundo fator", () => {
    expect(recusas).toContain("Só um administrador da empresa segue neste passo.");
    expect(recusas).toContain("Confirme a verificação em duas etapas.");
  });

  it.each(recusas)("%s", (frase) => {
    expect(traduzir(frase, "es"), "espanhol em lib/i18n/dicionario.ts").not.toBe(frase);
    expect(traduzir(frase, "en"), "inglês em lib/i18n/traducoes/en.json").not.toBe(frase);
  });
});
