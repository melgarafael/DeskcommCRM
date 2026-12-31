/**
 * A MESMA FRASE EM DOIS DICIONÁRIOS: O ÚLTIMO ESPALHADO SUBSTITUI O OUTRO INTEIRO.
 *
 * `dicionario.ts` junta os arquivos com `...TEXTOS_X`. Se o segundo só tem espanhol, o inglês do
 * primeiro some, e a tela que já existia passa a aparecer em português sem erro nenhum.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";
import { TEXTOS_TRABALHADORES } from "@/lib/i18n/trabalhadores";

type Textos = Record<string, unknown>;

const fonte = readFileSync("lib/i18n/dicionario.ts", "utf8");

async function dicionarios(): Promise<[string, Textos][]> {
  const nomes = [...fonte.matchAll(/^ {2}\.\.\.(TEXTOS_\w+),$/gm)].map((m) => m[1] ?? "");
  return Promise.all(
    nomes.map(async (nome): Promise<[string, Textos]> => {
      const arquivo = new RegExp(`import \\{ ${nome} \\} from "\\./([^"]+)"`).exec(fonte)?.[1];
      const modulo = (await import(/* @vite-ignore */ resolve(`lib/i18n/${arquivo}.ts`))) as Record<string, Textos>;
      return [nome, modulo[nome] ?? {}];
    }),
  );
}

function repetidas(todos: [string, Textos][]): string[] {
  const dono = new Map<string, string>();
  const achadas: string[] = [];
  for (const [nome, textos] of todos) {
    for (const chave of Object.keys(textos)) {
      const outro = dono.get(chave);
      if (outro) achadas.push(`"${chave}" em ${outro} e ${nome}`);
      else dono.set(chave, nome);
    }
  }
  return achadas;
}

describe("chave repetida entre os dicionários", () => {
  it("nenhuma: use a que já existe, ou escreva uma frase própria se o sentido for outro", async () => {
    const todos = await dicionarios();
    expect(todos.length).toBe([...fonte.matchAll(/^import \{ TEXTOS_/gm)].length);
    expect(todos.filter(([, textos]) => Object.keys(textos).length === 0).map(([nome]) => nome)).toEqual([]);
    expect(repetidas(todos)).toEqual([]);
  });

  it("a repetição é vista quando existe (controle)", () => {
    expect(repetidas([["A", { x: 1 }], ["B", { y: 1, x: 2 }]])).toEqual(['"x" em A e B']);
  });

  it("nenhuma frase dos trabalhadores repete outra do sistema, nem as do corpo do dicionário", () => {
    // Quem repete deixa de ser o objeto que está no dicionário montado.
    const perdidas = Object.entries(TEXTOS_TRABALHADORES).filter(([chave, texto]) => DICIONARIO[chave] !== texto);
    expect(perdidas.map(([chave]) => chave)).toEqual([]);
  });

  it("as telas de pagamentos continuam em inglês", () => {
    expect(DICIONARIO["Ver todas"]).toEqual({ es: "Ver todos", en: "See all" });
    expect(DICIONARIO["Conta conectada."]?.en).toBe("Account connected.");
  });
});
