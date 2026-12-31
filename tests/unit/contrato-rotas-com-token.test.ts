// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = process.cwd();
const API_V1 = path.join(RAIZ, "app", "api", "v1");
const DOC = path.join(RAIZ, "docs", "api", "rotas-com-token.md");

function listarRotasComAuthDual(dir: string): string[] {
  const rotas: string[] = [];
  for (const entrada of readdirSync(dir, { withFileTypes: true })) {
    const completo = path.join(dir, entrada.name);
    if (entrada.isDirectory()) {
      rotas.push(...listarRotasComAuthDual(completo));
      continue;
    }
    if (entrada.name !== "route.ts") continue;
    const conteudo = readFileSync(completo, "utf8");
    if (!/\bresolveAuthDual\s*\(/.test(conteudo)) continue;
    const relativo = path.relative(API_V1, completo).replace(/\\/g, "/");
    const rota = relativo === "route.ts" ? "/api/v1" : `/api/v1/${relativo.slice(0, -"/route.ts".length)}`;
    rotas.push(rota);
  }
  return rotas.sort();
}

function listarRotasNoContrato(): string[] {
  const doc = readFileSync(DOC, "utf8");
  const inicio = doc.indexOf("## Inventário completo");
  expect(inicio, "seção Inventário completo ausente em docs/api/rotas-com-token.md").toBeGreaterThan(-1);
  const tabela = doc.slice(inicio);
  const rotas: string[] = [];
  for (const match of tabela.matchAll(/^\|\s*`(\/api\/v1[^`]*)`\s*\|/gm)) {
    rotas.push(match[1]!);
  }
  return rotas.sort();
}

describe("contrato das rotas REST com token (#6654)", () => {
  it("toda rota com resolveAuthDual está listada em docs/api/rotas-com-token.md", () => {
    const doCodigo = listarRotasComAuthDual(API_V1);
    const doDoc = new Set(listarRotasNoContrato());
    const faltando = doCodigo.filter((r) => !doDoc.has(r));
    expect(faltando).toEqual([]);
  });

  it("nenhuma rota fantasma ficou listada em docs/api/rotas-com-token.md", () => {
    const doCodigo = new Set(listarRotasComAuthDual(API_V1));
    const doDoc = listarRotasNoContrato();
    const sobrando = doDoc.filter((r) => !doCodigo.has(r));
    expect(sobrando).toEqual([]);
  });
});
