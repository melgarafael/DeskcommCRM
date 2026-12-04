/**
 * Cruzamento: rotas que usam `resolveAuthDual` (auth-dual) vs entradas em
 * `lib/auth/public-paths.ts`.
 *
 * Regras (de `lib/api/auth-dual.ts` docstring e `CLAUDE.md`):
 *  - Toda rota com auth-dual precisa de entrada em `public-paths.ts`, senão o
 *    `proxy.ts` devolve 401 ao Bearer antes de chegar ao handler.
 *  - "Público" em public-paths significa "o proxy não decide", nunca "sem
 *    autenticação". A auth mora dentro da rota.
 *
 * Saída: lista de rotas com auth-dual que NÃO têm entrada em public-paths.ts.
 */

import { readFileSync } from "node:fs";

const PUBLIC_PATHS_SRC = readFileSync("lib/auth/public-paths.ts", "utf8");

// Extrai os regex literais de PUBLIC_PATHS (array de RegExp).
const publicRegexes: RegExp[] = [];
const reMatch = /\/(\\.|[^\\/])*\/[a-z]*/g;
let m: RegExpExecArray | null;
while ((m = reMatch.exec(PUBLIC_PATHS_SRC)) !== null) {
  const texto = m[0];
  // Remove as barras delimitadoras e flags finais
  const corpo = texto.slice(1, -1);
  // Flags são os últimos chars se forem letras (g, i, m, s, u, y)
  let flags = "";
  let corpoSemFlags = corpo;
  const flagMatch = corpo.match(/[gimsuy]+$/);
  if (flagMatch) {
    flags = flagMatch[0];
    corpoSemFlags = corpo.slice(0, -flags.length);
  }
  try {
    publicRegexes.push(new RegExp(corpoSemFlags, flags));
  } catch {
    // ignora padrões que não conseguimos montar (ex.: PORTAS_DE_TOKEN spread)
  }
}

// Espalhamento PORTAS_DE_TOKEN não é resolvido estaticamente aqui;
// essas rotas são geradas dinamicamente e assumimos que estão cobertas.
// Marcamos como "verificar manualmente".

// Lista de rotas com auth-dual (coletada via grep anterior + varredura rápida).
// Para ser exato, varremos app/api/v1 procurando import de auth-dual.
import { readdirSync } from "node:fs";
import { join } from "node:path";

function walkRota(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : walkRota(p);
    return /route\.ts$/.test(e.name) ? [p] : [];
  });
}

const arquivos = walkRota("app/api/v1")
  .map((f) => f.replace(/\\/g, "/"))
  .filter((f) => !/\.test\.ts$/.test(f));

const semPublicPath: { file: string; authDual: boolean }[] = [];

for (const f of arquivos) {
  const content = readFileSync(f, "utf8");
  const temAuthDual = content.includes("resolveAuthDual") || content.includes("auth-dual");
  if (!temAuthDual) continue;

  // Converte o caminho do arquivo para pathname de URL
  // Ex: app/api/v1/contacts/route.ts -> /api/v1/contacts
  let pathname = f.replace("app/api/v1/", "/api/v1/").replace("/route.ts", "");
  // [id] -> substituímos por UUID forma para teste de match
  const pathnameParaTeste = pathname.replace(/\[[^\]]+\]/g, "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}");

  // Testa contra public paths
  const coberto = publicRegexes.some((re) => re.test(pathnameParaTeste));

  if (!coberto) {
    semPublicPath.push({ file: f, authDual: true });
  }
}

if (semPublicPath.length) {
  console.log(
    `Rotas com auth-dual SEM entrada em public-paths.ts (${semPublicPath.length}):`,
  );
  for (const r of semPublicPath.sort((a, b) => a.file.localeCompare(b.file))) {
    console.log(`  ${r.file}`);
  }
  console.log(
    "\nCada uma precisa de entrada em lib/auth/public-paths.ts, senão o proxy.ts " +
      "devolve 401 ao Bearer antes do handler. Ver também se PORTAS_DE_TOKEN " +
      "cobre alguma destas (spread dinâmico não resolvido aqui).\n",
  );
  process.exit(0);
} else {
  console.log("OK: todas as rotas com auth-dual têm entrada em public-paths.ts.");
  process.exit(0);
}
