import type { SupabaseClient } from "@supabase/supabase-js";

import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginado, lerPaginadoEmLotes } from "@/lib/supabase/pagina";

import { contasDaEmpresa, oQueFaltaParaComecar } from "../contas";
import type { CategoriaDeAchado, Funcao, Modalidade, ModoDeLeitura, Programa, SituacaoDoAchado } from "../contratos";
import { conversasAoAlcance, recorteDe, type Recorte } from "../ferramentas/alcance";
import { ferramentasDaExecucao } from "../perfis";
import type { MonitoramentoDoAchado } from "../respostas";
import { impedimento, recorteDaLinha } from "../rotinas";
import { conversasDosVinculos, ler, lerTarefa, vinculosDaLeitura, type CtxDaExecucao } from "./banco";
import { pontosDe, veioDepoisDe, vemDepois, type Ponto } from "./mensagens";
import { temEmailOuTelefone } from "./texto";

/** O máximo que uma rotina olha para trás. Depois disso o agente e o negócio já mudaram, e a correção pode não valer mais. */
const DIAS_DA_CORRECAO = 90;
/** As mais recentes. Cheias, estas e as de `MONITORADOS_POR_ANALISE` somam uns 10 mil tokens, uma vez por execução. */
const RECUSADOS = 10;
/** Cada um pede uma resposta na entrega. Os que esperam a vez há mais tempo vêm antes: com mais que isto, eles se revezam. */
export const MONITORADOS_POR_ANALISE = 20;
/** Cabe a ideia do achado e do motivo; o resto é detalhe da conversa antiga. */
const LETRAS = 400;
/** As mais novas bastam para saber o que é prova nova, e cada id custa como uma frase. */
const MENSAGENS_CITADAS = 5;
// ponytail: olha só os 200 mais novos antes de filtrar por alcance. Empresa com mais que isso em aberto pede a conta no banco.
const CANDIDATOS = 200;

interface Anterior {
  id: string;
  categoria: CategoriaDeAchado;
  titulo: string;
  explicacao: string;
  /** As últimas mensagens que o provaram: é por elas que se sabe o que é prova nova. */
  mensagens: string[];
}
export interface AchadoRecusado extends Anterior {
  motivo: string;
}
export interface AchadoMonitorado extends Anterior {
  /** Os achados de análises seguintes que disseram que ele apareceu de novo. */
  reaparicoes: string[];
}
type LinhaDoAchado = Omit<Anterior, "mensagens">;
interface ProvaAnterior {
  achado_id: string;
  conversation_id: string | null;
  message_id: string | null;
}
const COLUNAS = "id, categoria, titulo, explicacao";
const encurtar = (texto: string) => (texto.length > LETRAS ? `${texto.slice(0, LETRAS)}…` : texto);

async function provasDe(admin: SupabaseClient, orgId: string, achados: readonly string[]): Promise<ProvaAnterior[]> {
  const { linhas, truncado, erro } = await lerPaginadoEmLotes<ProvaAnterior>(achados, (lote, de, ate, contar) =>
    admin
      .from("trabalhadores_provas").select("achado_id, conversation_id, message_id", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).in("achado_id", lote).order("id").range(de, ate),
  );
  // Prova que faltasse aqui deixaria passar um achado de conversa fora do alcance.
  if (erro || truncado) throw new Error(`provas dos achados anteriores: ${erro ?? "provas demais"}`);
  return linhas;
}

/** Só os achados em que TODA conversa citada é uma que esta tarefa poderia ler: o texto deles saiu dessas conversas. */
async function aoAlcance<T extends { id: string }>(ctx: CtxDaExecucao, achados: T[]): Promise<{ achado: T; provas: ProvaAnterior[] }[]> {
  if (achados.length === 0) return [];
  const { admin, orgId, tarefaId } = ctx;
  const provas = await provasDe(admin, orgId, achados.map((a) => a.id));
  const vinculos = await vinculosDaLeitura(admin, orgId, tarefaId);
  const ligadas = vinculos.length > 0 ? new Set(await conversasDosVinculos(admin, orgId, vinculos)) : null;
  const podem = await conversasAoAlcance(ctx, provas.flatMap((p) => p.conversation_id ?? []), recorteDe(await lerTarefa(admin, orgId, tarefaId)));
  return achados
    .map((achado) => ({ achado, provas: provas.filter((p) => p.achado_id === achado.id) }))
    .filter(({ provas: dele }) =>
      dele.length > 0 && dele.every((p) => p.conversation_id !== null && podem.has(p.conversation_id) && (ligadas?.has(p.conversation_id) ?? true)),
    );
}

/**
 * O texto de um achado saiu destas conversas: a leitura é registrada ANTES de ele ser entregue a esta tarefa. Sem primeira nem
 * última mensagem, o registro não torna nada citável nem conta como lido.
 */
async function registrar({ admin, orgId, execucaoId, agora }: CtxDaExecucao, provas: readonly ProvaAnterior[]): Promise<void> {
  const conversas = [...new Set(provas.flatMap((p) => p.conversation_id ?? []))];
  if (conversas.length === 0) return;
  const lida_em = (agora?.() ?? new Date()).toISOString();
  await ler(
    "leitura dos achados anteriores",
    admin.from("trabalhadores_leituras").upsert(
      conversas.map((conversation_id) => ({
        organization_id: orgId, execucao_id: execucaoId, conversation_id, inteira: false, lida_em, mensagens: 0,
      })),
      { onConflict: "organization_id,execucao_id,conversation_id", ignoreDuplicates: true },
    ),
  );
}

/** Sem pedir, só no começo de cada execução. Quem repete a chamada antes de ler, porque a resposta se perdeu, recebe de novo. */
async function jaComecouALer({ admin, orgId, execucaoId }: CtxDaExecucao): Promise<boolean> {
  const lidas = await ler<unknown[]>(
    "leituras da execução",
    admin
      .from("trabalhadores_leituras").select("id")
      .eq("organization_id", orgId).eq("execucao_id", execucaoId).not("primeira_id", "is", null).limit(1),
  );
  return lidas.length > 0;
}

/** O que a equipe respondeu às análises anteriores e esta tarefa pode saber. Dado, nunca instrução. */
export async function retornoDaEquipe(ctx: CtxDaExecucao, deNovo = false): Promise<{ recusados: AchadoRecusado[]; monitorados: AchadoMonitorado[] }> {
  if (!deNovo && (await jaComecouALer(ctx))) return { recusados: [], monitorados: [] };
  const recusados = (await lerRecusados(ctx)).slice(0, RECUSADOS);
  const monitorados = (await lerMonitorados(ctx)).slice(0, MONITORADOS_POR_ANALISE);
  const provasDeles = [...recusados, ...monitorados].flatMap((r) => r.provas);
  await registrar(ctx, provasDeles);
  const voltas = await aoAlcance(ctx, monitorados.flatMap((m) => m.reaparicoes.map((id) => ({ id }))));
  const pontos = await pontosDe(ctx.admin, ctx.orgId, [...provasDeles, ...voltas.flatMap((v) => v.provas)].flatMap((p) => p.message_id ?? []));
  const apresentar = <T>(achado: LinhaDoAchado, provas: ProvaAnterior[], mais: T) => ({
    ...achado, explicacao: encurtar(achado.explicacao), ...mais,
    mensagens: [...new Set(provas.map((p) => p.message_id ?? ""))].flatMap((id) => pontos.get(id) ?? [])
      .sort((a, b) => (vemDepois(a, b) ? -1 : 1)).slice(0, MENSAGENS_CITADAS).map((p) => p.id),
  });
  return {
    recusados: recusados.map(({ achado, provas, motivo }) => apresentar(achado, provas, { motivo: encurtar(motivo) })),
    monitorados: monitorados.map(({ achado, provas, reaparicoes }) =>
      apresentar(achado, [...provas, ...voltas.filter((v) => reaparicoes.includes(v.achado.id)).flatMap((v) => v.provas)], { reaparicoes })),
  };
}

async function lerRecusados(ctx: CtxDaExecucao) {
  const { admin, orgId } = ctx;
  const desde = new Date((ctx.agora?.() ?? new Date()).getTime() - DIAS_DA_CORRECAO * 86_400_000).toISOString();
  const correcoes = (await ler<{ achado_id: string; texto: string }[]>(
    "correções da equipe",
    admin
      .from("trabalhadores_correcoes").select("achado_id, texto")
      .eq("organization_id", orgId).eq("confere", false).not("texto", "is", null).is("redigida_em", null).gte("created_at", desde)
      .order("created_at", { ascending: false }).order("id").limit(CANDIDATOS),
  )).filter((c) => !temEmailOuTelefone(c.texto));
  const ids = [...new Set(correcoes.map((c) => c.achado_id))];
  const [confirmados, achados] = await Promise.all([
    lerPaginadoEmLotes<{ achado_id: string }>(ids, (lote, de, ate, contar) =>
      admin
        .from("trabalhadores_correcoes").select("achado_id", contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId).eq("confere", true).in("achado_id", lote).order("id").range(de, ate),
    ),
    // Em correção ou em monitoramento, alguém já o trata como problema de verdade.
    buscaEmLotes<LinhaDoAchado>(ids, (lote) =>
      admin
        .from("trabalhadores_achados").select(COLUNAS)
        .eq("organization_id", orgId).is("redigido_em", null).not("situacao", "in", "(monitorando,em_correcao)").in("id", lote),
    ),
  ]);
  if (confirmados.erro || confirmados.truncado) throw new Error(`achados confirmados: ${confirmados.erro ?? "respostas demais"}`);
  if (achados.error) throw new Error(`achados recusados: ${achados.error.message}`);
  // Uma pessoa disse que confere e outra que não: não está recusado.
  const contestados = new Set(confirmados.linhas.map((c) => c.achado_id));
  const visiveis = new Map((await aoAlcance(ctx, achados.data.filter((a) => !contestados.has(a.id)))).map((x) => [x.achado.id, x]));
  return ids.flatMap((id) => {
    const visto = visiveis.get(id);
    return visto ? [{ ...visto, motivo: correcoes.find((c) => c.achado_id === id)!.texto }] : [];
  });
}

/** Os achados em monitoramento que esta tarefa alcança, os que esperam a vez há mais tempo primeiro. */
export async function lerMonitorados(ctx: CtxDaExecucao) {
  const { admin, orgId } = ctx;
  const achados = await ler<LinhaDoAchado[]>(
    "achados em monitoramento",
    admin
      .from("trabalhadores_achados").select(COLUNAS)
      .eq("organization_id", orgId).eq("situacao", "monitorando").is("redigido_em", null)
      .order("created_at", { ascending: false }).order("id").limit(CANDIDATOS),
  );
  const vistos = await aoAlcance(ctx, achados);
  const procuras = await procurasDe(admin, orgId, vistos.map((v) => v.achado.id));
  const ultima = (id: string) => procuras.get(id)?.[0]?.em ?? "";
  return vistos
    .map((v) => ({ ...v, reaparicoes: (procuras.get(v.achado.id) ?? []).flatMap((p) => p.apareceu_em ?? []) }))
    .sort((a, b) => (ultima(a.achado.id) < ultima(b.achado.id) ? -1 : ultima(a.achado.id) > ultima(b.achado.id) ? 1 : 0));
}

interface Origem {
  corte_em: string;
  periodo_fim: string;
  modo_de_leitura: ModoDeLeitura;
}
/** De onde em diante uma mensagem é "de novo" para um achado: depois da última prova, e fora do que as análises dele podiam ler. */
export interface Marco {
  ultima: Ponto | null;
  origens: Origem[];
}
export const ehNova = (m: Ponto & { sent_at: string }, { ultima, origens }: Marco): boolean =>
  (ultima === null || vemDepois(m, ultima)) && origens.every((o) => veioDepoisDe(o, m));

/** O marco de cada monitorado. Quem falta aqui tem origem que não dá mais para conferir: dele não se afirma nada. */
export async function marcosDe(
  admin: SupabaseClient, orgId: string, monitorados: Awaited<ReturnType<typeof lerMonitorados>>,
): Promise<Map<string, Marco>> {
  const reaparicoes = await provasDe(admin, orgId, monitorados.flatMap((m) => m.reaparicoes));
  const provas = [...monitorados.flatMap((m) => m.provas), ...reaparicoes];
  const pontos = await pontosDe(admin, orgId, provas.flatMap((p) => p.message_id ?? []));
  const origens = await origensDe(admin, orgId, monitorados.flatMap((m) => [m.achado.id, ...m.reaparicoes]));
  return new Map(
    monitorados.flatMap(({ achado, reaparicoes: outros }) => {
      const ids = [achado.id, ...outros];
      const dele = ids.flatMap((id) => origens.get(id) ?? []);
      if (dele.length < ids.length) return [];
      const ultima = provas.filter((p) => ids.includes(p.achado_id)).flatMap((p) => pontos.get(p.message_id ?? "") ?? [])
        .reduce<Ponto | null>((a, b) => (a && vemDepois(a, b) ? a : b), null);
      return [[achado.id, { ultima, origens: dele }] as const];
    }),
  );
}

/** Achado → o que a tarefa que o gerou podia ler. */
async function origensDe(admin: SupabaseClient, orgId: string, achados: string[]): Promise<Map<string, Origem>> {
  const buscar = async <T extends { id: string }>(tabela: string, colunas: string, ids: string[]): Promise<Map<string, T>> => {
    const { data, error } = await buscaEmLotes<T>([...new Set(ids)], (lote) =>
      admin.from(tabela).select(colunas).eq("organization_id", orgId).in("id", lote).returns<T[]>(),
    );
    if (error) throw new Error(`origem dos achados: ${error.message}`);
    return new Map(data.map((l) => [l.id, l]));
  };
  const dosAchados = await buscar<{ id: string; relatorio_id: string }>("trabalhadores_achados", "id, relatorio_id", achados);
  const relatorios = await buscar<{ id: string; execucao_id: string }>(
    "trabalhadores_relatorios", "id, execucao_id", [...dosAchados.values()].map((a) => a.relatorio_id),
  );
  const execucoes = await buscar<{ id: string; tarefa_id: string }>(
    "trabalhadores_execucoes", "id, tarefa_id", [...relatorios.values()].map((r) => r.execucao_id),
  );
  const tarefas = await buscar<{ id: string } & { [K in keyof Origem]: Origem[K] | null }>(
    "trabalhadores_tarefas", "id, corte_em, periodo_fim, modo_de_leitura", [...execucoes.values()].map((x) => x.tarefa_id),
  );
  return new Map(
    [...dosAchados.values()].flatMap((a) => {
      const execucao = execucoes.get(relatorios.get(a.relatorio_id)?.execucao_id ?? "");
      const { corte_em, periodo_fim, modo_de_leitura } = tarefas.get(execucao?.tarefa_id ?? "") ?? {};
      return corte_em && periodo_fim && modo_de_leitura ? [[a.id, { corte_em, periodo_fim, modo_de_leitura }] as const] : [];
    }),
  );
}

/** O que a entrega guarda sobre cada achado monitorado: só ids. `apareceu_em` é o achado novo que o prova. */
export interface RespostaSobreMonitorado {
  achado_id: string;
  apareceu_em: string | null;
  /** Em quantas conversas a tarefa leu mensagem que podia ser "de novo" para ele. Zero: ninguém procurou, só passou a vez. */
  conversas: number;
}

/** O achado que apareceu de novo volta a pedir atenção. Só sai de `monitorando`: o que a pessoa fez nesse meio tempo vale mais. */
export async function pedirAtencao(admin: SupabaseClient, orgId: string, respostas: readonly RespostaSobreMonitorado[]): Promise<void> {
  const ids = respostas.filter((r) => r.apareceu_em !== null).map((r) => r.achado_id);
  if (ids.length === 0) return;
  await ler(
    "achados que apareceram de novo",
    admin.from("trabalhadores_achados").update({ situacao: "novo" }).eq("organization_id", orgId).eq("situacao", "monitorando").in("id", ids),
  );
}

interface Procura extends Omit<RespostaSobreMonitorado, "achado_id"> {
  analise_id: string;
  em: string;
}
/** As análises que receberam cada um, da mais nova para a mais antiga. */
async function procurasDe(admin: SupabaseClient, orgId: string, ids: readonly string[]): Promise<Map<string, Procura[]>> {
  const procuras = new Map<string, Procura[]>();
  if (ids.length === 0) return procuras;
  const { linhas, erro } = await lerPaginado<{ ref_id: string; created_at: string; monitorados: RespostaSobreMonitorado[] }>((de, ate, contar) =>
    admin
      .from("trabalhadores_entregas").select("ref_id, created_at, monitorados:conteudo->monitorados", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).eq("tipo", "analise").not("conteudo->monitorados", "is", null)
      .order("created_at", { ascending: false }).order("id").range(de, ate)
      .returns<{ ref_id: string; created_at: string; monitorados: RespostaSobreMonitorado[] }[]>(),
  );
  if (erro) throw new Error(`procuras anteriores: ${erro}`);
  const pedidos = new Set(ids);
  for (const l of linhas) {
    for (const { achado_id, ...resposta } of l.monitorados) {
      if (!pedidos.has(achado_id)) continue;
      procuras.set(achado_id, [...(procuras.get(achado_id) ?? []), { analise_id: l.ref_id, em: l.created_at, ...resposta }]);
    }
  }
  return procuras;
}

/** Falta que se resolve sozinha em horas: a rotina volta sem ninguém mexer. */
const PASSAGEIRO = new Set<string | null | undefined>([null, undefined, "anterior_em_andamento", "limite_da_conta"]);

/** O canal e o funil de cada rotina que consegue entregar análise. A que parte de um evento olha só o cliente dele: não vigia. */
async function rotinasQueAnalisam(admin: SupabaseClient, orgId: string): Promise<Recorte[]> {
  const [rotinas, equipe, contas] = await Promise.all([
    ler<Parameters<typeof impedimento>[2][]>(
      "rotinas ligadas",
      admin
        .from("trabalhadores_rotinas").select("id, situacao, motivo_pausa, criada_por, trabalhador_id, parametros")
        .eq("organization_id", orgId).eq("situacao", "ativa").eq("gatilho", "horario").eq("tipo", "investigar"),
    ),
    ler<{ id: string; funcoes: Funcao[]; ferramentas: string[] | null; programa: Programa; modalidade: Modalidade }[]>(
      "equipe",
      admin.from("trabalhadores_equipe").select("id, funcoes, ferramentas, programa, modalidade").eq("organization_id", orgId).is("arquivado_em", null),
    ),
    contasDaEmpresa(admin, orgId),
  ]);
  if (rotinas.length === 0) return [];
  const faltas = await oQueFaltaParaComecar(admin, orgId, equipe.map((t) => t.id));
  const prontos = equipe
    .filter((t) => PASSAGEIRO.has(faltas.get(t.id)?.falta))
    .map((t) => ({ ...t, usa: ferramentasDaExecucao(t.funcoes, t.ferramentas, null) }));
  const queAnalisam = rotinas.filter(({ trabalhador_id, criada_por }) => {
    // A conta só serve às tarefas de quem a ligou, e a rotina trabalha em nome de quem a criou.
    const podem = prontos.filter(
      (t) => t.modalidade !== "conta" || contas.some((c) => c.modalidade === "conta" && c.programa === t.programa && c.titular === criada_por),
    );
    const dele = podem.find((t) => t.id === trabalhador_id)?.usa ?? [];
    return (
      dele.includes("trabalho_entregar_analise") ||
      (dele.includes("trabalho_delegar") && podem.some((t) => t.usa.includes("trabalho_entregar_analise")))
    );
  });
  const impedidas = await Promise.all(queAnalisam.map((r) => impedimento(admin, orgId, r)));
  return queAnalisam.filter((_, i) => PASSAGEIRO.has(impedidas[i])).map((r) => recorteDaLinha(r));
}

interface NaTela {
  id: string;
  situacao: SituacaoDoAchado;
  /** `null`: alguma não existe mais, ou o texto foi apagado. Nenhuma análise recebe o achado. */
  conversas: string[] | null;
}
/** O que a tela diz de cada achado que está, ou já esteve, em monitoramento. */
export async function monitoramentoDe(admin: SupabaseClient, orgId: string, achados: readonly NaTela[]): Promise<Map<string, MonitoramentoDoAchado>> {
  const procuras = await procurasDe(admin, orgId, achados.map((a) => a.id));
  const vigiados = achados.filter((a) => a.situacao === "monitorando");
  const recortes = vigiados.length > 0 ? await rotinasQueAnalisam(admin, orgId) : [];
  const comRotina = new Set<string>();
  for (const recorte of recortes) {
    const podem = await conversasAoAlcance({ admin, orgId }, vigiados.flatMap((a) => a.conversas ?? []), recorte);
    for (const a of vigiados) if (a.conversas?.length && a.conversas.every((c) => podem.has(c))) comRotina.add(a.id);
  }
  return new Map(
    achados.flatMap((a) => {
      const ultima = procuras.get(a.id)?.find((p) => p.conversas > 0);
      if (!ultima && a.situacao !== "monitorando") return [];
      return [[a.id, {
        ultima: ultima
          ? { analise_id: ultima.analise_id, em: ultima.em, apareceu: ultima.apareceu_em !== null, conversas: ultima.conversas }
          : null,
        tem_rotina: comRotina.has(a.id),
      }] as const];
    }),
  );
}
