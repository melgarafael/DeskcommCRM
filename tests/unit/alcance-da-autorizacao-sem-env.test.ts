/**
 * A tela de Conversões é "use client". Se um import de VALOR dela alcança
 * `lib/env.ts`, a validação de env do servidor roda no navegador e a página
 * inteira cai com "Variáveis de ambiente inválidas" (#5936, medido pela tela).
 *
 * Lê o grafo de imports estáticos de valor (`import type` não entra no bundle;
 * arquivo "use server" é fronteira: o cliente recebe só a referência da ação).
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = resolve(__dirname, "../..");
const ENV = join(RAIZ, "lib/env.ts");
const IMPORT =
  /(?:^|\n)\s*(?:import|export)\s+([^;]*?)\s*from\s*["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']/g;

function resolver(de: string, especificador: string): string | null {
  let base: string;
  if (especificador.startsWith("@/")) base = join(RAIZ, especificador.slice(2));
  else if (especificador.startsWith(".")) base = resolve(dirname(de), especificador);
  else return null;
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const ext of [".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    if (existsSync(base + ext)) return base + ext;
  }
  return null;
}

function importsDeValor(arquivo: string): string[] {
  const fonte = readFileSync(arquivo, "utf8");
  const saida: string[] = [];
  for (const m of fonte.matchAll(IMPORT)) {
    if (m[3]) {
      saida.push(m[3]);
      continue;
    }
    const clausula = (m[1] ?? "").trim();
    if (/^type\b/.test(clausula)) continue;
    const chaves = /^\{([\s\S]*)\}$/.exec(clausula);
    const nomes = chaves?.[1]?.split(",").map((s) => s.trim()).filter(Boolean);
    if (nomes?.every((n) => n.startsWith("type "))) continue;
    saida.push(m[2] ?? "");
  }
  return saida;
}

/** O caminho até `lib/env.ts`, ou `null` se não alcança. */
function caminhoAteEnv(entrada: string): string[] | null {
  const inicio = join(RAIZ, entrada);
  const veioDe = new Map<string, string | null>([[inicio, null]]);
  const fila = [inicio];
  while (fila.length) {
    const atual = fila.shift() as string;
    if (atual === ENV) {
      const caminho: string[] = [];
      for (let x: string | null | undefined = atual; x; x = veioDe.get(x)) {
        caminho.unshift(relative(RAIZ, x));
      }
      return caminho;
    }
    if (atual !== inicio && /^\s*["']use server["']/.test(readFileSync(atual, "utf8"))) continue;
    for (const esp of importsDeValor(atual)) {
      const prox = resolver(atual, esp);
      if (prox && !veioDe.has(prox)) {
        veioDe.set(prox, atual);
        fila.push(prox);
      }
    }
  }
  return null;
}

describe("o que a tela de Conversões importa não alcança lib/env", () => {
  it("controle: a sonda enxerga a cadeia do módulo de servidor", () => {
    expect(caminhoAteEnv("lib/plataformas-de-anuncio/google/api-google-ads.ts")).toContain(
      "lib/env.ts",
    );
  });

  it.each([
    "lib/plataformas-de-anuncio/google/alcance-da-autorizacao.ts",
    "app/app/settings/conversoes/_regrasGoogle.tsx",
  ])("%s", (entrada) => {
    expect(caminhoAteEnv(entrada)).toBeNull();
  });
});

// #6681: o formulário da comissão de indicação importava a leitura do banco
// (`percentual-de-comissao.ts` → `lib/instalacao/config.ts` → `lib/env.ts`) e a
// aba Indicações de /admin/cobranca caía em "Algo deu errado" em todo idioma,
// medido pela tela. A faixa e o padrão moram no módulo puro.
describe("o que o formulário da comissão de indicação importa não alcança lib/env", () => {
  it("controle: a sonda enxerga a cadeia da leitura do banco", () => {
    expect(caminhoAteEnv("lib/cobranca/percentual-de-comissao.ts")).toContain("lib/env.ts");
  });

  it.each([
    "lib/cobranca/faixa-da-comissao.ts",
    "app/admin/(protected)/cobranca/_percentual-de-comissao.tsx",
  ])("%s", (entrada) => {
    expect(caminhoAteEnv(entrada)).toBeNull();
  });
});
