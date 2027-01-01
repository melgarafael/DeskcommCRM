// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = process.cwd();
const API_V1 = path.join(RAIZ, "app", "api", "v1");
const DOC = path.join(RAIZ, "docs", "api", "rotas-com-token.md");

const CHAMADA_AUTH_DUAL = /\bresolveAuthDual\s*\(/;
const DECLARACAO_DE_TOPO = /^(?:export\s+)?(?:async\s+)?(?:function\*?\s+(\w+)|(?:const|let)\s+(\w+))/gm;
const HANDLER_EXPORTADO = /^export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\b/gm;

// Comentário que cita `resolveAuthDual(` não é chamada (ex.: leads/bulk/route.ts explica a ordem
// das checagens num comentário). ponytail: só tira linha de comentário, não comentário no fim de
// uma linha de código; basta para os route.ts de hoje.
function semLinhasDeComentario(fonte: string): string {
  return fonte
    .split("\n")
    .filter((linha) => !/^\s*(\/\/|\/\*|\*)/.test(linha))
    .join("\n");
}

/**
 * Métodos HTTP cujo handler chama `resolveAuthDual`, direto ou por uma função/constante de topo
 * do próprio arquivo (helper local). Método exportado que não chega a essa chamada é só sessão.
 */
function metodosComToken(fonte: string): string[] {
  const codigo = semLinhasDeComentario(fonte);
  const inicios = [...codigo.matchAll(DECLARACAO_DE_TOPO)].map((m) => ({
    nome: (m[1] ?? m[2])!,
    inicio: m.index!,
    fimDoNome: m.index! + m[0].length,
  }));
  const corpos = new Map<string, string>();
  inicios.forEach((d, i) => {
    corpos.set(d.nome, codigo.slice(d.fimDoNome, inicios[i + 1]?.inicio ?? codigo.length));
  });

  function chegaNoAuthDual(nome: string, vistos: Set<string>): boolean {
    const corpo = corpos.get(nome) ?? "";
    if (CHAMADA_AUTH_DUAL.test(corpo)) return true;
    for (const outro of corpos.keys()) {
      if (vistos.has(outro) || !new RegExp(`\\b${outro}\\b`).test(corpo)) continue;
      if (chegaNoAuthDual(outro, new Set([...vistos, outro]))) return true;
    }
    return false;
  }

  return [...codigo.matchAll(HANDLER_EXPORTADO)]
    .map((m) => m[1]!)
    .filter((metodo) => chegaNoAuthDual(metodo, new Set([metodo])))
    .sort();
}

function rotasDoCodigo(dir: string, acumulado = new Map<string, string[]>()): Map<string, string[]> {
  for (const entrada of readdirSync(dir, { withFileTypes: true })) {
    const completo = path.join(dir, entrada.name);
    if (entrada.isDirectory()) {
      rotasDoCodigo(completo, acumulado);
      continue;
    }
    if (entrada.name !== "route.ts") continue;
    const metodos = metodosComToken(readFileSync(completo, "utf8"));
    if (metodos.length === 0) continue;
    const relativo = path.relative(API_V1, completo).replace(/\\/g, "/");
    const rota = relativo === "route.ts" ? "/api/v1" : `/api/v1/${relativo.slice(0, -"/route.ts".length)}`;
    acumulado.set(rota, metodos);
  }
  return acumulado;
}

function rotasDoContrato(): Map<string, string[]> {
  const doc = readFileSync(DOC, "utf8");
  const inicio = doc.indexOf("## Inventário completo");
  expect(inicio, "seção Inventário completo ausente em docs/api/rotas-com-token.md").toBeGreaterThan(-1);
  const rotas = new Map<string, string[]>();
  for (const match of doc.slice(inicio).matchAll(/^\|\s*`(\/api\/v1[^`]*)`\s*\|([^|]*)\|/gm)) {
    rotas.set(match[1]!, [...match[2]!.matchAll(/`([A-Z]+)`/g)].map((m) => m[1]!).sort());
  }
  return rotas;
}

describe("contrato das rotas REST com token (#6654)", () => {
  const doCodigo = rotasDoCodigo(API_V1);
  const doDoc = rotasDoContrato();

  it("toda rota com resolveAuthDual está listada em docs/api/rotas-com-token.md", () => {
    expect([...doCodigo.keys()].filter((r) => !doDoc.has(r)).sort()).toEqual([]);
  });

  it("nenhuma rota fantasma ficou listada em docs/api/rotas-com-token.md", () => {
    expect([...doDoc.keys()].filter((r) => !doCodigo.has(r)).sort()).toEqual([]);
  });

  it("a coluna Métodos lista só os handlers que chamam resolveAuthDual", () => {
    const divergentes = [...doCodigo]
      .filter(([rota, metodos]) => doDoc.has(rota) && doDoc.get(rota)!.join() !== metodos.join())
      .map(([rota, metodos]) => `${rota}: doc=${doDoc.get(rota)!.join(",")} código=${metodos.join(",")}`);
    expect(divergentes).toEqual([]);
  });

  it("o detector ignora comentário e segue helper local", () => {
    const soComentario = [
      "export async function POST() {",
      "  // antes de chamar resolveAuthDual(req) conferimos o lote",
      "  /** resolveAuthDual(req, { scope }) */",
      '  return requireRole("agent");',
      "}",
    ].join("\n");
    expect(metodosComToken(soComentario)).toEqual([]);

    const comHelper = [
      "async function autenticar(req: Request) {",
      '  return resolveAuthDual(req, { scope: "mcp:read" });',
      "}",
      "export async function GET(req: Request) { return autenticar(req); }",
      'export async function PATCH() { return requireRole("agent"); }',
    ].join("\n");
    expect(metodosComToken(comHelper)).toEqual(["GET"]);
  });
});
