import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import type { CtxOperacao, ItemDaProposta, Operacao, PropostaGravada, Recibo } from "@/lib/trabalhadores/operacoes/tipos";

import { pgComoSupabase } from "../pg-como-supabase";

interface Resposta {
  data: null;
  error: { message: string; code?: string } | null;
}

/** `pgComoSupabase` mais o que falta nele: várias linhas num `insert`, `delete` por igualdade e gravar uma tarefa. */
export function bancoDasOperacoes(pool: pg.Pool): SupabaseClient {
  const base = pgComoSupabase(pool);
  return new Proxy(base, {
    get(alvo, nome) {
      if (nome !== "from") return Reflect.get(alvo, nome) as unknown;
      return (tabela: string) => {
        const consulta = alvo.from(tabela);
        return new Proxy(consulta, {
          get(c, metodo) {
            if (metodo === "delete") return () => apagar(pool, tabela);
            const original = Reflect.get(c, metodo) as unknown;
            if (typeof original !== "function") return original;
            const chamar = original.bind(c) as (...a: unknown[]) => unknown;
            if (metodo !== "insert") return chamar;
            return (linhas: unknown) => {
              if (Array.isArray(linhas)) return inserirVarias(alvo, tabela, linhas);
              const insercao = chamar(linhas) as { select(colunas?: string): unknown };
              if (tabela !== "crm_tasks") return insercao;
              // O adaptador lê o apelido do vínculo como nome de tabela; o negócio embutido não é medido aqui.
              const select = insercao.select.bind(insercao);
              insercao.select = (colunas) => select(colunas?.replace(/,\s*lead:crm_leads\(.*\)\s*$/s, ""));
              return insercao;
            };
          },
        });
      };
    },
  });
}

async function inserirVarias(banco: SupabaseClient, tabela: string, linhas: unknown[]): Promise<Resposta> {
  for (const linha of linhas) {
    const { error } = await banco.from(tabela).insert(linha as never);
    if (error) return { data: null, error };
  }
  return { data: null, error: null };
}

function apagar(pool: pg.Pool, tabela: string) {
  const filtros: Array<[string, unknown]> = [];
  const executar = async (): Promise<Resposta> => {
    const onde = filtros.map(([c], i) => `"${c}" = $${i + 1}`).join(" and ");
    if (!onde) throw new Error("delete sem filtro");
    try {
      await pool.query(`delete from public."${tabela}" where ${onde}`, filtros.map(([, v]) => v));
      return { data: null, error: null };
    } catch (e) {
      const erro = e as Error & { code?: string };
      return { data: null, error: { message: erro.message, code: erro.code } };
    }
  };
  const cadeia = {
    eq(coluna: string, valor: unknown) {
      filtros.push([coluna, valor]);
      return cadeia;
    },
    then: (ok: (r: Resposta) => unknown, falha?: (e: unknown) => unknown) => executar().then(ok, falha),
  };
  return cadeia;
}

let serie = 0;
const idDeTeste = () => `7a000000-0000-4000-8000-${String(++serie).padStart(12, "0")}`;

/** O que a camada de propostas grava a partir da prévia. Passa pelo JSON, como passa pelo banco. */
export async function propor<C>(ctx: CtxOperacao, op: Operacao<C>, conteudo: unknown): Promise<PropostaGravada<C>> {
  const p = await op.prever(ctx, op.conteudo.parse(conteudo));
  if (p.impedimentos.length > 0) throw new Error(`impedida: ${JSON.stringify(p.impedimentos)}`);
  return JSON.parse(
    JSON.stringify({
      id: idDeTeste(),
      tarefa_id: idDeTeste(),
      conteudo: p.conteudo,
      base: p.base,
      efeitos: p.efeitos,
      created_at: new Date(Date.now() - 1000).toISOString(),
      itens: p.itens.map((i, ordem) => ({ ...i, id: idDeTeste(), ordem, chave: idDeTeste(), recibo: null })),
    }),
  ) as PropostaGravada<C>;
}

/** Item a item, como a aplicação: confere, aplica e guarda o recibo para o próximo enxergar. */
export async function aplicarTudo<C>(
  ctx: CtxOperacao,
  op: Operacao<C>,
  proposta: PropostaGravada<C>,
): Promise<Array<ItemDaProposta & { motivo?: string | null }>> {
  const itens: Array<ItemDaProposta & { motivo?: string | null }> = proposta.itens;
  for (const item of itens) {
    if (item.situacao !== "pendente") continue;
    const conferencia = await op.conferir(ctx, proposta, item);
    if (!conferencia.ok) {
      item.situacao = conferencia.situacao;
      item.motivo = conferencia.motivo;
      continue;
    }
    item.recibo = JSON.parse(JSON.stringify(await op.aplicar(ctx, proposta, item))) as Recibo;
    item.situacao = "aplicado";
  }
  return itens;
}
