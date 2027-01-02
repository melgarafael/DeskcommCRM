import type pg from "pg";

import { portaDaAplicacao } from "@/lib/db";
import { logger } from "@/lib/logger";

import { emTransacao } from "../propostas/comum";
import type { TesteQueVolta } from "../respostas";

/**
 * Quantos testes trazem a mesma tarefa de volta. Depois deles, o teste ainda roda, mas o trabalhador não espera por ele.
 * É uma escolha, não uma medição: um teste, um ajuste e a conferência do ajuste.
 */
export const VOLTAS_POR_TAREFA = 3;

/** Quem pediu o teste, e para onde o resultado volta. Não é sempre a tarefa da proposta: um testador testa a proposta de outra. */
export interface TarefaQueEspera {
  tarefaId: string;
  execucaoId: string;
}

type Db = Pick<pg.PoolClient, "query">;

/** Se este teste cabe nas voltas desta tarefa, e se esta execução já o pediu. Pedir de novo o mesmo teste não gasta outra volta. */
export async function podeVoltar(db: Db, orgId: string, quem: TarefaQueEspera, ensaioId: string | null): Promise<{ cabe: boolean; marcada: boolean }> {
  const { rows } = await db.query<{ outros: number; marcada: boolean }>(
    `select count(distinct dados ->> 'ensaio_id') filter (where dados ->> 'ensaio_id' is distinct from $3)::int as outros,
            coalesce(bool_or(dados ->> 'ensaio_id' = $3 and execucao_id = $4), false) as marcada from public.trabalhadores_eventos
      where organization_id = $1 and tarefa_id = $2 and tipo = 'ensaio_iniciado' and dados ->> 'volta' = 'true'`,
    [orgId, quem.tarefaId, ensaioId, quem.execucaoId],
  );
  return { cabe: rows[0]!.outros < VOLTAS_POR_TAREFA, marcada: rows[0]!.marcada };
}

/**
 * Liga a tarefa de quem pediu a um teste que já existe: o de uma proposta de outra tarefa, ou o que já estava rodando.
 * Fora da transação que cria o teste: aquela segura conversas e não pode pedir a fila. Se cair entre as duas, o trabalhador
 * pede de novo e cai aqui.
 */
export async function esperarOTeste(pool: pg.Pool, orgId: string, quem: TarefaQueEspera, ensaioId: string): Promise<boolean> {
  return emTransacao(pool, async (db) => {
    await travar(db, orgId, [quem.tarefaId]);
    const { cabe, marcada } = await podeVoltar(db, orgId, quem, ensaioId);
    if (marcada || !cabe) return marcada;
    await db.query("select public.fn_trabalhadores_evento($1, $2, $3, 'ensaio_iniciado', 'servidor', null, $4)", [
      orgId, quem.tarefaId, quem.execucaoId, JSON.stringify({ ensaio_id: ensaioId, volta: true }),
    ]);
    return true;
  });
}

/** A fila antes das tarefas, na ordem de todas as funções do módulo. */
export async function travar(db: Db, orgId: string, tarefas: string[]): Promise<void> {
  await db.query("select pg_advisory_xact_lock(hashtext('trabalhadores_fila'))");
  for (const tarefa of tarefas) await db.query("select public.fn_trabalhadores_travar($1, $2)", [orgId, tarefa]);
}

/**
 * As tarefas que esperam este teste. Com a fila na mão: quem chega depois encontra o teste fechado. Só pede teste quem é da
 * mesma árvore da tarefa dele, e é por ela que a busca usa índice: a fila é de toda a instalação.
 */
export async function quemEspera(db: Db, orgId: string, ensaioId: string): Promise<string[]> {
  const { rows } = await db.query<{ tarefa_id: string }>(
    // `offset 0`: uma busca por tarefa, sempre. Como junção, o banco às vezes lia os eventos da empresa inteira.
    `select t.id as tarefa_id from public.trabalhadores_ensaios n
       join public.trabalhadores_tarefas dona on dona.organization_id = n.organization_id and dona.id = n.tarefa_id
       join public.trabalhadores_tarefas t on t.organization_id = dona.organization_id and t.raiz_id = dona.raiz_id
      where n.organization_id = $1 and n.id = $2 and exists (
        select 1 from public.trabalhadores_eventos v
         where v.organization_id = t.organization_id and v.tarefa_id = t.id and v.tipo = 'ensaio_iniciado'
           and v.dados ->> 'volta' = 'true' and v.dados ->> 'ensaio_id' = n.id::text offset 0)
      order by t.id`,
    [orgId, ensaioId],
  );
  return rows.map((r) => r.tarefa_id);
}

/** Na mesma transação que fecha o teste. Se acordar falhar, o teste fecha assim mesmo, e a varredura do relógio tenta de novo. */
export async function acordarQuemEspera(db: Db, orgId: string, tarefaId: string, ensaioId: string): Promise<void> {
  await db.query("savepoint volta");
  try {
    await db.query("select public.fn_trabalhadores_acordar($1, $2, 'teste_terminou')", [orgId, tarefaId]);
  } catch (erro) {
    await db.query("rollback to savepoint volta");
    logger.error("[trabalhadores.ensaio] o teste terminou e a tarefa não voltou", {
      organization_id: orgId, tarefa_id: tarefaId, ensaio_id: ensaioId, error: erro instanceof Error ? erro.message : String(erro),
    });
  }
}

/** O teste que esta tarefa espera, ou que o trabalhador voltou para ler. Na proposta, o de qualquer tarefa que a testou. */
export async function testeQueVolta(orgId: string, de: { tarefaId: string } | { propostaId: string }): Promise<TesteQueVolta | null> {
  const [alvo, id] = "tarefaId" in de ? ["v.tarefa_id", de.tarefaId] : ["n.proposta_id", de.propostaId];
  const [achado] = await portaDaAplicacao().query<TesteQueVolta>(
    `select * from (
       select n.id as ensaio_id, n.situacao, v.created_at,
              case when n.situacao in ('na_fila', 'rodando') and v.created_at > now() - interval '24 hours'
                        and t.situacao in ('acompanhando', 'em_revisao', 'bloqueada', 'aguardando_resposta') then 'esperando'
                   -- Na fila, a execução que vai ler ainda não começou; em execução, ela é a mais nova e começou depois do teste.
                   when t.situacao = 'na_fila' and fim.seq > comecos.seqs[1] then 'lendo'
                   when t.situacao = 'em_execucao' and fim.seq < comecos.seqs[1] and fim.seq > comecos.seqs[2] then 'lendo' end as momento
         from public.trabalhadores_eventos v
         join public.trabalhadores_tarefas t on t.organization_id = v.organization_id and t.id = v.tarefa_id
         join public.trabalhadores_ensaios n on n.organization_id = v.organization_id and n.id::text = v.dados ->> 'ensaio_id'
         left join public.trabalhadores_propostas p on p.organization_id = n.organization_id and p.id = n.proposta_id
         left join lateral (select max(f.seq) as seq from public.trabalhadores_eventos f
                             where f.organization_id = v.organization_id and f.tarefa_id = v.tarefa_id and f.tipo = 'ensaio_concluido'
                               and f.dados ->> 'ensaio_id' = v.dados ->> 'ensaio_id'
                               and f.created_at <= v.created_at + interval '24 hours') fim on true
         left join lateral (select array_agg(c.seq order by c.seq desc) as seqs from (
                              select min(seq) as seq from public.trabalhadores_eventos
                               where organization_id = v.organization_id and tarefa_id = v.tarefa_id and tipo in ('execucao_iniciada', 'execucao_retomada')
                               group by execucao_id) c) comecos on true
        where v.organization_id = $1 and ${alvo} = $2 and v.tipo = 'ensaio_iniciado' and v.dados ->> 'volta' = 'true'
          and (n.proposta_id is null or p.situacao = 'em_revisao')) x
      where momento is not null order by created_at desc limit 1`,
    [orgId, id],
  );
  return achado ? { ensaio_id: achado.ensaio_id, situacao: achado.situacao, momento: achado.momento } : null;
}

/**
 * Esta execução voltou só para ler um teste e, enquanto ela rodava, uma pessoa aprovou ou rejeitou a proposta testada. A decisão
 * vale: o trabalhador conclui, e não prepara outra no lugar.
 */
export async function decididaEnquantoLia(db: Db, orgId: string, quem: TarefaQueEspera): Promise<boolean> {
  const { rows } = await db.query<{ sim: boolean }>(
    `select exists (
       select 1 from public.trabalhadores_eventos v
         join public.trabalhadores_ensaios n on n.organization_id = v.organization_id and n.id::text = v.dados ->> 'ensaio_id'
         join public.trabalhadores_decisoes d on d.organization_id = n.organization_id and d.proposta_id = n.proposta_id
         join public.trabalhadores_execucoes e on e.organization_id = v.organization_id and e.id = $3
         join public.trabalhadores_eventos l on l.organization_id = v.organization_id and l.tarefa_id = v.tarefa_id and l.execucao_id = e.id
          and l.tipo = 'tarefa_liberada' and l.dados ->> 'motivo' = 'teste_terminou'
        where v.organization_id = $1 and v.tarefa_id = $2 and v.tipo = 'ensaio_iniciado' and v.dados ->> 'volta' = 'true'
          and d.decisao in ('aprovar', 'rejeitar') and not d.por_mandato and d.created_at > e.iniciada_em
          -- Depois da volta alguém pediu outra coisa: aí a proposta nova é o pedido.
          and not exists (select 1 from public.trabalhadores_comentarios c where c.organization_id = v.organization_id
                             and c.tarefa_id = v.tarefa_id and c.tipo in ('resposta', 'pedido_de_ajuste') and c.created_at > l.created_at)) as sim`,
    [orgId, quem.tarefaId, quem.execucaoId],
  );
  return rows[0]!.sim;
}
