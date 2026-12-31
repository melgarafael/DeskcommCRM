import { readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { entradaDoCatalogo } from "@/lib/i18n/catalogos";
import { traduzir } from "@/lib/i18n/dicionario";

/**
 * #6246 — com a interface em inglês, a explicação do modo "Só os seus" na tela
 * Configurações › Distribuição de atendimento caía no português.
 *
 * O texto em português mudou no #4381, mas o `en.json` continuou só com a
 * versão antiga como chave. O teste lê o texto DIRETO do componente, para a
 * chave do catálogo não voltar a divergir do que a tela realmente mostra.
 */

const RAIZ = join(__dirname, "..", "..");
const FORMULARIO = join(RAIZ, "app", "app", "settings", "atendimento", "_form.tsx");

/** O texto estático de uma expressão `"a" + "b" + ...`, ou `null`. */
function textoEstatico(expr: ts.Expression): string | null {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  if (ts.isParenthesizedExpression(expr)) return textoEstatico(expr.expression);
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const esquerda = textoEstatico(expr.left);
    const direita = textoEstatico(expr.right);
    return esquerda !== null && direita !== null ? esquerda + direita : null;
  }
  return null;
}

/** Propriedade pelo nome dentro de um objeto literal. */
function propriedade(objeto: ts.ObjectLiteralExpression, nome: string): ts.Expression | null {
  for (const prop of objeto.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === nome) {
      return prop.initializer;
    }
  }
  return null;
}

/** O `VISIBILIDADE_COPY.own.corpo` tal como está escrito no componente. */
function corpoDoModoOwn(): string | null {
  const fonte = ts.createSourceFile(
    FORMULARIO,
    readFileSync(FORMULARIO, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  let corpo: string | null = null;
  const visita = (no: ts.Node): void => {
    if (
      ts.isVariableDeclaration(no) &&
      ts.isIdentifier(no.name) &&
      no.name.text === "VISIBILIDADE_COPY" &&
      no.initializer &&
      ts.isObjectLiteralExpression(no.initializer)
    ) {
      const own = propriedade(no.initializer, "own");
      if (own && ts.isObjectLiteralExpression(own)) {
        const expr = propriedade(own, "corpo");
        if (expr) corpo = textoEstatico(expr);
      }
    }
    ts.forEachChild(no, visita);
  };
  visita(fonte);
  return corpo;
}

const TEXTO_ATUAL_ESPERADO =
  "O atendente vê apenas as conversas e os negócios direcionados a ele — nem a fila. " +
  "Contatos, empresas e pessoas continuam visíveis para a empresa toda; com a opção abaixo ligada, " +
  "a lista de Contatos esconde as fichas que já são de outro vendedor. Combine com o rodízio: sem " +
  "alguém distribuindo, ninguém recebe nada e as telas ficam vazias.";

const TRADUCAO_EM_INGLES =
  "The agent sees only the conversations and deals routed to them — not even the queue. " +
  "Contacts, companies and people remain visible to the whole company; with the option below turned on, " +
  "the Contacts list hides records that already belong to another salesperson. Combine with rotation: " +
  "without someone distributing, no one receives anything and the screens stay empty.";

const CHAVE_ANTIGA_ERRADA =
  "O atendente vê apenas as conversas e os negócios direcionados a ele — nem a fila. " +
  "Contatos, empresas e pessoas continuam visíveis para a empresa toda: a lista de " +
  "Contatos não é recortada por este modo. Combine com o rodízio: sem alguém distribuindo, " +
  "ninguém recebe nada e as telas ficam vazias.";

describe("#6246 — explicação do modo 'Só os seus' em inglês", () => {
  it("a chave do catálogo é exatamente o texto atual do componente", () => {
    expect(corpoDoModoOwn()).toBe(TEXTO_ATUAL_ESPERADO);
  });

  it("o en.json tem a tradução em inglês para a chave do componente", () => {
    const chave = corpoDoModoOwn();
    expect(chave).not.toBeNull();
    expect(
      entradaDoCatalogo("en", chave!),
      "falta a linha do modo 'Só os seus' no lib/i18n/traducoes/en.json",
    ).toBe(TRADUCAO_EM_INGLES);
    expect(traduzir(chave!, "en")).toBe(TRADUCAO_EM_INGLES);
  });

  it("a chave antiga, que dizia o contrário do comportamento atual, saiu do en.json", () => {
    expect(entradaDoCatalogo("en", CHAVE_ANTIGA_ERRADA)).toBeUndefined();
  });
});
