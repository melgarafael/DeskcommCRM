import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { logger } from "@/lib/logger";

import { LIMITES, type Autonomia, type Funcao } from "../contratos";
import { decididaEnquantoLia } from "../ensaio/volta";
import { operacaoDe } from "../operacoes";
import type { Operacao, Previsao } from "../operacoes/tipos";
import { auditar, emTransacao, impressaoDaProposta, ler, RecusaDeProposta, temEfeitoDesconhecido } from "./comum";

/** Quem prepara, como `abrir_chamada` devolveu. Nada aqui vem do texto do trabalhador. */
export interface QuemPropoe {
  orgId: string;
  tarefaId: string;
  execucaoId: string;
  trabalhadorId: string;
  /** A pessoa por trás da tarefa. */
  autor: string;
  funcoes: readonly Funcao[];
  autonomia: Autonomia;
  requestId: string;
}

/** O que aconteceria, sem gravar nada. Impedimento volta na prévia, para quem prepara corrigir. */
export async function preverMudanca(
  admin: SupabaseClient,
  quem: Pick<QuemPropoe, "orgId" | "autor" | "funcoes" | "requestId">,
  pedido: { operacao: string; conteudo: unknown },
): Promise<{ operacao: Operacao; previsao: Previsao }> {
  const operacao = operacaoDe(pedido.operacao);
  if (!operacao || !operacao.funcoes.some((f) => quem.funcoes.includes(f))) throw new RecusaDeProposta("operacao_fora_da_funcao");
  const lido = operacao.conteudo.safeParse(pedido.conteudo);
  if (!lido.success) {
    throw new RecusaDeProposta("conteudo_invalido", {
      erros: lido.error.issues.slice(0, 20).map((e) => ({ onde: e.path.join("."), codigo: e.code, detalhe: e.message })),
    });
  }
  const ctx = { admin, orgId: quem.orgId, ator: { userId: quem.autor }, requestId: quem.requestId };
  return { operacao, previsao: await operacao.prever(ctx, lido.data) };
}

/** Por que esta prévia não vira proposta, ou nada. */
export function motivoParaNaoPropor(p: Previsao): RecusaDeProposta | null {
  if (p.impedimentos.length > 0) return new RecusaDeProposta("impedida", { impedimentos: p.impedimentos });
  if (temEfeitoDesconhecido(p)) return new RecusaDeProposta("efeito_desconhecido", { efeitos: p.efeitos });
  if (!p.itens.some((i) => i.situacao === "pendente")) {
    return new RecusaDeProposta("nada_a_aplicar", { motivos: [...new Set(p.itens.map((i) => i.motivo))] });
  }
  if (p.itens.length > LIMITES.itensPorLote) return new RecusaDeProposta("conteudo_invalido", { maximo_de_itens: LIMITES.itensPorLote });
  return null;
}

export interface NovaProposta {
  orgId: string;
  tarefaId: string;
  execucaoId: string | null;
  /** Nulo quando é o servidor refazendo a prévia. */
  trabalhadorId: string | null;
  titulo: string;
  justificativa: string | null;
  achadoId: string | null;
  substituiId: string | null;
}

/** Grava proposta, itens, entrega e evento juntos. Quem chama já abriu a transação. */
export async function gravarProposta(db: pg.PoolClient, operacao: Operacao, p: Previsao, n: NovaProposta): Promise<string> {
  const impressao = impressaoDaProposta({ operacao: operacao.chave, versao: operacao.versao, ...p });
  const { rows } = await db.query<{ id: string }>(
    `insert into public.trabalhadores_propostas (organization_id, tarefa_id, execucao_id, operacao, titulo, justificativa,
       conteudo, base, efeitos, impressao, reversivel, versao_da_operacao, substitui_id, achado_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id`,
    [
      n.orgId, n.tarefaId, n.execucaoId, operacao.chave, n.titulo, n.justificativa, JSON.stringify(p.conteudo), JSON.stringify(p.base),
      JSON.stringify(p.efeitos), impressao, p.reversivel, operacao.versao, n.substituiId, n.achadoId,
    ],
  );
  const id = rows[0]!.id;
  await db.query(
    `insert into public.trabalhadores_itens (organization_id, proposta_id, ordem, alvo_tipo, alvo_id, acao, antes, depois, efeitos, situacao, motivo)
     select $1, $2, i.ordem, i.v ->> 'alvo_tipo', (i.v ->> 'alvo_id')::uuid, i.v ->> 'acao', nullif(i.v -> 'antes', 'null'::jsonb),
            i.v -> 'depois', i.v -> 'efeitos', i.v ->> 'situacao', i.v ->> 'motivo'
       from jsonb_array_elements($3::jsonb) with ordinality i(v, ordem)`,
    [n.orgId, id, JSON.stringify(p.itens)],
  );
  await db.query(
    `insert into public.trabalhadores_entregas (organization_id, tarefa_id, execucao_id, tipo, titulo, ref_id)
     values ($1, $2, $3, 'proposta', $4, $5)`,
    [n.orgId, n.tarefaId, n.execucaoId, n.titulo, id],
  );
  await db.query("select public.fn_trabalhadores_evento($1, $2, $3, 'proposta_criada', $4, $5, $6)", [
    n.orgId, n.tarefaId, n.execucaoId, n.trabalhadorId ? "trabalhador" : "servidor", n.trabalhadorId,
    JSON.stringify({ proposta_id: id, operacao: operacao.chave, itens: p.itens.length, substitui_id: n.substituiId }),
  ]);
  return id;
}

/** A mesma ordem de travas das funções do banco: a fila antes da tarefa. */
export async function travarTarefa(db: pg.PoolClient, orgId: string, tarefaId: string): Promise<string> {
  await db.query("select pg_advisory_xact_lock(hashtext('trabalhadores_fila'))");
  const { rows } = await db.query<{ situacao: string }>(
    "select situacao from public.trabalhadores_tarefas where organization_id = $1 and id = $2 for update",
    [orgId, tarefaId],
  );
  if (!rows[0]) throw new RecusaDeProposta("tarefa_inexistente");
  return rows[0].situacao;
}

/** A empresa pode ter desligado o módulo enquanto a prévia era montada. */
export async function exigirLigada(db: Pick<pg.PoolClient, "query">, orgId: string): Promise<void> {
  const { rows } = await db.query<{ ligada: boolean }>("select public.fn_trabalhadores_empresa_ligada($1) as ligada", [orgId]);
  if (!rows[0]!.ligada) throw new RecusaDeProposta("empresa_desligada");
}

export interface PedidoDeProposta {
  operacao: string;
  conteudo: unknown;
  titulo: string;
  justificativa: string | null;
  achadoId?: string | null;
  /** A que ela troca. Sem dizer, troca a que voltou para ajuste nesta tarefa. */
  substituiId?: string | null;
}

/** A proposta gravada espera uma pessoa, salvo quando a tarefa já trouxe a permissão e tudo cabe nela. */
export async function proporMudanca(
  admin: SupabaseClient,
  pool: pg.Pool,
  quem: QuemPropoe,
  pedido: PedidoDeProposta,
): Promise<{ id: string; situacao: "em_revisao" | "aprovada"; previsao: Previsao }> {
  if (quem.autonomia < 2) throw new RecusaDeProposta("autonomia_insuficiente");
  const { operacao, previsao } = await preverMudanca(admin, quem, pedido);
  const recusa = motivoParaNaoPropor(previsao);
  if (recusa) throw recusa;

  const { id, impressao, mandato } = await emTransacao(pool, async (db) => {
    const situacao = await travarTarefa(db, quem.orgId, quem.tarefaId);
    await exigirLigada(db, quem.orgId);
    if (["concluida", "falhou", "cancelada"].includes(situacao)) throw new RecusaDeProposta("tarefa_encerrada");
    const { rows: anteriores } = await db.query<{ id: string }>(
      `select id from public.trabalhadores_propostas
        where organization_id = $1 and tarefa_id = $2
          and case when $3::uuid is null then situacao = 'ajuste_pedido' and operacao = $4
                   else id = $3 and situacao in ('em_revisao', 'ajuste_pedido') end
        order by created_at desc limit 1`,
      [quem.orgId, quem.tarefaId, pedido.substituiId ?? null, operacao.chave],
    );
    // Trocar uma que ainda espera decisão, ou que voltou para ajuste, continua valendo.
    if (!anteriores[0] && (await decididaEnquantoLia(db, quem.orgId, quem))) throw new RecusaDeProposta("proposta_ja_decidida");
    if (pedido.substituiId && !anteriores[0]) throw new RecusaDeProposta("proposta_inexistente");
    // A tarefa que corrige um achado já diz de onde a proposta nasceu, mesmo que o trabalhador não repita.
    const { rows: origem } = await db.query<{ id: string }>(
      `select a.id from public.trabalhadores_tarefas t
         join public.trabalhadores_achados a on a.organization_id = t.organization_id and a.id = t.origem_id
        where t.organization_id = $1 and t.id = $2 and t.origem = 'achado'`,
      [quem.orgId, quem.tarefaId],
    );
    const novaId = await gravarProposta(db, operacao, previsao, {
      orgId: quem.orgId,
      tarefaId: quem.tarefaId,
      execucaoId: quem.execucaoId,
      trabalhadorId: quem.trabalhadorId,
      titulo: pedido.titulo,
      justificativa: pedido.justificativa,
      achadoId: pedido.achadoId ?? origem[0]?.id ?? null,
      substituiId: anteriores[0]?.id ?? null,
    });
    const { rows } = await db.query<{ impressao: string; mandato: unknown }>(
      `select p.impressao, t.mandato from public.trabalhadores_propostas p
         join public.trabalhadores_tarefas t on t.organization_id = p.organization_id and t.id = p.tarefa_id
        where p.organization_id = $1 and p.id = $2`,
      [quem.orgId, novaId],
    );
    return { id: novaId, ...rows[0]! };
  });

  const aprovada = mandato !== null && cabeNoMandato(operacao, previsao) && (await aprovarPorMandato(admin, quem, id, impressao));
  return { id, situacao: aprovada ? "aprovada" : "em_revisao", previsao };
}

/** Mandato não cobre consequência fora da equipe: isso uma pessoa lê antes. */
export function cabeNoMandato(operacao: Operacao, p: Previsao): boolean {
  return operacao.aceitaMandato && [...p.efeitos, ...p.itens.flatMap((i) => i.efeitos)].every((e) => e.classe === "aviso_interno");
}

/** Operação, validade, funil e total de itens quem confere é o banco, na mesma transação da aprovação. */
async function aprovarPorMandato(admin: SupabaseClient, quem: QuemPropoe, id: string, impressao: string): Promise<boolean> {
  const tarefa = await ler<{ criada_por: string | null } | null>(
    admin.from("trabalhadores_tarefas").select("criada_por").eq("organization_id", quem.orgId).eq("id", quem.tarefaId).maybeSingle(),
    "trabalhadores_tarefas",
  );
  const { error } = await admin.rpc("fn_trabalhadores_decidir", {
    p_org: quem.orgId,
    p_proposta: id,
    p_impressao: impressao,
    p_decisao: "aprovar",
    p_autor: tarefa?.criada_por ?? quem.autor,
    p_excluidos: [],
    p_comentario: null,
    p_por_mandato: true,
  });
  if (!error) {
    auditar({ orgId: quem.orgId, userId: tarefa?.criada_por ?? quem.autor, requestId: quem.requestId }, "proposal_decided", id, { decisao: "aprovar", por_mandato: true });
    return true;
  }
  if (error.message !== "trabalhadores_fora_do_mandato") {
    logger.warn("[trabalhadores.propostas] a aprovação pela permissão da tarefa não entrou; fica para a pessoa", {
      organization_id: quem.orgId, proposta_id: id, error: error.message,
    });
  }
  return false;
}
