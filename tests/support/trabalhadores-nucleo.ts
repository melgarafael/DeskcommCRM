import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import pg from "pg";

import { bancoDasOperacoes } from "./operacoes-pg";

// O PostgREST manda instante em texto e bigint como número; o driver, `Date` e texto.
pg.types.setTypeParser(1184, (v) => v.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")); // com os microssegundos
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(20, Number);

interface Consulta {
  filtros: Array<[string, string, unknown]>;
  ous: Array<{ coluna: string; operador: string; valor: string }>;
  ordem: { coluna: string; asc: boolean } | null;
  order(coluna: string, opts?: { ascending?: boolean }): Consulta;
  eq(coluna: string, valor: unknown): Consulta;
  or(expressao: string): Consulta;
  ilike(coluna: string, valor: string): Consulta;
}
const PAGINA = /^created_at\.lt\.([\d:.TZ+-]+),and\(created_at\.eq\.\1,id\.lt\.([0-9a-f-]{36})\)$/;

/** `bancoDasOperacoes` mais o que as listas do módulo usam: `ilike`, duas ordens e a página por data e id. */
export function bancoDoNucleo(pool: pg.Pool): SupabaseClient {
  const base = bancoDasOperacoes(pool);
  return new Proxy(base, {
    get(alvo, nome) {
      if (nome === "rpc") {
        return async (funcao: string, args: Record<string, unknown> = {}) => {
          if (funcao !== "fn_nomes_dos_membros") return alvo.rpc(funcao, args);
          // Devolve tabela: o adaptador só entrega o primeiro valor.
          const { rows } = await pool.query("select * from public.fn_nomes_dos_membros($1, $2)", [args.p_org, args.p_ids]);
          return { data: rows, error: null };
        };
      }
      if (nome !== "from") return Reflect.get(alvo, nome) as unknown;
      return (tabela: string) => {
        const origem = alvo.from(tabela);
        return new Proxy(origem, {
          get(c, metodo) {
            const original = Reflect.get(c, metodo) as (...a: unknown[]) => unknown;
            if (metodo !== "select") return original;
            return (colunas: unknown, ...a: unknown[]) => {
              // `lib/mcp/auth.ts` embute a empresa do token; a coluna é obrigatória, então `inner` não muda nada.
              const lidas = typeof colunas === "string" ? colunas.replace("organizations!inner(", "organizations:organization_id(") : colunas;
              const q = original(lidas, ...a) as Consulta;
              const eq = q.eq.bind(q);
              // No PostgREST `eq.null` compara com o texto "null", e num id a consulta inteira falha.
              q.eq = (coluna, valor) => {
                if (valor === null) throw new Error(`eq com nulo em ${coluna}`);
                return eq(coluna, valor);
              };
              q.ilike = (coluna, valor) => (q.filtros.push(["ilike", coluna, valor]), q);
              q.order = (coluna, opts) => {
                const asc = opts?.ascending !== false;
                q.ordem = q.ordem ? { coluna: `${q.ordem.coluna}" ${q.ordem.asc ? "asc" : "desc"}, "${coluna}`, asc } : { coluna, asc };
                return q;
              };
              q.or = (expressao) => {
                const pagina = PAGINA.exec(expressao);
                if (!pagina) throw new Error(`or não traduzido: ${expressao}`);
                const [, instante, id] = pagina;
                q.ous.push({ coluna: "created_at", operador: `< '${instante}' or "created_at" = '${instante}' and "id" <`, valor: id! });
                return q;
              };
              return q;
            };
          },
        });
      };
    },
  });
}

export const pedido = (metodo: string, caminho: string, corpo?: unknown, cabecalhos: Record<string, string> = {}): NextRequest =>
  new NextRequest(`https://crm.test/api/v1/trabalhadores/${caminho}`, {
    method: metodo,
    headers: { "content-type": "application/json", ...cabecalhos },
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
  });
export const comId = (id: string) => ({ params: Promise.resolve({ id }) });
