import type { SupabaseClient } from "@supabase/supabase-js";

import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginado, lerPaginadoEmLotes } from "@/lib/supabase/pagina";

import type { CategoriaDeAchado, Funcao, SituacaoDoAchado } from "../contratos";
import { conversasAoAlcance, recorteDe, type Recorte } from "../ferramentas/alcance";
import { ferramentasDaExecucao } from "../perfis";
import type { MonitoramentoDoAchado } from "../respostas";
import { conversasDosVinculos, ler, lerTarefa, vinculosDaLeitura, type CtxDaExecucao } from "./banco";
import { pontosDe, vemDepois, type Ponto } from "./mensagens";

/** O máximo que uma rotina olha para trás. Depois disso o agente e o negócio já mudaram, e a correção pode não valer mais. */
const DIAS_DA_CORRECAO = 90;
/** As mais recentes. O lote de conversas se repete na tarefa, e com `LETRAS` isto custa perto de 2 mil tokens por vez. */
const RECUSADOS = 10;
/** Cada um pede uma resposta na entrega. Os procurados há mais tempo vêm antes: com mais que isto, eles se revezam. */
export const MONITORADOS_POR_ANALISE = 20;
/** Cabe a ideia do achado e do motivo; o resto é detalhe da conversa antiga. */
const LETRAS = 400;
// ponytail: olha só os 200 mais novos antes de filtrar por alcance. Empresa com mais que isso em aberto pede a conta no banco.
const CANDIDATOS = 200;

interface Anterior {
  id: string;
  categoria: CategoriaDeAchado;
  titulo: string;
  explicacao: string;
  /** As mensagens que já o provaram: é por elas que se sabe o que é prova nova. */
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
async function aoAlcance(ctx: CtxDaExecucao, achados: LinhaDoAchado[]): Promise<{ achado: LinhaDoAchado; provas: ProvaAnterior[] }[]> {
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
 * O texto de um achado vira cópia dele em outra tarefa. Com a leitura registrada ANTES de ele sair, a limpeza a pedido do
 * cliente alcança também esta. Sem primeira nem última mensagem, o registro não torna nada citável nem conta como lido.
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

const apresentar = <T>(achado: LinhaDoAchado, provas: ProvaAnterior[], mais: T) => ({
  ...achado, explicacao: encurtar(achado.explicacao), mensagens: provas.flatMap((p) => p.message_id ?? []), ...mais,
});

/** O que a equipe respondeu às análises anteriores e esta tarefa pode saber. Dado, nunca instrução. */
export async function retornoDaEquipe(ctx: CtxDaExecucao): Promise<{ recusados: AchadoRecusado[]; monitorados: AchadoMonitorado[] }> {
  const recusados = (await lerRecusados(ctx)).slice(0, RECUSADOS);
  const monitorados = (await lerMonitorados(ctx)).slice(0, MONITORADOS_POR_ANALISE);
  await registrar(ctx, [...recusados, ...monitorados].flatMap((r) => r.provas));
  return {
    recusados: recusados.map(({ achado, provas, motivo }) => apresentar(achado, provas, { motivo: encurtar(motivo) })),
    monitorados: monitorados.map(({ achado, provas, reaparicoes }) => apresentar(achado, provas, { reaparicoes })),
  };
}

async function lerRecusados(ctx: CtxDaExecucao) {
  const { admin, orgId } = ctx;
  const desde = new Date((ctx.agora?.() ?? new Date()).getTime() - DIAS_DA_CORRECAO * 86_400_000).toISOString();
  const correcoes = await ler<{ achado_id: string; texto: string }[]>(
    "correções da equipe",
    admin
      .from("trabalhadores_correcoes").select("achado_id, texto")
      .eq("organization_id", orgId).eq("confere", false).not("texto", "is", null).is("redigida_em", null).gte("created_at", desde)
      .order("created_at", { ascending: false }).order("id").limit(CANDIDATOS),
  );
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

/** Os achados em monitoramento que esta tarefa alcança, os procurados há mais tempo primeiro. */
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

/** A mensagem mais nova que já provou o achado, nele ou numa reaparição: só o que vem depois dela é "de novo". */
export async function ultimaProva(admin: SupabaseClient, orgId: string, achadoId: string, reaparicoes: readonly string[]): Promise<Ponto | null> {
  const provas = await provasDe(admin, orgId, [achadoId, ...reaparicoes]);
  const pontos = await pontosDe(admin, orgId, provas.flatMap((p) => p.message_id ?? []));
  return [...pontos.values()].reduce<Ponto | null>((a, b) => (a && vemDepois(a, b) ? a : b), null);
}

/** O que a entrega guarda sobre cada achado monitorado: só ids. `apareceu_em` é o achado novo que o prova. */
export interface RespostaSobreMonitorado {
  achado_id: string;
  apareceu_em: string | null;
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

interface Procura {
  analise_id: string;
  em: string;
  apareceu_em: string | null;
}
/** As análises que procuraram cada um, da mais nova para a mais antiga. */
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
    for (const { achado_id, apareceu_em } of l.monitorados) {
      if (!pedidos.has(achado_id)) continue;
      procuras.set(achado_id, [...(procuras.get(achado_id) ?? []), { analise_id: l.ref_id, em: l.created_at, apareceu_em }]);
    }
  }
  return procuras;
}

/** O canal e o funil de cada rotina ligada que entrega análise. A que parte de um evento olha só o cliente dele: não vigia. */
async function rotinasQueAnalisam(admin: SupabaseClient, orgId: string): Promise<Recorte[]> {
  const [rotinas, equipe] = await Promise.all([
    ler<(Recorte & { trabalhador_id: string })[]>(
      "rotinas ligadas",
      admin
        .from("trabalhadores_rotinas").select("trabalhador_id, canal_id:parametros->>canal_id, pipeline_id:parametros->>pipeline_id")
        .eq("organization_id", orgId).eq("situacao", "ativa").eq("gatilho", "horario").eq("tipo", "investigar"),
    ),
    ler<{ id: string; funcoes: Funcao[]; ferramentas: string[] | null }[]>(
      "equipe ativa",
      admin.from("trabalhadores_equipe").select("id, funcoes, ferramentas").eq("organization_id", orgId).eq("situacao", "ativo").is("arquivado_em", null),
    ),
  ]);
  const podem = new Map(equipe.map((t) => [t.id, ferramentasDaExecucao(t.funcoes, t.ferramentas, null)]));
  const haAnalista = [...podem.values()].some((f) => f.includes("trabalho_entregar_analise"));
  return rotinas.filter(({ trabalhador_id }) => {
    const dele = podem.get(trabalhador_id) ?? [];
    return dele.includes("trabalho_entregar_analise") || (haAnalista && dele.includes("trabalho_delegar"));
  });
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
  const relatorios = await buscaEmLotes<{ id: string; conversas: { inteiras: number; parciais: number } }>(
    [...new Set([...procuras.values()].map((p) => p[0]!.analise_id))],
    (lote) => admin.from("trabalhadores_relatorios").select("id, conversas:cobertura").eq("organization_id", orgId).in("id", lote),
  );
  if (relatorios.error) throw new Error(`análises que procuraram: ${relatorios.error.message}`);
  const lidas = new Map(relatorios.data.map((r) => [r.id, r.conversas.inteiras + r.conversas.parciais]));
  return new Map(
    achados.flatMap((a) => {
      const ultima = procuras.get(a.id)?.[0];
      if (!ultima && a.situacao !== "monitorando") return [];
      return [[a.id, {
        ultima: ultima
          ? { analise_id: ultima.analise_id, em: ultima.em, apareceu: ultima.apareceu_em !== null, conversas: lidas.get(ultima.analise_id) ?? 0 }
          : null,
        tem_rotina: comRotina.has(a.id),
      }] as const];
    }),
  );
}
