import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Os motivos que as funções do banco gravam numa tarefa, execução, item, rotina ou disparo, ou num acontecimento da
 * linha do tempo, lidos do próprio SQL: um motivo novo aparece aqui sem ninguém lembrar de listar.
 */
const PASTA = "supabase/migrations";
/** Responde ao programa que chamou a ferramenta, em `execucao-viva.ts`: não grava motivo em lugar nenhum. */
const SO_RESPONDE = ["fn_trabalhadores_abrir_chamada"];
const MOTIVO = "motivo(?:_falha|_pausa|_fora)?";

/** O texto a partir de `inicio`, separado nas vírgulas de fora dos parênteses, até onde a expressão ou a chamada acaba. */
function partes(sql: string, inicio: number): string[] {
  const achadas = [""];
  let fundo = 0;
  let texto = false;
  for (const c of sql.slice(inicio)) {
    if (c === "'") texto = !texto;
    if (!texto) {
      if (c === ";" || (c === ")" && fundo === 0)) break;
      if (c === "(") fundo += 1;
      if (c === ")") fundo -= 1;
      if (c === "," && fundo === 0) {
        achadas.push("");
        continue;
      }
    }
    achadas[achadas.length - 1] += c;
  }
  return achadas.map((p) => p.trim());
}

/** O valor de uma expressão: ela mesma, ou cada saída de um `case`. O que o `case` só compara fica de fora. */
const valores = (expressao = ""): string[] =>
  [...expressao.matchAll(/(?:^|\b(?:then|else)\s+)'([a-z0-9_]+)'/g)].map((m) => m[1]!);

export function motivosDoBanco(): { gravados: string[]; recusasDaRotina: string[] } {
  const sql = readdirSync(PASTA)
    .sort()
    .map((f) => readFileSync(join(PASTA, f), "utf8"))
    .filter((s) => s.includes("fn_trabalhadores_"))
    .join("\n")
    .replace(/^\s*--.*$/gm, "");
  const funcoes = new Map<string, { parametros: string[]; corpo: string }>();
  // Uma migração mais nova troca a função: vale a última.
  for (const [, nome, parametros, , corpo] of sql.matchAll(
    /create or replace function public\.(fn_trabalhadores_\w+)\s*\(([^;]*?)\)\s*returns\b[^;]*?\bas (\$\w*\$)([\s\S]*?)\3/g,
  )) {
    funcoes.set(nome!, { parametros: parametros!.split(",").map((p) => p.trim().split(/\s+/)[0]!), corpo: corpo! });
  }

  const gravados = new Set<string>();
  const guardar = (expressao?: string) => valores(expressao).forEach((v) => gravados.add(v));
  for (const [nome, { corpo }] of funcoes) {
    if (SO_RESPONDE.includes(nome)) continue;
    for (const m of corpo.matchAll(new RegExp(`(?:\\b(?:v_)?${MOTIVO}\\s*:?=|'motivo',)\\s*`, "g"))) {
      guardar(partes(corpo, m.index + m[0].length)[0]);
    }
    // `check (motivo in (...))`: a lista que a coluna aceita.
    for (const [, lista] of corpo.matchAll(new RegExp(`check \\(${MOTIVO} in \\(([^)]*)\\)`, "g"))) {
      for (const [, v] of lista!.matchAll(/'([a-z0-9_]+)'/g)) gravados.add(v!);
    }
    // Passado a quem o recebe como `p_motivo` (ou `p_pular`, na rotina).
    for (const m of corpo.matchAll(/public\.(fn_trabalhadores_\w+)\(/g)) {
      const i = funcoes.get(m[1]!)?.parametros.findIndex((p) => ["p_motivo", "p_pular"].includes(p)) ?? -1;
      if (i >= 0) guardar(partes(corpo, m.index + m[0].length)[i]);
    }
  }

  // A rotina que não conseguiu criar a tarefa grava como motivo o erro de quem a barrou, por mais fundo que ele esteja.
  const gatilhos = [...sql.matchAll(/create trigger \w+\s[^;]*?\bon public\.(\w+)[^;]*?execute function public\.(\w+)/g)];
  const alcance = new Set<string>();
  const seguir = (nome: string): void => {
    const f = funcoes.get(nome);
    if (!f || alcance.has(nome)) return;
    alcance.add(nome);
    for (const [, outra] of f.corpo.matchAll(/public\.(fn_trabalhadores_\w+)\(/g)) seguir(outra!);
    for (const [, tabela] of f.corpo.matchAll(/insert into public\.(\w+)/g)) {
      gatilhos.filter((g) => g[1] === tabela && /\binsert\b/.test(g[0])).forEach((g) => seguir(g[2]!));
    }
  };
  seguir("fn_trabalhadores_rodar_rotina");
  const recusas = [...alcance].flatMap((n) =>
    [...funcoes.get(n)!.corpo.matchAll(/raise exception 'trabalhadores_([a-z0-9_]+)'/g)].map((m) => m[1]!),
  );
  return { gravados: [...gravados], recusasDaRotina: [...new Set(recusas)] };
}
