import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { MODELO_FORA_DO_PLANO } from "@/lib/ai/modelos-do-plano/vocabulario";
import { ApiError } from "@/lib/api/types";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { logger } from "@/lib/logger";

import { agendarAvaliacoes } from "../avaliacao/agendar";
import { oQueSeguraAProposta } from "../ensaio/protegidas";
import { operacaoDe } from "../operacoes";
import { somarEfeitos } from "../operacoes/crm-comum";
import type { CtxOperacao, EfeitoPrevisto, ItemDaProposta, ItemPrevisto, Operacao, Previsao, Recibo } from "../operacoes/tipos";
import type { AndamentoDaProposta } from "../respostas";
import {
  auditar, chamar, emTransacao, impressaoAtual, ler, lerProposta, papelDeHoje, RecusaDeProposta, resumo, temEfeitoDesconhecido,
  type LinhaDaProposta,
} from "./comum";
import { gravarProposta, motivoParaNaoPropor, travarTarefa } from "./criar";

/** Quantos itens uma chamada aplica; o resto segue no relógio. */
export const ITENS_POR_VEZ = 25;

export interface Diferenca {
  /** `conteudo` | `base` | `efeitos` | `impedimento` | `itens` */
  onde: string;
  codigo: string;
  antes: unknown;
  depois: unknown;
}

type Alvo = { orgId: string; propostaId: string; requestId: string };
type Parada = {
  motivo: "mudou_desde_a_previa" | "aprovador_sem_acesso" | "ensaio_piorou_caso_protegido" | "ensaio_caso_protegido_sem_resposta";
  diferencas: Diferenca[];
  previsao: Previsao | null;
};

const falha = (onde: string, a: Alvo, erro: unknown, item?: string) =>
  logger.error(`[trabalhadores.propostas] ${onde}`, {
    organization_id: a.orgId, proposta_id: a.propostaId, item_id: item, request_id: a.requestId,
    error: erro instanceof Error ? erro.message : String(erro),
  });

const fechar = (admin: SupabaseClient, orgId: string, item: string, situacao: string, motivo: string | null, recibo: Recibo | null = null) =>
  chamar<string>(admin, "fn_trabalhadores_fechar_item", {
    p_org: orgId, p_item: item, p_situacao: situacao, p_motivo: motivo, p_recibo: recibo,
  });

/**
 * O item em curso é a posse da proposta, e tem prazo: quem trabalha renova o sinal, e quem some por mais que
 * o prazo da varredura perde a vez. Nenhuma conexão fica presa enquanto a operação roda.
 */
export const POSSE = { sinalMs: 60_000 };
const COM_SINAL = `(i.situacao in ('aplicando', 'revertendo') or (i.situacao = 'incerto' and i.aplicando_desde > now() - interval '5 minutes'))`;

/** Renova o sinal do item enquanto `fazer` roda. Vale também para o item que a varredura já pôs em dúvida. */
async function comSinal<T>(pool: pg.Pool, a: Alvo, itemId: string, fazer: () => Promise<T>): Promise<T> {
  const sinal = setInterval(() => {
    pool
      .query(
        `update public.trabalhadores_itens set aplicando_desde = now()
          where organization_id = $1 and id = $2 and situacao in ('aplicando', 'revertendo', 'incerto')`,
        [a.orgId, itemId],
      )
      .catch((erro: unknown) => falha("o sinal do item não foi renovado", a, erro, itemId));
  }, POSSE.sinalMs);
  try {
    return await fazer();
  } finally {
    clearInterval(sinal);
  }
}

/** Trava a proposta até o fim da transação e diz se outra chamada está com algum item dela. */
async function ocupada(db: pg.PoolClient, a: Alvo): Promise<boolean> {
  await db.query("select 1 from public.trabalhadores_propostas where organization_id = $1 and id = $2 for update", [a.orgId, a.propostaId]);
  const { rowCount } = await db.query(
    `select 1 from public.trabalhadores_itens i where i.organization_id = $1 and i.proposta_id = $2 and ${COM_SINAL} limit 1`, [a.orgId, a.propostaId],
  );
  return Boolean(rowCount);
}

/** Fecha um item da aplicação e diz se com ele a proposta fechou. */
const fecharItem = (pool: pg.Pool, a: Alvo, item: string, situacao: string, motivo: string | null, recibo: Recibo | null = null): Promise<boolean> =>
  emTransacao(pool, async (db) => {
    await db.query("select public.fn_trabalhadores_fechar_item($1, $2, $3, $4, $5)", [a.orgId, item, situacao, motivo, recibo && JSON.stringify(recibo)]);
    const { rows } = await db.query<{ situacao: string }>(
      "select situacao from public.trabalhadores_propostas where organization_id = $1 and id = $2", [a.orgId, a.propostaId],
    );
    return rows[0]!.situacao !== "aplicando";
  });

/** Outra chamada já respondeu pelo item. Nunca é gravado, e por isso não tem frase na tela. */
const PERDEU_A_VEZ = "perdeu_a_vez";
type Motivo = typeof PERDEU_A_VEZ | "texto_redigido" | "tarefa_cancelada" | "proposta_vencida" | "empresa_desligada" | "aprovador_sem_acesso";
/** Param agora e têm resposta na volta seguinte: a empresa religa, e a conferência refaz a proposta de quem perdeu o acesso. */
const PARA_DEPOIS: readonly Motivo[] = ["empresa_desligada", "aprovador_sem_acesso"];

/** O que a leitura demorada concluiu ainda vale? Relê sob a trava da tarefa, na transação de quem vai gravar. */
async function oQueMudou(
  db: pg.PoolClient, a: Alvo, tarefaId: string, itemId: string, aprovou: { userId: string; minimo: Role } | null,
): Promise<Motivo | null> {
  const tarefa = await travarTarefa(db, a.orgId, tarefaId);
  const { rows } = await db.query<{ item: string; redigida: boolean; passou: boolean; ligada: boolean; papel: Role | null }>(
    `select i.situacao as item, p.redigido_em is not null as redigida, p.valida_ate <= now() as passou,
            public.fn_trabalhadores_empresa_ligada($1) as ligada,
            (select u.role from public.user_organizations u where u.organization_id = $1 and u.user_id = $4
                and u.accepted_at is not null and u.revoked_at is null) as papel
       from public.trabalhadores_propostas p
       join public.trabalhadores_itens i on i.organization_id = p.organization_id and i.proposta_id = p.id and i.id = $3
      where p.organization_id = $1 and p.id = $2 for update of p, i`,
    [a.orgId, a.propostaId, itemId, aprovou?.userId ?? null],
  );
  const v = rows[0];
  // Em dúvida ainda é de quem o reservou: a varredura só diz que o sinal atrasou.
  if (!v || !["aplicando", "incerto"].includes(v.item)) return PERDEU_A_VEZ;
  return v.redigida ? "texto_redigido"
    : tarefa === "cancelada" ? "tarefa_cancelada"
    : v.passou ? "proposta_vencida"
    : !v.ligada ? "empresa_desligada"
    : aprovou && !roleAtLeast(v.papel, aprovou.minimo) ? "aprovador_sem_acesso"
    : null;
}

/**
 * Toda leitura demorada termina aqui, antes de gravar o que ela concluiu: relê, sob a trava da tarefa, se o item, a
 * tarefa, a proposta, a empresa e o papel de quem aprovou ainda são os mesmos, e só então roda `entao`, na mesma
 * transação. Quando não são, o item volta para a fila ou a proposta fecha dizendo por quê. O conteúdo não se relê:
 * depois de gravado ele só pode ser apagado, e o apagado para aqui.
 */
const seAindaVale = <T>(
  pool: pg.Pool, a: Alvo, tarefaId: string, itemId: string, aprovou: { userId: string; minimo: Role } | null, entao: (db: pg.PoolClient) => Promise<T>,
): Promise<{ motivo: Motivo } | { motivo: null; valor: T }> =>
  emTransacao(pool, async (db) => {
    const motivo = await oQueMudou(db, a, tarefaId, itemId, aprovou);
    if (motivo === PERDEU_A_VEZ) return { motivo };
    if (!motivo) return { motivo, valor: await entao(db) };
    if (PARA_DEPOIS.includes(motivo)) await devolver(db, a, itemId);
    else {
      await db.query(
        `update public.trabalhadores_itens set situacao = 'pulado', motivo = $3, aplicando_desde = null
          where organization_id = $1 and proposta_id = $2 and (situacao = 'pendente' or id = $4)`,
        [a.orgId, a.propostaId, motivo, itemId],
      );
      await db.query("select public.fn_trabalhadores_fechar_proposta($1, $2, 'vencida')", [a.orgId, a.propostaId]);
    }
    return { motivo };
  });

/** Nada foi tentado: o item volta para a fila. */
async function devolver(db: pg.PoolClient, a: Alvo, itemId: string): Promise<void> {
  await db.query(
    `update public.trabalhadores_itens set situacao = 'pendente', aplicando_desde = null, tentativas = tentativas - 1
      where organization_id = $1 and id = $2 and situacao = 'aplicando'`,
    [a.orgId, itemId],
  );
  await db.query(
    `update public.trabalhadores_propostas set situacao = 'aprovada' where organization_id = $1 and id = $2 and situacao = 'aplicando'
        and not exists (select 1 from public.trabalhadores_itens i where i.organization_id = $1 and i.proposta_id = $2
                           and i.situacao not in ('pendente', 'pulado', 'excluido'))`,
    [a.orgId, a.propostaId],
  );
}

/** A proposta já fechou, ou a pessoa precisa saber por que nada andou. Diz se ela fechou nesta chamada. */
function parar(motivo: Motivo): boolean {
  if (motivo === "empresa_desligada" || motivo === "aprovador_sem_acesso") throw new RecusaDeProposta(motivo);
  return motivo !== PERDEU_A_VEZ;
}

/**
 * Depois do que fechou, conferiu ou desfez item: agenda as medições, avisa o banco e registra. O banco segura a tarefa
 * até o aviso, que sai também quando não deu para agendar. Repetir não repete nada.
 */
async function terminar(admin: SupabaseClient, a: Alvo, fechouAgora: boolean): Promise<void> {
  const p = await exigir(admin, a);
  if (["aprovada", "aplicando"].includes(p.situacao)) return;
  const entrou = ["aplicada", "aplicada_em_parte"].includes(p.situacao);
  if (entrou) {
    try {
      await agendarAvaliacoes(admin, a.orgId, a.propostaId);
    } catch (erro) {
      // A mudança já entrou: falta de medição não a desfaz, e o relógio das avaliações tenta de novo.
      falha("as medições do resultado não foram agendadas", a, erro);
    }
  }
  await chamar<string>(admin, "fn_trabalhadores_medicoes_agendadas", { p_org: a.orgId, p_proposta: a.propostaId });
  if (!fechouAgora || !entrou) return;
  const contar = (situacao: string) => p.itens.filter((i) => i.situacao === situacao).length;
  auditar({ ...a, userId: (await aprovacaoDe(admin, a))?.autor ?? null }, "proposal_applied", p.id, {
    operacao: p.operacao, situacao: p.situacao, aplicados: contar("aplicado"), pulados: contar("pulado"), recusados: contar("recusado"),
  });
}

/** Recusa certa de uma operação, em código. Qualquer outro erro não diz se o efeito aconteceu. */
function recusaCerta(erro: unknown): string | null {
  if (!(erro instanceof ApiError) || erro.status >= 500) return null;
  const codigo = String(erro.details?.motivo ?? erro.code).toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 60);
  return codigo || "recusado_na_hora";
}

export function andamento(p: LinhaDaProposta): AndamentoDaProposta {
  const contar = (...situacoes: string[]) => p.itens.filter((i) => situacoes.includes(i.situacao)).length;
  return {
    id: p.id,
    situacao: p.situacao,
    aplicados: contar("aplicado"),
    pendentes: contar("pendente", "aplicando", "revertendo"),
    incertos: contar("incerto"),
  };
}

async function exigir(admin: SupabaseClient, a: Alvo): Promise<LinhaDaProposta> {
  const p = await lerProposta(admin, a.orgId, a.propostaId);
  if (!p) throw new RecusaDeProposta("proposta_inexistente");
  return p;
}

const aprovacaoDe = (admin: SupabaseClient, a: Pick<Alvo, "orgId" | "propostaId">) =>
  ler<{ autor: string | null; impressao: string } | null>(
    admin
      .from("trabalhadores_decisoes")
      .select("autor, impressao")
      .eq("organization_id", a.orgId)
      .eq("proposta_id", a.propostaId)
      .eq("decisao", "aprovar")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    "trabalhadores_decisoes",
  );

/**
 * O mesmo item em duas prévias do mesmo conteúdo, na ordem da lista. O que ainda não existe não tem id: vale o nome que
 * ele vai ter. O mesmo alvo pode aparecer em mais de uma entrada: conta também qual delas é.
 */
function chavesDosItens(itens: ReadonlyArray<Pick<ItemDaProposta, "alvo_tipo" | "alvo_id" | "acao" | "depois">>): string[] {
  const vezes = new Map<string, number>();
  return itens.map((i) => {
    const alvo = `${i.alvo_tipo}|${i.acao}|${i.alvo_id ?? i.depois.nome ?? i.depois.name ?? resumo(i.depois)}`;
    const vez = (vezes.get(alvo) ?? 0) + 1;
    vezes.set(alvo, vez);
    return `${alvo}|${vez}`;
  });
}

/**
 * A prévia de agora sem quem a pessoa deixou de fora: a proposta refeita não o traz de volta marcado, e a consequência
 * dele não conta. Ele segue na lista como deixado de fora, para a tela dizer quantos são. Quando não dá para reconhecer
 * algum, os itens novos do mesmo tipo pedem que a pessoa confira.
 */
function semQuemFicouDeFora(p: LinhaDaProposta, agora: Previsao): Previsao {
  if (!p.itens.some((i) => i.situacao === "excluido")) return agora;
  const gravados = new Map(chavesDosItens(p.itens).map((chave, n) => [chave, p.itens[n]!]));
  const chaves = chavesDosItens(agora.itens);
  const perdidos = new Set([...gravados].flatMap(([chave, i]) => (i.situacao === "excluido" && !chaves.includes(chave) ? [i.alvo_tipo] : [])));
  const itens = agora.itens.map((i, n): ItemPrevisto => {
    const gravado = gravados.get(chaves[n]!);
    if (gravado?.situacao === "excluido") return { ...i, efeitos: [], situacao: "excluido", motivo: null };
    const novo = i.situacao === "pendente" && perdidos.has(i.alvo_tipo) && !gravado;
    return novo ? { ...i, motivo: "conferir_quem_ficou_de_fora" } : i;
  });
  return { ...agora, itens, efeitos: somarEfeitos(itens.flatMap((i) => i.efeitos)) };
}

/** Quem aprovou pode ter sido excluído: a conferência do papel para tudo, mas a prévia ainda precisa de um id. */
const NINGUEM = "00000000-0000-0000-0000-000000000000";

const chaveDoEfeito = (e: EfeitoPrevisto) => `${e.classe}|${e.codigo}|${e.origem_id ?? e.origem ?? ""}`;

/** Consequência que a pessoa não aprovou: de outro tipo, de outra origem, maior ou que deixou de dar para contar. */
export function efeitosNovos(aprovados: readonly EfeitoPrevisto[], agora: readonly EfeitoPrevisto[]): Diferenca[] {
  const antes = new Map(aprovados.map((e) => [chaveDoEfeito(e), e]));
  return agora.flatMap((e) => {
    const a = antes.get(chaveDoEfeito(e));
    const cabe = a && (a.quantidade === null || (e.quantidade !== null && e.quantidade <= a.quantidade));
    return cabe ? [] : [{ onde: "efeitos", codigo: e.codigo, antes: a?.quantidade ?? null, depois: e.quantidade }];
  });
}

/**
 * Item a item, só nos que ainda podem ser escritos: a consequência que um perdeu não esconde a que outro ganhou, e a de
 * quem já entrou ou está de fora não para ninguém.
 */
function efeitosNaoVistos(p: LinhaDaProposta, agora: Previsao, podeEscrever: (i: ItemDaProposta) => boolean): Diferenca[] {
  const gravados = new Map(chavesDosItens(p.itens).map((chave, n) => [chave, p.itens[n]!]));
  const chaves = chavesDosItens(agora.itens);
  const novos = agora.itens.flatMap((i, n) => {
    const gravado = gravados.get(chaves[n]!);
    return gravado && !podeEscrever(gravado) ? [] : efeitosNovos(gravado?.efeitos ?? [], i.efeitos);
  });
  return [...new Map(novos.map((d) => [d.codigo, d])).values()];
}

const igual = (a: unknown, b: unknown) => resumo(a) === resumo(b);

/** Os modelos têm uma impressão por número. Quem trocou de número sai sozinho, no `conferir`: aqui contam só os números dos dois lados. */
function modelosIguais(a: unknown, b: unknown): boolean {
  if (!a || !b) return igual(a ?? null, b ?? null);
  const [antes, agora] = [a, b] as Record<string, unknown>[];
  return Object.keys(antes!).every((canal) => !Object.hasOwn(agora!, canal) || igual(antes![canal], agora![canal]));
}

function diferencasDaPrevia(p: LinhaDaProposta, agora: Previsao, efeitos: Diferenca[]): Diferenca[] {
  const lista: Diferenca[] = agora.impedimentos.map((i) => ({ onde: i.onde ?? "impedimento", codigo: i.codigo, antes: null, depois: i.detalhe ?? null }));
  for (const chave of new Set([...Object.keys(p.base), ...Object.keys(agora.base)])) {
    const iguais = chave === "modelos_de_mensagem" ? modelosIguais : igual;
    if (!iguais(p.base[chave] ?? null, agora.base[chave] ?? null)) {
      lista.push({ onde: "base", codigo: chave, antes: p.base[chave] ?? null, depois: agora.base[chave] ?? null });
    }
  }
  return [...lista, ...efeitos];
}

/** Os itens gravados contra os que o conteúdo gravado produz: onde alguém mexeu depois da aprovação. */
function diferencasDosItens(p: LinhaDaProposta, agora: Previsao): Diferenca[] {
  const lista: Diferenca[] = [];
  p.itens.forEach((item, n) => {
    const novo = agora.itens[n];
    for (const campo of ["alvo_tipo", "alvo_id", "acao", "depois"] as const) {
      if (!igual(item[campo] ?? null, novo?.[campo] ?? null)) {
        lista.push({ onde: "itens", codigo: campo, antes: novo?.[campo] ?? null, depois: item[campo] ?? null });
      }
    }
  });
  return lista;
}

/**
 * A aprovação ainda vale? Relê tudo: o que está gravado é o que a pessoa viu, ela ainda pode
 * aprovar, e o mundo não ganhou consequência nova desde a prévia.
 */
async function conferirAprovacao(
  admin: SupabaseClient,
  pool: pg.Pool,
  a: Alvo,
  p: LinhaDaProposta,
  op: Operacao | null,
  reservado: string,
  /** O próprio item já escreveu uma parte: só ele será escrito. */
  completando = false,
): Promise<{ ok: true; ctx: CtxOperacao; op: Operacao } | ({ ok: false } & Parada)> {
  const aprovacao = await aprovacaoDe(admin, a);
  if (!aprovacao) throw new RecusaDeProposta("proposta_nao_aprovada");
  const conteudo = op?.versao === p.versao_da_operacao ? op.conteudo.safeParse(p.conteudo) : null;
  if (!op || !conteudo?.success) return { ok: false, motivo: "mudou_desde_a_previa", diferencas: [{ onde: "conteudo", codigo: "conteudo", antes: null, depois: null }], previsao: null };
  const ctx: CtxOperacao = { admin, orgId: a.orgId, ator: { userId: aprovacao.autor ?? NINGUEM }, requestId: a.requestId };
  const papel = await papelDeHoje(admin, a.orgId, aprovacao.autor);
  const previsao = semQuemFicouDeFora(p, await op.prever(ctx, conteudo.data));
  if (!roleAtLeast(papel, op.papelParaAprovar)) return { ok: false, motivo: "aprovador_sem_acesso", diferencas: [], previsao };
  if (impressaoAtual(p) !== aprovacao.impressao || temEfeitoDesconhecido(p)) {
    const diferencas = [...diferencasDosItens(p, previsao), ...diferencasDaPrevia(p, previsao, efeitosNovos(p.efeitos, previsao.efeitos))];
    return {
      ok: false,
      motivo: "mudou_desde_a_previa",
      diferencas: diferencas.length > 0 ? diferencas : [{ onde: "conteudo", codigo: "conteudo", antes: null, depois: null }],
      previsao,
    };
  }
  // Depois do primeiro item o próprio lote já mudou o mundo: daí em diante só consequência nova para.
  const comecou = completando || p.itens.some((i) => i.id !== reservado && !["pendente", "pulado", "excluido"].includes(i.situacao));
  const efeitos = efeitosNaoVistos(p, previsao, (i) => i.id === reservado || (!completando && i.situacao === "pendente"));
  const diferencas = comecou ? efeitos : diferencasDaPrevia(p, previsao, efeitos);
  if (diferencas.length > 0) return { ok: false, motivo: "mudou_desde_a_previa", diferencas, previsao };
  // Por último, para valer o de agora: um teste pode ter terminado depois da aprovação.
  const segura = await oQueSeguraAProposta(pool, a.orgId, p.id);
  // Teste em andamento: a mudança aprovada espera, e a volta seguinte confere de novo.
  if (segura === "ensaio_caso_protegido_em_teste") throw new RecusaDeProposta(segura);
  return segura ? { ok: false, motivo: segura, diferencas: [], previsao } : { ok: true, ctx, op };
}

/** Nada foi aplicado: a proposta sai de cena. Com `refaz`, outra, com a prévia de agora, espera a decisão. */
async function voltarParaRevisao(db: pg.PoolClient, a: Alvo, p: LinhaDaProposta, op: Operacao | null, reservado: string, parada: Parada, refaz: boolean) {
  const { previsao } = parada;
  const outra = refaz && op && previsao && !motivoParaNaoPropor(previsao) ? { op, previsao } : null;
  const { rowCount } = await db.query(
    `update public.trabalhadores_propostas set situacao = $3 where organization_id = $1 and id = $2 and situacao = 'aplicando'
        and not exists (select 1 from public.trabalhadores_itens i where i.organization_id = $1 and i.proposta_id = $2 and i.id <> $4
                           and i.situacao not in ('pendente', 'pulado', 'excluido'))`,
    [a.orgId, p.id, outra ? "substituida" : "vencida", reservado],
  );
  if (!rowCount) return { parou: false as const };
  await db.query(
    `update public.trabalhadores_itens set situacao = 'pulado', motivo = $3, aplicando_desde = null
      where organization_id = $1 and proposta_id = $2 and (situacao = 'pendente' or id = $4)`,
    [a.orgId, p.id, parada.motivo, reservado],
  );
  const nova = outra
    ? await gravarProposta(db, outra.op, outra.previsao, {
        orgId: a.orgId, tarefaId: p.tarefa_id, execucaoId: p.execucao_id, trabalhadorId: null, titulo: p.titulo,
        justificativa: p.justificativa, achadoId: p.achado_id, substituiId: p.id,
      })
    : null;
  await db.query("select public.fn_trabalhadores_medicoes_agendadas($1, $2)", [a.orgId, p.id]);
  return { parou: true as const, nova };
}

/** A tarefa teve o texto apagado, ou leu uma conversa que não pode mais usar: o banco não aceita texto novo dela. */
const recusouOTexto = (erro: unknown) => erro instanceof Error && /trabalhadores_(tarefa_redigida|alvo_fora)/.test(erro.message);

type Pego = { p: LinhaDaProposta; item: ItemDaProposta };

/**
 * O próximo item, já reservado, e a proposta relida: na montagem, um item usa o recibo do anterior.
 * Fechar o último item fecha a proposta, e aí o banco recusa a reserva: por isso olha antes.
 */
async function pegarItem(admin: SupabaseClient, pool: pg.Pool, a: Alvo): Promise<Pego | "ocupada" | null> {
  const pego = await emTransacao(pool, async (db) => {
    // A mesma ordem de travas da função do banco: empresa, depois proposta.
    await db.query("select 1 from public.organizations where id = $1 for key share", [a.orgId]);
    if (await ocupada(db, a)) return "ocupada" as const;
    const { rows } = await db.query<{ item: { id: string } | null }>(
      `select public.fn_trabalhadores_pegar_item($1, $2) as item
        where exists (select 1 from public.trabalhadores_itens where organization_id = $1 and proposta_id = $2 and situacao = 'pendente')`,
      [a.orgId, a.propostaId],
    );
    return rows[0]?.item ?? null;
  });
  if (!pego || pego === "ocupada") return pego;
  const p = await exigir(admin, a);
  return { p, item: p.itens.find((i) => i.id === pego.id)! };
}

/** Parte já entrou: o que falta é recusado, e a proposta fecha dizendo o que entrou e o que não. */
async function recusarOResto(admin: SupabaseClient, pool: pg.Pool, a: Alvo, primeiro: Pego, motivo: string): Promise<boolean> {
  let fechou = false;
  for (let pego: Pego | "ocupada" | null = primeiro; pego && pego !== "ocupada"; pego = await pegarItem(admin, pool, a)) {
    fechou = await fecharItem(pool, a, pego.item.id, "recusado", motivo);
  }
  return fechou;
}

/**
 * Aplica até `limite` itens de uma proposta aprovada. Quem chega com um item de outra chamada em curso só vê
 * o andamento: conferir a prévia no meio do lote de alguém acusaria o próprio lote. Repetir depois de
 * uma queda não repete efeito.
 */
export async function aplicarProposta(admin: SupabaseClient, pool: pg.Pool, a: Alvo, limite = ITENS_POR_VEZ): Promise<AndamentoDaProposta> {
  const p = await exigir(admin, a);
  if (["em_revisao", "ajuste_pedido", "rejeitada"].includes(p.situacao)) throw new RecusaDeProposta("proposta_nao_aprovada");
  const aberta = !p.redigido_em && ["aprovada", "aplicando"].includes(p.situacao);
  // Reserva antes de conferir: a conferência é de quem está com a vez.
  const primeiro = aberta ? await pegarItem(admin, pool, a) : null;
  if (primeiro !== "ocupada") {
    const lote = { fechou: false };
    try {
      if (primeiro) await aplicarDesde(admin, pool, a, primeiro, limite, lote);
    } finally {
      await terminar(admin, a, lote.fechou);
    }
  }
  return andamento(await exigir(admin, a));
}

async function aplicarDesde(admin: SupabaseClient, pool: pg.Pool, a: Alvo, primeiro: Pego, limite: number, lote: { fechou: boolean }): Promise<void> {
  const { p, item } = primeiro;
  const op = operacaoDe(p.operacao);
  let aprovacao: Awaited<ReturnType<typeof conferirAprovacao>>;
  try {
    aprovacao = await comSinal(pool, a, item.id, () => conferirAprovacao(admin, pool, a, p, op, item.id));
  } catch (erro) {
    const volta = await seAindaVale(pool, a, p.tarefa_id, item.id, null, (db) => devolver(db, a, item.id));
    if (volta.motivo) lote.fechou = parar(volta.motivo);
    throw erro;
  }
  if (!aprovacao.ok) {
    const parada = aprovacao;
    const voltar = (refaz: boolean) =>
      seAindaVale(pool, a, p.tarefa_id, item.id, null, (db) => voltarParaRevisao(db, a, p, op, item.id, parada, refaz));
    const r = await voltar(true).catch((erro: unknown) => {
      if (recusouOTexto(erro)) return voltar(false);
      throw erro;
    });
    if (r.motivo) {
      lote.fechou = parar(r.motivo);
      return;
    }
    const volta = r.valor;
    if (!volta.parou) lote.fechou = await recusarOResto(admin, pool, a, primeiro, aprovacao.motivo);
    throw new RecusaDeProposta(aprovacao.motivo, { diferencas: aprovacao.diferencas, nova_proposta_id: volta.parou ? volta.nova : null });
  }

  const { op: operacao, ctx } = aprovacao;
  let pego: Pego | "ocupada" | null = primeiro;
  for (let n = 1; pego && pego !== "ocupada"; n += 1) {
    const deste: Pego = pego;
    const fim = await comSinal(pool, a, deste.item.id, () => aplicarItem(pool, a, operacao, ctx, deste.p, deste.item));
    lote.fechou = fim.fechou;
    if (!fim.seguir || n >= limite) return;
    pego = await pegarItem(admin, pool, a);
  }
}

/** Sem `seguir`: não deu para saber o que aconteceu, e insistir nos próximos só espalharia a dúvida. */
async function aplicarItem(
  pool: pg.Pool, a: Alvo, op: Operacao, ctx: CtxOperacao, p: LinhaDaProposta, item: ItemDaProposta,
): Promise<{ seguir: boolean; fechou: boolean }> {
  const fecharCom = async (situacao: string, motivo: string | null, recibo: Recibo | null = null) => ({
    seguir: true, fechou: await fecharItem(pool, a, item.id, situacao, motivo, recibo),
  });
  try {
    const conferencia = await op.conferir(ctx, p, item);
    if (!conferencia.ok) return await fecharCom(conferencia.situacao, conferencia.motivo);
  } catch (erro) {
    const recusa = recusaCerta(erro);
    if (recusa) return fecharCom("recusado", recusa);
    falha("a conferência do item falhou", a, erro, item.id);
    return { ...(await fecharCom("recusado", "conferencia_falhou")), seguir: false };
  }
  const vale = await seAindaVale(pool, a, p.tarefa_id, item.id, { userId: ctx.ator.userId, minimo: op.papelParaAprovar }, (db) =>
    db.query("update public.trabalhadores_itens set aplicando_desde = now() where organization_id = $1 and id = $2", [a.orgId, item.id]));
  if (vale.motivo) return { seguir: false, fechou: parar(vale.motivo) };
  let recibo: Recibo | null;
  try {
    recibo = await op.aplicar(ctx, p, item);
  } catch (erro) {
    recibo = await procurar(a, op, ctx, p, item);
    const recusa = recusaCerta(erro);
    if (!recibo && recusa) return fecharCom("recusado", await motivoDaRecusa(op, ctx, p, item, recusa));
    if (!recibo) {
      // Fica `aplicando`: a varredura o marca como incerto, e daí só quem achar o efeito decide.
      falha("não deu para saber se o item entrou", a, erro, item.id);
      return { seguir: false, fechou: false };
    }
  }
  return fecharCom("aplicado", null, recibo);
}

/** Recusada depois de gravar parte: "não entrou" seria mentira. */
const motivoDaRecusa = async (op: Operacao, ctx: CtxOperacao, p: LinhaDaProposta, item: ItemDaProposta, recusa: string) =>
  (await op.noAr?.(ctx, p, item)) === "parte" ? "ficou_pela_metade" : recusa;

async function procurar(a: Alvo, op: Operacao, ctx: CtxOperacao, p: LinhaDaProposta, item: ItemDaProposta): Promise<Recibo | null> {
  try {
    return await op.localizar(ctx, p, item);
  } catch (erro) {
    falha("a procura pelo efeito falhou", a, erro, item.id);
    return null;
  }
}

const emOutraSituacao = (erro: unknown) => erro instanceof Error && erro.message.includes("item_em_outra_situacao");

/** Quanto um item fica em dúvida antes de valer "não aconteceu". Achar o efeito vale na hora. */
const MINUTOS_EM_DUVIDA = 10;

/**
 * Item incerto só sai daqui de um jeito: achando, ou não, o efeito dele. Só se escreve para completar o que a queda
 * deixou pela metade; o que não começou não se tenta outra vez. Com o
 * sinal de quem aplica ainda chegando ninguém decide: a operação pode demorar e terminar depois.
 */
export async function resolverIncertos(admin: SupabaseClient, pool: pg.Pool, requestId: string, limite = 50): Promise<number> {
  // Todas as empresas de propósito: é o relógio da instalação. Cada item é relido dentro da empresa dele.
  const { rows } = await pool.query<{ organization_id: string; id: string; proposta_id: string; antigo: boolean }>(
    `select i.organization_id, i.id, i.proposta_id, coalesce(d.desde < now() - make_interval(mins => $2), false) as antigo
       from public.trabalhadores_itens i
       join public.trabalhadores_propostas p on p.organization_id = i.organization_id and p.id = i.proposta_id
       left join lateral (select max(v.created_at) as desde from public.trabalhadores_eventos v
                           where v.organization_id = i.organization_id and v.tarefa_id = p.tarefa_id
                             and v.tipo = 'item_incerto' and v.dados ->> 'item_id' = i.id::text) d on true
      where i.situacao = 'incerto' and ${COM_SINAL} is not true order by i.created_at limit $1`,
    [limite, MINUTOS_EM_DUVIDA],
  );
  let resolvidos = 0;
  for (const linha of rows) {
    const a: Alvo = { orgId: linha.organization_id, propostaId: linha.proposta_id, requestId };
    try {
      if (await resolverUm(admin, pool, a, linha.id, linha.antigo)) resolvidos += 1;
    } catch (erro) {
      // Outro relógio respondeu primeiro.
      if (emOutraSituacao(erro)) continue;
      falha("o item incerto continua sem resposta", a, erro, linha.id);
    }
  }
  return resolvidos;
}

async function resolverUm(admin: SupabaseClient, pool: pg.Pool, a: Alvo, itemId: string, antigo: boolean): Promise<boolean> {
  const p = await exigir(admin, a);
  const op = operacaoDe(p.operacao);
  const item = p.itens.find((i) => i.id === itemId);
  // A operação pode ter terminado desde a lista.
  if (!op || item?.situacao !== "incerto" || p.redigido_em) return false;
  const aprovacao = await aprovacaoDe(admin, a);
  const ctx: CtxOperacao = { admin, orgId: a.orgId, ator: { userId: aprovacao?.autor ?? NINGUEM }, requestId: a.requestId };
  const recibo = await op.localizar(ctx, p, item);
  if (!recibo && !antigo) return false;
  const noAr = recibo ? "tudo" : ((await op.noAr?.(ctx, p, item)) ?? "nada");
  // Já tinha recibo: a dúvida era sobre desfazer. Só se diz desfeito, ou no ar, o que se viu.
  const desfazendo = item.recibo !== null;
  if (noAr === "parte" && !desfazendo) return completar(admin, pool, a, op, p, item);
  const [situacao, motivo] =
    noAr === "tudo" ? ["aplicado", null]
    : noAr === "parte" ? ["aplicado", "mudou_desde_a_aplicacao"]
    : noAr === "nao_da_para_saber" ? ["recusado", "nao_da_para_saber"]
    : desfazendo ? ["revertido", null]
    : ["recusado", "nao_aconteceu"];
  const respondeu = await emTransacao(pool, async (db) => {
    await travarTarefa(db, a.orgId, p.tarefa_id);
    // Enquanto se procurava, quem aplica pode ter voltado a dar sinal: a resposta é dele.
    const { rowCount } = await db.query(
      `select 1 from public.trabalhadores_itens i where i.organization_id = $1 and i.id = $2 and i.situacao = 'incerto' and ${COM_SINAL} is not true for update`,
      [a.orgId, item.id],
    );
    if (!rowCount) return false;
    await db.query("select public.fn_trabalhadores_fechar_item($1, $2, $3, $4, $5)", [
      a.orgId, item.id, situacao, motivo, recibo && JSON.stringify(item.recibo ?? recibo),
    ]);
    return true;
  });
  if (respondeu) await terminar(admin, a, false);
  return respondeu;
}

/** O item em dúvida passa a ser de quem vai completá-lo. Com o sinal de outro ainda chegando, não passa. */
async function reservarIncerto(pool: pg.Pool, a: Alvo, itemId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update public.trabalhadores_itens i set aplicando_desde = now()
      where i.organization_id = $1 and i.id = $2 and i.situacao = 'incerto' and ${COM_SINAL} is not true`,
    [a.orgId, itemId],
  );
  return Boolean(rowCount);
}

/**
 * Completar o que a queda deixou pela metade é aplicar: o item é reservado e passa por tudo o que o caminho normal
 * confere. Se algo não vale mais, nada se escreve, e o item fecha dizendo que ficou pela metade. Falha de sistema deixa
 * a dúvida, e uma volta seguinte tenta de novo.
 */
async function completar(admin: SupabaseClient, pool: pg.Pool, a: Alvo, op: Operacao, p: LinhaDaProposta, item: ItemDaProposta): Promise<boolean> {
  if (!(await reservarIncerto(pool, a, item.id))) return false;
  await comSinal(pool, a, item.id, async () => {
    const r = await escreverOQueFalta(admin, pool, a, op, p, item);
    await fecharItem(pool, a, item.id, r.recibo ? "aplicado" : "recusado", r.motivo, r.recibo);
  });
  await terminar(admin, a, false);
  return true;
}

async function escreverOQueFalta(
  admin: SupabaseClient, pool: pg.Pool, a: Alvo, op: Operacao, p: LinhaDaProposta, item: ItemDaProposta,
): Promise<{ recibo: Recibo; motivo: null } | { recibo: null; motivo: string }> {
  const parou = { recibo: null, motivo: "ficou_pela_metade" };
  const aprovacao = await conferirAprovacao(admin, pool, a, p, op, item.id, true);
  if (!aprovacao.ok) return parou;
  const { ctx } = aprovacao;
  try {
    if (!(await op.conferir(ctx, p, item)).ok) return parou;
    const quem = { userId: ctx.ator.userId, minimo: op.papelParaAprovar };
    if (await emTransacao(pool, (db) => oQueMudou(db, a, p.tarefa_id, item.id, quem))) return parou;
    return { recibo: await op.aplicar(ctx, p, item), motivo: null };
  } catch (erro) {
    const recusa = recusaCerta(erro);
    if (!recusa) throw erro;
    const recibo = await op.localizar(ctx, p, item);
    return recibo ? { recibo, motivo: null } : { recibo, motivo: await motivoDaRecusa(op, ctx, p, item, recusa) };
  }
}

/** Reserva um item para desfazer. `ocupada`: outra chamada está com algum. A recusa diz por que não dá mais. */
const pegarParaDesfazer = (
  pool: pg.Pool, a: Alvo, p: LinhaDaProposta, itemId: string, quem: { userId: string; minimo: Role },
): Promise<"pego" | "ocupada" | RecusaDeProposta> =>
  emTransacao(pool, async (db) => {
    await travarTarefa(db, a.orgId, p.tarefa_id);
    if (await ocupada(db, a)) return "ocupada";
    const { rows } = await db.query<{ redigida: boolean; ligada: boolean; saiu: boolean; papel: Role | null }>(
      `select p.redigido_em is not null as redigida, public.fn_trabalhadores_empresa_ligada($1) as ligada,
              u.revoked_at is not null as saiu, u.role as papel
         from public.trabalhadores_itens i
         join public.trabalhadores_propostas p on p.organization_id = i.organization_id and p.id = i.proposta_id
         left join public.user_organizations u on u.organization_id = i.organization_id and u.user_id = $3
        where i.organization_id = $1 and i.id = $2 and i.situacao = 'aplicado'`,
      [a.orgId, itemId, quem.userId],
    );
    const v = rows[0];
    if (!v) return "ocupada";
    if (v.redigida) return new RecusaDeProposta("sem_volta");
    if (!v.ligada) return new RecusaDeProposta("empresa_desligada");
    // Sem vínculo é o suporte da plataforma: a rota já conferiu.
    if (v.saiu || (v.papel && !roleAtLeast(v.papel, quem.minimo))) return new RecusaDeProposta("papel_insuficiente");
    await db.query("select public.fn_trabalhadores_fechar_item($1, $2, 'revertendo', null, null)", [a.orgId, itemId]);
    return "pego";
  });

/** Desfaz o que entrou, do último para o primeiro, só onde ninguém mexeu depois. Um de cada vez, como aplicar. */
export async function reverterProposta(
  admin: SupabaseClient, pool: pg.Pool, a: Alvo, quem: { userId: string; role: Role },
): Promise<AndamentoDaProposta> {
  const p = await exigir(admin, a);
  const op = operacaoDe(p.operacao);
  if (!op?.reverter || !p.reversivel || p.redigido_em) throw new RecusaDeProposta("sem_volta");
  if (!roleAtLeast(quem.role, op.papelParaAprovar)) throw new RecusaDeProposta("papel_insuficiente");
  if (await emTransacao(pool, (db) => ocupada(db, a))) return andamento(await exigir(admin, a));
  const reverter = op.reverter;
  const aplicados = p.itens.filter((i) => i.situacao === "aplicado").reverse();
  if (!["aplicada", "aplicada_em_parte"].includes(p.situacao) || aplicados.length === 0) throw new RecusaDeProposta("nada_a_aplicar");

  const ctx: CtxOperacao = { admin, orgId: a.orgId, ator: { userId: quem.userId }, requestId: a.requestId };
  let desfeitos = 0;
  let motivo: string | null = null;
  let recusa: RecusaDeProposta | null = null;
  for (const item of aplicados) {
    if (!(await op.localizar(ctx, p, item))) {
      // Sumiu porque outra chamada já desfez, ou porque alguém mexeu?
      if ((await exigir(admin, a)).itens.find((i) => i.id === item.id)?.situacao !== "aplicado") break;
      motivo = "mudou_desde_a_aplicacao";
      continue;
    }
    const vez = await pegarParaDesfazer(pool, a, p, item.id, { userId: quem.userId, minimo: op.papelParaAprovar });
    // Outra chamada já está desfazendo: ela segue até o fim.
    if (vez === "ocupada") break;
    if (vez !== "pego") {
      recusa = vez;
      break;
    }
    let desfeito: Recibo | null = null;
    try {
      desfeito = await comSinal(pool, a, item.id, () => reverter(ctx, p, item));
    } catch (erro) {
      const ainda = await procurar(a, op, ctx, p, item);
      const certa = recusaCerta(erro);
      // Quem recusa porque mudou não gravou nada, mesmo que o valor achado agora já seja o de outra pessoa.
      if (certa && (ainda || certa === "mudou_desde_a_aplicacao")) {
        motivo = certa;
        await fechar(admin, a.orgId, item.id, "aplicado", certa);
        continue;
      }
      falha("não deu para saber se o item foi desfeito", a, erro, item.id);
      break;
    }
    await fechar(admin, a.orgId, item.id, "revertido", null, {
      ...item.recibo!, detalhe: { ...item.recibo!.detalhe, desfeito: { alvo_id: desfeito.alvo_id, versao: desfeito.versao ?? null } },
    });
    desfeitos += 1;
  }
  await terminar(admin, a, false);
  if (desfeitos === 0 && recusa) throw recusa;
  if (desfeitos === 0 && motivo === MODELO_FORA_DO_PLANO) throw new RecusaDeProposta(MODELO_FORA_DO_PLANO);
  if (desfeitos === 0 && motivo) throw new RecusaDeProposta("mudou_desde_a_aplicacao", { motivo });
  const fim = await exigir(admin, a);
  if (desfeitos > 0) auditar({ ...a, userId: quem.userId }, "proposal_reverted", p.id, { operacao: p.operacao, situacao: fim.situacao, desfeitos });
  return andamento(fim);
}

/** Uma volta do relógio: o que foi aprovado e ainda não entrou, e o que ficou em dúvida. */
export async function andarPropostas(admin: SupabaseClient, pool: pg.Pool, requestId: string): Promise<{ aplicados: number; resolvidos: number }> {
  const resolvidos = await resolverIncertos(admin, pool, requestId);
  const { rows } = await pool.query<{ organization_id: string; id: string }>(
    `select p.organization_id, p.id from public.trabalhadores_propostas p
      where p.situacao in ('aprovada', 'aplicando') and p.redigido_em is null and p.valida_ate > now()
        and public.fn_trabalhadores_empresa_ligada(p.organization_id)
        and exists (select 1 from public.trabalhadores_itens i where i.organization_id = p.organization_id and i.proposta_id = p.id and i.situacao = 'pendente')
      order by p.created_at limit 10`,
  );
  let aplicados = 0;
  for (const linha of rows) {
    const a: Alvo = { orgId: linha.organization_id, propostaId: linha.id, requestId };
    try {
      const antes = andamento(await exigir(admin, a)).aplicados;
      aplicados += (await aplicarProposta(admin, pool, a)).aplicados - antes;
    } catch (erro) {
      if (!(erro instanceof RecusaDeProposta)) falha("a proposta não andou nesta volta", a, erro);
    }
  }
  return { aplicados, resolvidos };
}
