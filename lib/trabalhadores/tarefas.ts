import type { SupabaseClient } from "@supabase/supabase-js";

import { nomeDoCanal } from "@/lib/channels/estado";
import { codificarPagina, lerPagina } from "@/lib/cadencias/paginacao";
import { nomeDoContato, type ContatoNomeavel } from "@/lib/contacts/rotulo-do-contato";
import { portaDaAplicacao } from "@/lib/db";
import { pessoaisEntre } from "@/lib/inbox/contato-e-pessoal";
import { dataNoFuso } from "@/lib/relatorios/janela";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

import {
  CAUSAS_DA_FALHA,
  LIMITES,
  TAREFA_ENCERRADA,
  type Autonomia,
  type ChaveDeOperacao,
  type CriarTarefa,
  type Mandato,
  type Modalidade,
  type ModoDeLeitura,
  type MotivoDeEncerramento,
  type OrigemDaTarefa,
  type Prioridade,
  type Programa,
  type SituacaoDaExecucao,
  type SituacaoDaProposta,
  type SituacaoDaTarefa,
  type SituacaoDoItem,
  type TipoDeComentario,
  type TipoDeEntrega,
  type TipoDeTarefa,
  type TipoDeVinculo,
} from "./contratos";
import { oQueFaltaParaComecar } from "./contas";
import { testeQueVolta } from "./ensaio/volta";
import { chamar, ErroDeTrabalhador, ler } from "./modulo";
import { fusoDaEmpresa } from "./modulo-configuracao";
import { comEfeito, semConfirmacao } from "./propostas/comum";
import { conversaDoAssistenteSchema } from "./respostas";
import type {
  AcaoDaTarefa,
  ComentarioDaTarefa,
  Consumo,
  EntregaDaTarefa,
  ExecucaoDaTarefa,
  FiltroDeTarefa,
  Pagina,
  PedidoDeAcao,
  PendenciasDaTarefa,
  PropostaResumo,
  Referencia,
  TarefaDetalhe,
  TarefaDoAssistente,
  TarefaLigada,
  TarefaMudou,
  TarefaResumo,
  VinculoDaTarefa,
} from "./respostas";

// ── Criar e mudar ────────────────────────────────────────────────────────────

export interface PedidoDeTarefa {
  orgId: string;
  /** Quem responde pela tarefa: sessão, dono do token ou autor da tarefa principal. Nunca vem do corpo. */
  autor: string;
  origem: OrigemDaTarefa;
  origemId?: string;
  /** Só o trabalhador que delega: a tarefa principal e a execução em andamento dele. */
  mae?: { tarefaId: string; execucaoId: string };
  assistenteConversa?: Record<string, unknown>;
  dados: Partial<CriarTarefa> & Pick<CriarTarefa, "titulo" | "pedido" | "tipo">;
}

/** Pedido feito por alguém com sessão: só ele autoriza mudança sem revisão. */
const DE_PESSOA_NA_TELA: ReadonlySet<OrigemDaTarefa> = new Set(["pessoa", "relatorio_do_dia", "assistente"]);

/** A única porta de criação: tela, API, assistente, relatório do dia, achado e delegação passam por aqui. */
export async function criarTarefaDeTrabalhador(admin: SupabaseClient, p: PedidoDeTarefa): Promise<string> {
  if (p.dados.mandato && !DE_PESSOA_NA_TELA.has(p.origem)) throw new ErroDeTrabalhador("mandato_so_da_pessoa");
  if (p.dados.trabalhador_id) await conferirTitular(admin, p.orgId, p.autor, p.dados.trabalhador_id);
  return chamar<string>(admin, "fn_trabalhadores_criar_tarefa", {
    p_org: p.orgId,
    p_autor: p.autor,
    p_dados: {
      ...p.dados,
      origem: p.origem,
      origem_id: p.origemId ?? null,
      tarefa_mae_id: p.mae?.tarefaId ?? null,
      execucao_mae_id: p.mae?.execucaoId ?? null,
      assistente_conversa: p.assistenteConversa ?? null,
    },
  });
}

/** Trabalhador que usa o login de uma pessoa só trabalha para ela. A execução confere de novo ao começar. */
export async function conferirTitular(admin: SupabaseClient, orgId: string, autor: string, trabalhadorId: string): Promise<void> {
  const q = await ler<{ programa: Programa; modalidade: Modalidade } | null>(
    admin
      .from("trabalhadores_equipe")
      .select("programa, modalidade")
      .eq("organization_id", orgId)
      .eq("id", trabalhadorId)
      .maybeSingle(),
    "trabalhadores_equipe",
  );
  if (q?.modalidade !== "conta") return;
  // Um login por programa na instalação: no máximo uma linha.
  const conta = await ler<{ titular: string } | null>(
    admin
      .from("trabalhadores_contas")
      .select("titular")
      .eq("organization_id", orgId)
      .eq("programa", q.programa)
      .eq("modalidade", "conta")
      .neq("situacao", "desconectada")
      .maybeSingle(),
    "trabalhadores_contas",
  );
  if (conta && conta.titular !== autor) throw new ErroDeTrabalhador("conta_de_outra_pessoa", conta.titular);
}

/** O nome de quem conectou a conta que barrou o pedido. `null`: não dá para afirmar quem é. */
export async function quemConectou(admin: SupabaseClient, orgId: string, autor: string, titular?: string): Promise<string | null> {
  let titulares = [titular ?? null];
  if (!titular) {
    const alheias = await ler<Array<{ titular: string }>>(
      admin
        .from("trabalhadores_contas")
        .select("titular")
        .eq("organization_id", orgId)
        .eq("modalidade", "conta")
        .neq("situacao", "desconectada")
        .neq("titular", autor),
      "trabalhadores_contas",
    );
    titulares = unicos(alheias.map((c) => c.titular));
  }
  const [unico] = titulares;
  if (!unico || titulares.length > 1) return null;
  return (await nomesDosAtendentesCom(admin, orgId, [unico])).get(unico) ?? null;
}

/** Quem faz a tarefa andar de novo responde pela execução que se abre. Devolve o tipo da tarefa. */
export async function conferirTitularDaTarefa(admin: SupabaseClient, orgId: string, autor: string, tarefaId: string): Promise<TipoDeTarefa | null> {
  const t = await ler<{ trabalhador_id: string | null; tipo: TipoDeTarefa } | null>(
    admin.from("trabalhadores_tarefas").select("trabalhador_id, tipo").eq("organization_id", orgId).eq("id", tarefaId).maybeSingle(),
    "trabalhadores_tarefas",
  );
  // Contribuir não abre execução: nenhuma conta é usada.
  if (t?.trabalhador_id && t.tipo !== "contribuir") await conferirTitular(admin, orgId, autor, t.trabalhador_id);
  return t?.tipo ?? null;
}

export async function mudarTarefa(
  admin: SupabaseClient,
  orgId: string,
  autor: string,
  tarefaId: string,
  pedido: PedidoDeAcao,
): Promise<TarefaMudou> {
  if (pedido.trabalhador_id) await conferirTitular(admin, orgId, autor, pedido.trabalhador_id);
  else if (pedido.acao === "retomar") await conferirTitularDaTarefa(admin, orgId, autor, tarefaId);
  const situacao = await chamar<SituacaoDaTarefa>(admin, "fn_trabalhadores_mudar", {
    p_org: orgId,
    p_tarefa: tarefaId,
    p_acao: pedido.trabalhador_id ? `atribuir:${pedido.trabalhador_id}` : pedido.acao,
    p_autor: autor,
  });
  return { id: tarefaId, situacao };
}

/** Espelha `fn_trabalhadores_mudar`: a tela só oferece o que o banco aceitaria agora. */
export function acoesPermitidas(situacao: SituacaoDaTarefa, motivo: string | null): AcaoDaTarefa[] {
  switch (situacao) {
    case "concluida":
    case "cancelada":
      return [];
    case "falhou":
      return ["retomar", "atribuir"];
    case "pausada":
      return ["retomar", "cancelar", "atribuir"];
    case "em_execucao":
      return ["pausar", "cancelar"];
    case "bloqueada":
      return motivo === "dependencia_falhou" ? ["retomar", "pausar", "cancelar", "atribuir"] : ["pausar", "cancelar", "atribuir"];
    default:
      return ["pausar", "cancelar", "atribuir"];
  }
}

// ── Ler ──────────────────────────────────────────────────────────────────────

export const unicos = (ids: Array<string | null>) => [...new Set(ids.filter((id): id is string => id !== null))];

export async function nomesDosTrabalhadores(
  admin: SupabaseClient,
  orgId: string,
  ids: Array<string | null>,
): Promise<Map<string, string>> {
  const procurados = unicos(ids);
  if (procurados.length === 0) return new Map();
  const linhas = await ler<Array<{ id: string; nome: string }>>(
    admin.from("trabalhadores_equipe").select("id, nome").eq("organization_id", orgId).in("id", procurados),
    "trabalhadores_equipe",
  );
  return new Map(linhas.map((l) => [l.id, l.nome]));
}

/** Id do canal ou do funil → nome. O que foi apagado ou é de outra empresa fica de fora. */
export async function nomesDoRecorte(
  admin: SupabaseClient,
  orgId: string,
  recortes: Array<{ canal_id?: string | null; pipeline_id?: string | null }>,
): Promise<Map<string, string>> {
  const canais = unicos(recortes.map((r) => r.canal_id ?? null));
  const funis = unicos(recortes.map((r) => r.pipeline_id ?? null));
  const [doCanal, doFunil] = await Promise.all([
    canais.length === 0
      ? []
      : ler<Array<{ id: string; display_name: string | null; phone_number: string | null }>>(
          admin.from("channel_sessions").select("id, display_name, phone_number").eq("organization_id", orgId).in("id", canais),
          "channel_sessions",
        ),
    funis.length === 0
      ? []
      : ler<Array<{ id: string; name: string }>>(
          admin.from("crm_pipelines").select("id, name").eq("organization_id", orgId).in("id", funis),
          "crm_pipelines",
        ),
  ]);
  return new Map([
    ...doCanal.map((c) => [c.id, nomeDoCanal(c)] as const),
    ...doFunil.map((f) => [f.id, f.name] as const),
  ]);
}

export const referencia = (id: string | null, nomes: Map<string, string | null>): Referencia | null =>
  id ? { id, nome: nomes.get(id) ?? null } : null;

export const COLUNAS_DO_RESUMO =
  "id, titulo, tipo, situacao, motivo, prioridade, prazo_em, origem, trabalhador_id, criada_por, tarefa_mae_id, created_at, atualizada_em, encerrada_em";

export interface LinhaDeTarefa {
  id: string;
  titulo: string | null;
  tipo: TipoDeTarefa;
  situacao: SituacaoDaTarefa;
  motivo: MotivoDeEncerramento | null;
  prioridade: Prioridade;
  prazo_em: string | null;
  origem: OrigemDaTarefa;
  trabalhador_id: string | null;
  criada_por: string | null;
  tarefa_mae_id: string | null;
  created_at: string;
  atualizada_em: string;
  encerrada_em: string | null;
}

/** Perguntas sem resposta das tarefas dadas. */
export async function perguntasAbertas(
  admin: SupabaseClient,
  orgId: string,
  tarefas: string[],
): Promise<Array<{ id: string; tarefa_id: string; texto: string | null; redigido_em: string | null; created_at: string }>> {
  if (tarefas.length === 0) return [];
  const linhas = await ler<
    Array<{ id: string; tarefa_id: string; tipo: TipoDeComentario; texto: string; responde_a: string | null; redigido_em: string | null; created_at: string }>
  >(
    admin
      .from("trabalhadores_comentarios")
      .select("id, tarefa_id, tipo, texto, responde_a, redigido_em, created_at")
      .eq("organization_id", orgId)
      .in("tarefa_id", tarefas)
      .in("tipo", ["pergunta", "resposta"])
      .order("created_at", { ascending: false })
      .limit(1000),
    "trabalhadores_comentarios",
  );
  const respondidas = new Set(linhas.filter((l) => l.tipo === "resposta").map((l) => l.responde_a));
  return linhas.filter((l) => l.tipo === "pergunta" && !respondidas.has(l.id));
}

export async function montarResumos(admin: SupabaseClient, orgId: string, linhas: LinhaDeTarefa[]): Promise<TarefaResumo[]> {
  if (linhas.length === 0) return [];
  const ids = linhas.map((l) => l.id);
  // Contribuir é feito pela pessoa: não espera trabalhador, programa nem conta.
  const espera = (l: LinhaDeTarefa) => l.situacao === "na_fila" && l.tipo !== "contribuir";
  const [pessoas, trabalhadores, filhas, pendencias, faltas] = await Promise.all([
    nomesDosAtendentesCom(admin, orgId, linhas.map((l) => l.criada_por)),
    nomesDosTrabalhadores(admin, orgId, linhas.map((l) => l.trabalhador_id)),
    ler<Array<{ tarefa_mae_id: string; situacao: SituacaoDaTarefa }>>(
      admin.from("trabalhadores_tarefas").select("tarefa_mae_id, situacao").eq("organization_id", orgId).in("tarefa_mae_id", ids),
      "trabalhadores_tarefas",
    ),
    pendenciasDasTarefas(orgId, ids),
    oQueFaltaParaComecar(admin, orgId, unicos(linhas.filter(espera).map((l) => l.trabalhador_id))),
  ]);
  const comHora = linhas.filter((l) => espera(l) && l.trabalhador_id && faltas.get(l.trabalhador_id)?.ate).map((l) => l.id);
  const autores = comHora.length === 0 ? [] : await ler<Array<{ tarefa_id: string; autor: string | null }>>(
    admin.from("trabalhadores_execucoes").select("tarefa_id, autor").eq("organization_id", orgId).eq("situacao", "na_fila").in("tarefa_id", comHora),
    "trabalhadores_execucoes",
  );
  return linhas.map((l) => {
    const dela = filhas.filter((f) => f.tarefa_mae_id === l.id);
    const falta = espera(l) && l.trabalhador_id ? faltas.get(l.trabalhador_id) : undefined;
    return {
      id: l.id,
      titulo: l.titulo,
      tipo: l.tipo,
      situacao: l.situacao,
      motivo: l.motivo,
      prioridade: l.prioridade,
      prazo_em: l.prazo_em,
      origem: l.origem,
      trabalhador: referencia(l.trabalhador_id, trabalhadores),
      autor: referencia(l.criada_por, pessoas),
      tarefa_mae_id: l.tarefa_mae_id,
      filhas_total: dela.length,
      filhas_encerradas: dela.filter((f) => TAREFA_ENCERRADA.includes(f.situacao)).length,
      ...(pendencias.get(l.id) ?? SEM_PENDENCIA),
      falta: !espera(l) ? null : l.trabalhador_id ? (falta?.falta ?? null) : "sem_trabalhador",
      falta_ate: falta?.ate && autores.some((a) => a.tarefa_id === l.id && a.autor === falta.titular) ? falta.ate : null,
      criada_em: l.created_at,
      atualizada_em: l.atualizada_em,
      encerrada_em: l.encerrada_em,
    };
  });
}

export interface FiltrosDaLista {
  filtro: FiltroDeTarefa;
  situacao?: SituacaoDaTarefa;
  trabalhador_id?: string;
  busca?: string;
  raiz?: boolean;
  cursor?: string;
  limit: number;
}

/** O que segura a tarefa `t`. O resumo conta e os filtros perguntam se existe: a regra é escrita uma vez só. */
const PROPOSTAS = `from public.trabalhadores_propostas p where p.organization_id = t.organization_id and p.tarefa_id = t.id`;
const A_DECIDIR = `${PROPOSTAS} and p.situacao = 'em_revisao'`;
const A_APLICAR = `${PROPOSTAS} and p.situacao in ('aprovada', 'aplicando')`;
const A_CONFERIR = `from public.trabalhadores_itens i
  join public.trabalhadores_propostas p on p.organization_id = i.organization_id and p.id = i.proposta_id
 where p.organization_id = t.organization_id and p.tarefa_id = t.id and i.situacao = 'incerto'`;
const A_RESPONDER = `from public.trabalhadores_comentarios q
 where q.organization_id = t.organization_id and q.tarefa_id = t.id and q.tipo = 'pergunta'
   and not exists (select 1 from public.trabalhadores_comentarios r
                    where r.organization_id = q.organization_id and r.tarefa_id = q.tarefa_id
                      and r.responde_a = q.id and r.tipo = 'resposta')`;

/**
 * Proposta a decidir, pergunta sem resposta ou mudança sem confirmação, em qualquer tarefa aberta. A mesma regra no
 * contador do menu, em "Minhas decisões", no Início e em `esperaVoce`; a proposta a decidir é a que Aprovações lista.
 */
const ESPERA_VOCE = `(exists (select 1 ${A_DECIDIR}) or exists (select 1 ${A_RESPONDER}) or exists (select 1 ${A_CONFERIR}))`;
const ABERTA = "t.organization_id = $1 and t.situacao <> all($2::text[])";
type FiltroPorPendencia = Exclude<FiltroDeTarefa, "todas">;
/** A mesma regra da coluna no quadro (`colunaDe`): o que espera a pessoa está só com ela, seja qual for a situação. */
const CONDICAO: Record<FiltroPorPendencia, string> = {
  minhas_decisoes: ESPERA_VOCE,
  bloqueadas: `t.situacao = 'bloqueada' and not ${ESPERA_VOCE}`,
  // Em revisão sem nada para a pessoa é o sistema trabalhando (`comOSistema`).
  em_execucao: `t.situacao in ('em_execucao', 'em_revisao') and not ${ESPERA_VOCE}`,
  acompanhando: `t.situacao = 'acompanhando' and not ${ESPERA_VOCE}`,
};

const SEM_PENDENCIA: PendenciasDaTarefa = { decisoes_pendentes: 0, sem_confirmacao: 0, aplicando: false };

async function pendenciasDasTarefas(orgId: string, ids: string[]): Promise<Map<string, PendenciasDaTarefa>> {
  if (ids.length === 0) return new Map();
  const linhas = await portaDaAplicacao().query<PendenciasDaTarefa & { id: string }>(
    `select t.id, ((select count(*) ${A_DECIDIR}) + (select count(*) ${A_RESPONDER}))::int as decisoes_pendentes,
            (select count(*) ${A_CONFERIR})::int as sem_confirmacao, exists (select 1 ${A_APLICAR}) as aplicando
       from public.trabalhadores_tarefas t where t.organization_id = $1 and t.id = any($2::uuid[])`,
    [orgId, ids],
  );
  return new Map(linhas.map(({ id, ...pendencias }) => [id, pendencias]));
}

/** As propostas com mudança que o sistema não sabe se entrou, ou se foi desfeita. */
export async function propostasSemConfirmacao(
  orgId: string,
  tarefas: string[],
): Promise<Array<{ id: string; tarefa_id: string; titulo: string; redigido_em: string | null; created_at: string }>> {
  if (tarefas.length === 0) return [];
  return portaDaAplicacao().query(
    `select p.id, p.tarefa_id, p.titulo, p.redigido_em, p.created_at from public.trabalhadores_propostas p
      where p.organization_id = $1 and p.tarefa_id = any($2::uuid[])
        and exists (select 1 from public.trabalhadores_itens i
                     where i.organization_id = p.organization_id and i.proposta_id = p.id and i.situacao = 'incerto')`,
    [orgId, tarefas],
  );
}

/** Só o número, para o contador do menu, que pergunta a cada minuto. */
export async function contarDecisoesPendentes(orgId: string): Promise<{ total: number }> {
  const linha = await portaDaAplicacao().queryOne<{ total: number }>(
    `select count(*)::int as total from public.trabalhadores_tarefas t where ${ABERTA} and ${ESPERA_VOCE}`,
    [orgId, TAREFA_ENCERRADA],
  );
  return { total: linha?.total ?? 0 };
}

const parecidoCom = (busca: string) => `%${busca.replace(/[\\%_]/g, "\\$&")}%`;

/** As tarefas abertas do filtro, da mais nova para a mais antiga. `total` conta a partir do cursor. */
export async function tarefasPorPendencia(
  orgId: string,
  filtro: FiltroPorPendencia,
  f: Omit<FiltrosDaLista, "filtro" | "cursor">,
  depois: ReturnType<typeof lerPagina> = null,
): Promise<{ linhas: LinhaDeTarefa[]; total: number }> {
  const achadas = await portaDaAplicacao().query<{ linha: LinhaDeTarefa; total: number }>(
    `select to_jsonb(x) - 'total' as linha, x.total from (
       select ${COLUNAS_DO_RESUMO}, (count(*) over ())::int as total
         from public.trabalhadores_tarefas t
        where ${ABERTA} and ${CONDICAO[filtro]}
          and ($3::text is null or t.situacao = $3) and ($4::uuid is null or t.trabalhador_id = $4)
          and ($5::text is null or t.titulo ilike $5) and (not $6::boolean or t.tarefa_mae_id is null)
          and ($7::timestamptz is null or (t.created_at, t.id) < ($7, $8::uuid))
        order by t.created_at desc, t.id desc limit $9) x
      order by x.created_at desc, x.id desc`,
    [
      orgId, TAREFA_ENCERRADA, f.situacao ?? null, f.trabalhador_id ?? null, f.busca ? parecidoCom(f.busca) : null,
      f.raiz ?? false, depois?.instante ?? null, depois?.id ?? null, f.limit,
    ],
  );
  return { linhas: achadas.map((a) => a.linha), total: achadas[0]?.total ?? 0 };
}

async function tarefasDoFiltro(
  admin: SupabaseClient,
  orgId: string,
  f: FiltrosDaLista,
  depois: ReturnType<typeof lerPagina>,
): Promise<{ linhas: LinhaDeTarefa[]; total: number | undefined }> {
  if (f.filtro !== "todas") return tarefasPorPendencia(orgId, f.filtro, f, depois);
  let consulta = admin.from("trabalhadores_tarefas").select(COLUNAS_DO_RESUMO, { count: "exact" }).eq("organization_id", orgId);
  if (f.situacao) consulta = consulta.eq("situacao", f.situacao);
  if (f.trabalhador_id) consulta = consulta.eq("trabalhador_id", f.trabalhador_id);
  if (f.busca) consulta = consulta.ilike("titulo", parecidoCom(f.busca));
  if (f.raiz) consulta = consulta.is("tarefa_mae_id", null);
  if (depois) {
    consulta = consulta.or(`created_at.lt.${depois.instante},and(created_at.eq.${depois.instante},id.lt.${depois.id})`);
  }
  const { data, error, count } = await consulta
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(f.limit);
  if (error) throw new Error(`trabalhadores_tarefas: ${error.message}`);
  return { linhas: data as LinhaDeTarefa[], total: count ?? undefined };
}

export async function listarTarefas(admin: SupabaseClient, orgId: string, f: FiltrosDaLista): Promise<Required<Pagina<TarefaResumo>>> {
  const depois = f.cursor ? lerPagina(f.cursor) : null;
  const { linhas, total } = await tarefasDoFiltro(admin, orgId, { ...f, limit: f.limit + 1 }, depois);
  const pagina = linhas.slice(0, f.limit);
  const ultima = pagina[pagina.length - 1];
  const tem_mais = linhas.length > f.limit;
  const [resumos, sobre] = await Promise.all([montarResumos(admin, orgId, pagina), sobreAsTarefas(admin, orgId, pagina.map((l) => l.id))]);
  return {
    data: resumos.map((r) => ({ ...r, sobre: sobre.get(r.id) ?? null })),
    meta: {
      has_more: tem_mais,
      cursor: tem_mais && ultima ? codificarPagina(ultima.created_at, ultima.id) : null,
      // Com cursor, a contagem é só do que falta: não é o total que a tela mostra.
      ...(depois ? {} : { total }),
    },
  };
}

interface LinhaDeExecucao {
  id: string;
  tentativa: number;
  situacao: SituacaoDaExecucao;
  motivo_falha: MotivoDeEncerramento | null;
  programa: Programa | null;
  modalidade: Modalidade | null;
  modelo: string | null;
  chamadas: number;
  teto_de_chamadas: number | null;
  entrada: number;
  entrada_em_cache: number;
  saida: number;
  custo_microdolares: number | null;
  continua_de: string | null;
  ultimo_sinal_em: string | null;
  prazo_em: string | null;
  created_at: string;
  iniciada_em: string | null;
  terminada_em: string | null;
}

function consumoDe(e: LinhaDeExecucao): Consumo {
  const medido = e.entrada + e.saida > 0;
  return {
    entrada: medido ? e.entrada : null,
    entrada_em_cache: medido ? e.entrada_em_cache : null,
    saida: medido ? e.saida : null,
    custo_microdolares: e.custo_microdolares,
    chamadas: e.chamadas,
    duracao_segundos:
      e.iniciada_em && e.terminada_em ? Math.round((new Date(e.terminada_em).getTime() - new Date(e.iniciada_em).getTime()) / 1000) : null,
  };
}

export function somarConsumo(partes: Consumo[]): Consumo {
  const soma = (campo: keyof Consumo) =>
    partes.reduce<number | null>((total, p) => (p[campo] === null ? total : (total ?? 0) + p[campo]), null);
  return {
    entrada: soma("entrada"),
    entrada_em_cache: soma("entrada_em_cache"),
    saida: soma("saida"),
    custo_microdolares: soma("custo_microdolares"),
    chamadas: soma("chamadas") ?? 0,
    duracao_segundos: soma("duracao_segundos"),
  };
}

interface LinhaDoDetalhe extends LinhaDeTarefa {
  pedido: string;
  objetivo: string | null;
  criterio: string | null;
  resumo_final: string | null;
  redigido_em: string | null;
  autonomia: Autonomia | null;
  periodo_inicio: string | null;
  periodo_fim: string | null;
  modo_de_leitura: ModoDeLeitura | null;
  verba_centavos: number | null;
  gasto_microdolares: number;
  mandato: Mandato | null;
  rotina_id: string | null;
  origem_id: string | null;
  evento_seq: number;
  canal_id: string | null;
  pipeline_id: string | null;
  limitada_a_canal: boolean;
  limitada_a_funil: boolean;
  assistente_conversa: unknown;
}

/** O que o executor disse de cada falha do programa (`receberFim`). */
async function causasDasFalhas(admin: SupabaseClient, orgId: string, execucoes: string[]): Promise<Map<string, ExecucaoDaTarefa["causa"]>> {
  if (execucoes.length === 0) return new Map();
  const avisos = await ler<Array<{ execucao_id: string; dados: { motivo?: unknown; numero?: number } }>>(
    admin.from("trabalhadores_eventos").select("execucao_id, dados").eq("organization_id", orgId).eq("tipo", "aviso").in("execucao_id", execucoes),
    "trabalhadores_eventos",
  );
  return new Map(
    avisos.map(({ execucao_id, dados }) => {
      const codigo = CAUSAS_DA_FALHA.find((c) => c === dados.motivo);
      return [execucao_id, codigo ? { codigo, numero: dados.numero ?? null } : null];
    }),
  );
}

/** Com quem se está falando: o token de integração não recebe nome de cliente. */
export interface QuemVe {
  papelDeAdmin: boolean;
  porToken: boolean;
  /** A pessoa com sessão. Sem ela, o que é só de quem pediu não aparece. */
  pessoa?: string;
}

export async function detalheDaTarefa(admin: SupabaseClient, orgId: string, id: string, quem: QuemVe): Promise<TarefaDetalhe> {
  const t = await ler<LinhaDoDetalhe | null>(
    admin
      .from("trabalhadores_tarefas")
      .select(
        `${COLUNAS_DO_RESUMO}, pedido, objetivo, criterio, resumo_final, redigido_em, autonomia, periodo_inicio, periodo_fim, modo_de_leitura, verba_centavos, gasto_microdolares, mandato, rotina_id, origem_id, evento_seq, canal_id, pipeline_id, limitada_a_canal, limitada_a_funil, assistente_conversa`,
      )
      .eq("organization_id", orgId)
      .eq("id", id)
      .maybeSingle(),
    "trabalhadores_tarefas",
  );
  if (!t) throw new ErroDeTrabalhador("tarefa_inexistente");
  const daTarefa = (tabela: string, colunas: string) =>
    admin.from(tabela).select(colunas).eq("organization_id", orgId).eq("tarefa_id", id);
  const nomeadas = async (ids: string[]): Promise<TarefaLigada[]> => {
    if (ids.length === 0) return [];
    const [ligadas, pendencias] = await Promise.all([
      ler<Array<{ id: string; titulo: string | null; situacao: SituacaoDaTarefa }>>(
        admin.from("trabalhadores_tarefas").select("id, titulo, situacao").eq("organization_id", orgId).in("id", ids),
        "trabalhadores_tarefas",
      ),
      pendenciasDasTarefas(orgId, ids),
    ]);
    return ligadas.map((l) => ({ ...l, ...(pendencias.get(l.id) ?? SEM_PENDENCIA) }));
  };

  const [fuso, linhasFilhas, antes, depois, vinculos, comentarios, entregas, propostas, execucoes, teste, rotina] = await Promise.all([
    fusoDaEmpresa(admin, orgId),
    ler<LinhaDeTarefa[]>(
      admin
        .from("trabalhadores_tarefas")
        .select(COLUNAS_DO_RESUMO)
        .eq("organization_id", orgId)
        .eq("tarefa_mae_id", id)
        .order("created_at", { ascending: true }),
      "trabalhadores_tarefas",
    ),
    ler<Array<{ depende_de_id: string }>>(daTarefa("trabalhadores_dependencias", "depende_de_id"), "trabalhadores_dependencias"),
    ler<Array<{ tarefa_id: string }>>(
      admin.from("trabalhadores_dependencias").select("tarefa_id").eq("organization_id", orgId).eq("depende_de_id", id),
      "trabalhadores_dependencias",
    ),
    ler<Array<{ tipo: TipoDeVinculo; alvo_id: string }>>(daTarefa("trabalhadores_vinculos", "tipo, alvo_id"), "trabalhadores_vinculos"),
    comentariosDaTarefa(admin, orgId, id),
    entregasDasTarefas(admin, orgId, { tarefaId: id, limite: 200 }),
    propostasDaTarefa(admin, orgId, id, quem),
    ler<LinhaDeExecucao[]>(
      daTarefa(
        "trabalhadores_execucoes",
        "id, tentativa, situacao, motivo_falha, programa, modalidade, modelo, chamadas, teto_de_chamadas, entrada, entrada_em_cache, saida, custo_microdolares, continua_de, ultimo_sinal_em, prazo_em, created_at, iniciada_em, terminada_em",
      ).order("tentativa", { ascending: true }),
      "trabalhadores_execucoes",
    ),
    testeQueVolta(orgId, { tarefaId: id }),
    t.rotina_id
      ? ler<{ id: string; titulo: string | null } | null>(
          admin.from("trabalhadores_rotinas").select("id, titulo").eq("organization_id", orgId).eq("id", t.rotina_id).maybeSingle(),
          "trabalhadores_rotinas",
        )
      : null,
  ]);
  const [[resumo], filhas, [mae], dependencias, dependentes, trabalhador, rotulos, achado, doRecorte, causas] = await Promise.all([
    montarResumos(admin, orgId, [t]),
    montarResumos(admin, orgId, linhasFilhas),
    nomeadas(t.tarefa_mae_id ? [t.tarefa_mae_id] : []),
    nomeadas(antes.map((d) => d.depende_de_id)),
    nomeadas(depois.map((d) => d.tarefa_id)),
    t.trabalhador_id
      ? ler<{ autonomia: Autonomia } | null>(
          admin.from("trabalhadores_equipe").select("autonomia").eq("organization_id", orgId).eq("id", t.trabalhador_id).maybeSingle(),
          "trabalhadores_equipe",
        )
      : null,
    quem.porToken ? new Map<string, string>() : rotulosDosAlvos(admin, orgId, vinculos),
    // O texto do achado vem da conversa com o cliente: não sai por token.
    t.origem === "achado" && t.origem_id && !quem.porToken ? achadoDeOrigem(admin, orgId, t.origem_id) : null,
    nomesDoRecorte(admin, orgId, [t]),
    causasDasFalhas(admin, orgId, execucoes.filter((e) => e.motivo_falha === "erro_do_programa").map((e) => e.id)),
  ]);
  const linhasDeExecucao = execucoes.map(
    (e): ExecucaoDaTarefa => ({
      id: e.id,
      tentativa: e.tentativa,
      situacao: e.situacao,
      motivo: e.motivo_falha,
      causa: causas.get(e.id) ?? null,
      programa: e.programa,
      modalidade: e.modalidade,
      modelo: e.modelo,
      consumo: consumoDe(e),
      teto_de_chamadas: e.teto_de_chamadas,
      continua_de: e.continua_de,
      ultimo_sinal_em: e.ultimo_sinal_em,
      prazo_em: e.prazo_em,
      criada_em: e.created_at,
      iniciada_em: e.iniciada_em,
      encerrada_em: e.terminada_em,
    }),
  );
  const consumo = somarConsumo(linhasDeExecucao.map((e) => e.consumo));
  // A que vale na execução: a menor entre a do trabalhador e a da tarefa.
  const autonomia = Math.min(trabalhador?.autonomia ?? 1, t.autonomia ?? 4) as Autonomia;
  const texto = (v: string | null) => (t.redigido_em ? null : v);
  const limite = (limitada: boolean, alvo: string | null) => (limitada ? { nome: (alvo && doRecorte.get(alvo)) ?? null } : null);
  const doAssistente = conversaDoAssistenteSchema.safeParse(t.assistente_conversa);
  return {
    ...(resumo as TarefaResumo),
    pedido: texto(t.pedido),
    objetivo: texto(t.objetivo),
    criterio: texto(t.criterio),
    resumo_final: texto(t.resumo_final),
    autonomia,
    de: t.periodo_inicio ? dataNoFuso(new Date(t.periodo_inicio), fuso) : null,
    ate: t.periodo_fim ? dataNoFuso(new Date(Date.parse(t.periodo_fim) - 1), fuso) : null,
    modo_de_leitura: t.modo_de_leitura,
    canal: limite(t.limitada_a_canal, t.canal_id),
    funil: limite(t.limitada_a_funil, t.pipeline_id),
    assistente: !quem.porToken && doAssistente.success && quem.pessoa === t.criada_por ? doAssistente.data : null,
    verba_centavos: t.verba_centavos,
    gasto_microdolares: consumo.custo_microdolares === null ? null : t.gasto_microdolares,
    mandato: t.mandato,
    rotina,
    mae: mae ?? null,
    filhas,
    dependencias,
    dependentes,
    achado: achado && t.redigido_em ? { ...achado, titulo: null, texto: null } : achado,
    vinculos: vinculos.map((v): VinculoDaTarefa => ({ ...v, rotulo: rotulos.get(v.alvo_id) ?? null })),
    comentarios,
    entregas,
    propostas,
    execucoes: linhasDeExecucao,
    consumo,
    teste,
    evento_seq: t.evento_seq,
    acoes_permitidas: quem.porToken ? [] : acoesPermitidas(t.situacao, t.motivo),
  };
}

/** Só as da própria pessoa: a conversa com o Assistente é dela. */
export async function tarefasDoAssistente(admin: SupabaseClient, orgId: string, pessoa: string, conversa: string): Promise<TarefaDoAssistente[]> {
  const linhas = await ler<Array<{ id: string; titulo: string | null; situacao: SituacaoDaTarefa; resumo_final: string | null; redigido_em: string | null }>>(
    admin
      .from("trabalhadores_tarefas")
      .select("id, titulo, situacao, resumo_final, redigido_em")
      .eq("organization_id", orgId)
      .eq("criada_por", pessoa)
      .eq("origem", "assistente")
      .eq("origem_id", conversa)
      .order("created_at", { ascending: false })
      .limit(20),
    "trabalhadores_tarefas",
  );
  const pendencias = await pendenciasDasTarefas(orgId, linhas.map((l) => l.id));
  // Quem entrega uma análise pode encerrar sem escrever o resumo final: a resposta é o resumo da entrega.
  const semResumo = linhas.filter((l) => !l.resumo_final && !l.redigido_em).map((l) => l.id);
  const entregas = semResumo.length === 0 ? [] : await ler<Array<{ tarefa_id: string; resumo: string | null }>>(
    admin
      .from("trabalhadores_entregas")
      .select("tarefa_id, resumo")
      .eq("organization_id", orgId)
      .in("tarefa_id", semResumo)
      .is("redigido_em", null)
      .order("created_at", { ascending: false }),
    "trabalhadores_entregas",
  );
  const daEntrega = (id: string) => entregas.find((e) => e.tarefa_id === id && e.resumo)?.resumo ?? null;
  return linhas.map(({ redigido_em, resumo_final, titulo, ...l }) => ({
    ...l,
    ...(pendencias.get(l.id) ?? SEM_PENDENCIA),
    titulo: redigido_em ? null : titulo,
    resultado: redigido_em ? null : resumo_final || daEntrega(l.id),
  }));
}

async function achadoDeOrigem(admin: SupabaseClient, orgId: string, id: string): Promise<NonNullable<TarefaDetalhe["achado"]> | null> {
  const a = await ler<{
    id: string;
    relatorio_id: string;
    titulo: string;
    explicacao: string;
    situacao: NonNullable<TarefaDetalhe["achado"]>["situacao"];
    redigido_em: string | null;
  } | null>(
    admin
      .from("trabalhadores_achados")
      .select("id, relatorio_id, titulo, explicacao, situacao, redigido_em")
      .eq("organization_id", orgId)
      .eq("id", id)
      .maybeSingle(),
    "trabalhadores_achados",
  );
  if (!a) return null;
  const visivel = a.redigido_em === null;
  return { id: a.id, analise_id: a.relatorio_id, titulo: visivel ? a.titulo : null, texto: visivel ? a.explicacao : null, situacao: a.situacao };
}

async function comentariosDaTarefa(admin: SupabaseClient, orgId: string, tarefaId: string): Promise<ComentarioDaTarefa[]> {
  const linhas = await ler<
    Array<{
      id: string;
      tipo: TipoDeComentario;
      texto: string;
      autor: string | null;
      trabalhador_id: string | null;
      responde_a: string | null;
      redigido_em: string | null;
      created_at: string;
    }>
  >(
    admin
      .from("trabalhadores_comentarios")
      .select("id, tipo, texto, autor, trabalhador_id, responde_a, redigido_em, created_at")
      .eq("organization_id", orgId)
      .eq("tarefa_id", tarefaId)
      .order("created_at", { ascending: false })
      .limit(500),
    "trabalhadores_comentarios",
  );
  const [pessoas, trabalhadores] = await Promise.all([
    nomesDosAtendentesCom(admin, orgId, linhas.map((l) => l.autor)),
    nomesDosTrabalhadores(admin, orgId, linhas.map((l) => l.trabalhador_id)),
  ]);
  const respondidas = new Set(linhas.filter((l) => l.tipo === "resposta").map((l) => l.responde_a));
  return linhas.reverse().map((l) => ({
    id: l.id,
    tipo: l.tipo,
    texto: l.redigido_em ? null : l.texto,
    autor: referencia(l.autor, pessoas),
    trabalhador: referencia(l.trabalhador_id, trabalhadores),
    responde_a: l.responde_a,
    aberta: l.tipo === "pergunta" && !respondidas.has(l.id),
    criado_em: l.created_at,
  }));
}

/** Da mais nova para a mais antiga. */
export async function entregasDasTarefas(
  admin: SupabaseClient,
  orgId: string,
  { tarefaId, limite }: { tarefaId?: string; limite: number },
): Promise<EntregaDaTarefa[]> {
  let consulta = admin
    .from("trabalhadores_entregas")
    .select("id, tarefa_id, tipo, titulo, resumo, ref_id, conteudo, redigido_em, created_at")
    .eq("organization_id", orgId);
  if (tarefaId) consulta = consulta.eq("tarefa_id", tarefaId);
  const linhas = await ler<
    Array<{
      id: string;
      tarefa_id: string;
      tipo: TipoDeEntrega;
      titulo: string;
      resumo: string | null;
      ref_id: string | null;
      conteudo: { texto?: unknown } | null;
      redigido_em: string | null;
      created_at: string;
    }>
  >(consulta.order("created_at", { ascending: false }).limit(limite), "trabalhadores_entregas");
  return linhas.map((l) => {
    const visivel = l.redigido_em === null;
    const texto = l.conteudo?.texto;
    return {
      id: l.id,
      tarefa_id: l.tarefa_id,
      tipo: l.tipo,
      titulo: visivel ? l.titulo : null,
      resumo: visivel ? l.resumo : null,
      ref_id: l.ref_id,
      texto: visivel && (l.tipo === "texto" || l.tipo === "contribuicao") && typeof texto === "string" ? texto : null,
      criada_em: l.created_at,
    };
  });
}

/**
 * Mudar quem atende o cliente é decisão de administrador. Vale o `papelParaAprovar` de cada operação;
 * importá-las aqui puxaria o motor do agente para dentro da lista de tarefas.
 */
const SO_ADMIN_APROVA: ReadonlySet<ChaveDeOperacao> = new Set(["operacao.montar", "agente.criar", "agente.alterar", "agente.reverter"]);
export const papelParaAprovar = (operacao: ChaveDeOperacao) => (SO_ADMIN_APROVA.has(operacao) ? "admin" : "manager");

async function propostasDaTarefa(admin: SupabaseClient, orgId: string, tarefaId: string, quem: QuemVe): Promise<PropostaResumo[]> {
  const linhas = await ler<
    Array<{
      id: string;
      operacao: ChaveDeOperacao;
      titulo: string;
      situacao: SituacaoDaProposta;
      reversivel: boolean;
      valida_ate: string;
      redigido_em: string | null;
      created_at: string;
    }>
  >(
    admin
      .from("trabalhadores_propostas")
      .select("id, operacao, titulo, situacao, reversivel, valida_ate, redigido_em, created_at")
      .eq("organization_id", orgId)
      .eq("tarefa_id", tarefaId)
      .order("created_at", { ascending: false })
      .limit(100),
    "trabalhadores_propostas",
  );
  return Promise.all(
    linhas.map(async (l) => {
      const itens = await ler<Array<{ situacao: SituacaoDoItem; motivo: string | null }>>(
        admin.from("trabalhadores_itens").select("situacao, motivo").eq("organization_id", orgId).eq("proposta_id", l.id).limit(LIMITES.itensPorLote),
        "trabalhadores_itens",
      );
      const papel = papelParaAprovar(l.operacao);
      return {
        id: l.id,
        tarefa_id: tarefaId,
        operacao: l.operacao,
        titulo: l.redigido_em ? null : l.titulo,
        situacao: l.situacao,
        reversivel: l.reversivel,
        papel_para_aprovar: papel,
        posso_decidir: !quem.porToken && (papel === "manager" || quem.papelDeAdmin),
        itens_total: itens.length,
        itens_com_efeito: itens.filter(comEfeito).length,
        sem_confirmacao: itens.filter((i) => i.situacao === "incerto").length,
        itens_sem_confirmacao: itens.filter(semConfirmacao).length,
        valida_ate: l.valida_ate,
        criada_em: l.created_at,
      } satisfies PropostaResumo;
    }),
  );
}

/** Tabela e coluna do nome de cada tipo de vínculo. Os que faltam não têm nome próprio para mostrar. */
const ALVOS: Partial<Record<TipoDeVinculo, { tabela: string; coluna: string; pessoal?: true }>> = {
  contato: { tabela: "contacts", coluna: "name, display_name", pessoal: true },
  conversa: { tabela: "conversations", coluna: "contacts:contact_id(name, display_name)", pessoal: true },
  negocio: { tabela: "crm_leads", coluna: "title", pessoal: true },
  tarefa_humana: { tabela: "crm_tasks", coluna: "title", pessoal: true },
  agente: { tabela: "ai_agents", coluna: "name" },
  funil: { tabela: "crm_pipelines", coluna: "name" },
  fluxo_de_retorno: { tabela: "followup_flow_pointers", coluna: "name" },
  tipo_de_agendamento: { tabela: "calendar_event_types", coluna: "name" },
  relatorio_do_dia: { tabela: "relatorios_operacao_diarios", coluna: "dia" },
};

/** Contato pessoal é só da pessoa que o marcou: para um token, a tarefa ligada a ele não existe. */
export async function conferirAlcanceDoToken(admin: SupabaseClient, orgId: string, tarefaId: string): Promise<void> {
  const vinculos = await ler<Array<{ tipo: TipoDeVinculo; alvo_id: string }>>(
    admin.from("trabalhadores_vinculos").select("tipo, alvo_id").eq("organization_id", orgId).eq("tarefa_id", tarefaId),
    "trabalhadores_vinculos",
  );
  for (const [tipo, alvo] of Object.entries(ALVOS)) {
    if (!alvo.pessoal) continue;
    const ids = vinculos.filter((v) => v.tipo === tipo).map((v) => v.alvo_id);
    if (ids.length > 0 && (await pessoaisEntre(orgId, alvo.tabela, ids)).size > 0) throw new ErroDeTrabalhador("tarefa_inexistente");
  }
}

/**
 * O primeiro alvo com nome de cada tarefa. Uma tarefa tem até 200 vínculos: ler todos de uma página cortaria a
 * resposta no meio. Só para a tela: o nome do cliente não sai por token.
 */
async function sobreAsTarefas(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, { nome: string; mais: number }>> {
  if (ids.length === 0) return new Map();
  const vinculos = await portaDaAplicacao().query<{ tarefa_id: string; tipo: TipoDeVinculo; alvo_id: string; total: number }>(
    `select tarefa_id, tipo, alvo_id, total from (
       select tarefa_id, tipo, alvo_id, count(*) over (partition by tarefa_id)::int as total,
              row_number() over (partition by tarefa_id order by created_at, id) as n
         from public.trabalhadores_vinculos where organization_id = $1 and tarefa_id = any($2::uuid[])) v
      where n <= 3 order by tarefa_id, n`,
    [orgId, ids],
  );
  const nomes = await rotulosDosAlvos(admin, orgId, vinculos);
  const sobre = new Map<string, { nome: string; mais: number }>();
  for (const v of vinculos) {
    const nome = nomes.get(v.alvo_id);
    if (nome && !sobre.has(v.tarefa_id)) sobre.set(v.tarefa_id, { nome, mais: v.total - 1 });
  }
  return sobre;
}

/** Id do alvo → nome. Alvo apagado, de outra empresa ou de contato pessoal fica de fora. */
export async function rotulosDosAlvos(
  admin: SupabaseClient,
  orgId: string,
  vinculos: Array<{ tipo: TipoDeVinculo; alvo_id: string }>,
): Promise<Map<string, string>> {
  const rotulos = new Map<string, string>();
  await Promise.all(
    (Object.keys(ALVOS) as TipoDeVinculo[]).map(async (tipo) => {
      const alvo = ALVOS[tipo]!;
      const ids = unicos(vinculos.filter((v) => v.tipo === tipo).map((v) => v.alvo_id));
      if (ids.length === 0) return;
      const pessoais = alvo.pessoal ? await pessoaisEntre(orgId, alvo.tabela, ids) : new Set<string>();
      const linhas = await ler<
        Array<{ id: string; name?: string | null; display_name?: string | null; title?: string | null; dia?: string; contacts?: ContatoNomeavel | null }>
      >(admin.from(alvo.tabela).select(`id, ${alvo.coluna}`).eq("organization_id", orgId).in("id", ids), alvo.tabela);
      for (const l of linhas) {
        const nome = l.title ?? l.dia ?? (alvo.pessoal ? nomeDoContato(l.contacts ?? l) : l.name);
        if (nome && !pessoais.has(l.id)) rotulos.set(l.id, nome);
      }
    }),
  );
  return rotulos;
}
