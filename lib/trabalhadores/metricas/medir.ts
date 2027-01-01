import type { SupabaseClient } from "@supabase/supabase-js";

import { diaNoFuso, limitesDoDia } from "@/lib/operacao/regras";

import { fusoDaEmpresa, ler, lerTarefa, RecusaDaAnalise, registrarEvento, type CtxDaExecucao, type TarefaDaAnalise, vinculosDaLeitura } from "../analise/banco";
import { exigirNoRecorte } from "../ferramentas/alcance";
import type { ChaveDeMetrica, RetratoDeMetrica } from "../contratos";
import { calcularMetrica, type RetratoCalculado } from "./calcular";

export interface MetricaPedida {
  metrica: ChaveDeMetrica;
  /** Dias civis no fuso da empresa, os dois inclusivos. Sem eles, vale o período da tarefa. */
  de?: string;
  ate?: string;
  pipeline_id?: string;
}

const DIAS_PADRAO = 7;
/** Conversa ligada à tarefa por uma pessoa ou por um evento: o assunto pode ser antigo. */
const DIAS_DO_VINCULO = 90;
const DIAS_DEMAIS = 400;

/** Pode medir outro período, para comparar; nunca outro funil. Mede, guarda o retrato na tarefa e o devolve. O id dele é o que a análise cita. */
export async function medir(ctx: CtxDaExecucao, pedido: MetricaPedida): Promise<RetratoDeMetrica> {
  const { admin, orgId, tarefaId, execucaoId } = ctx;
  const agora = ctx.agora?.() ?? new Date();
  const [tarefa, fuso] = await Promise.all([lerTarefa(admin, orgId, tarefaId), fusoDaEmpresa(admin, orgId)]);
  const semData = !pedido.de && !pedido.ate;
  const { de, ate } = semData ? await periodoDaTarefa(ctx, tarefa, fuso, agora) : periodo(pedido, fuso, agora);
  const recorte = await exigirNoRecorte(ctx, pedido, { funil: pedido.pipeline_id });
  const calculado = await calcularMetrica(admin, orgId, {
    metrica: pedido.metrica, de, ate, fuso, pipelineId: recorte.pipeline_id, canalId: recorte.canal_id, agora,
  });
  const retrato = await guardarRetrato(admin, orgId, tarefaId, execucaoId, calculado);
  await registrarEvento(admin, orgId, tarefaId, execucaoId, "metrica_consultada", {
    metrica: pedido.metrica, retrato_id: retrato.id, ...(semData && !tarefa.periodo_inicio ? { sem_data: true } : {}),
  });
  return retrato;
}

type Periodo = { de: string; ate: string };

/** O período da primeira medida pedida sem data, numa tarefa que também não tinha período. `null`: nenhuma foi devolvida. */
async function periodoJaMedido(admin: SupabaseClient, orgId: string, tarefaId: string): Promise<Periodo | null> {
  const evento = await ler<{ dados: { retrato_id: string } } | null>(
    "primeira medida sem data",
    admin
      .from("trabalhadores_eventos").select("dados").eq("organization_id", orgId).eq("tarefa_id", tarefaId)
      .eq("tipo", "metrica_consultada").eq("dados->>sem_data", "true").order("seq").limit(1).maybeSingle(),
  );
  if (!evento) return null;
  return ler<Periodo | null>(
    "período já medido",
    admin
      .from("trabalhadores_metricas").select("de, ate")
      .eq("organization_id", orgId).eq("tarefa_id", tarefaId).eq("id", evento.dados.retrato_id).maybeSingle(),
  );
}

/** Ninguém pediu o período desta tarefa: a primeira medida sem data, ou a escolha das conversas, contou os dias. */
export const periodoSemData = async (admin: SupabaseClient, orgId: string, tarefaId: string): Promise<boolean> =>
  (await ler<unknown[]>(
    "período sem data",
    admin
      .from("trabalhadores_eventos").select("seq").eq("organization_id", orgId).eq("tarefa_id", tarefaId)
      .eq("dados->>sem_data", "true").limit(1),
  )).length > 0;

/**
 * O período da leitura e dos números. Sem nenhum escolhido, ele se fixa no primeiro uso: a primeira medida sem data ou a escolha
 * das conversas (que o grava na tarefa), a que vier antes. Daí em diante não muda, mesmo que a tarefa pare e volte outro dia.
 */
export async function periodoDaTarefa({ admin, orgId, tarefaId }: CtxDaExecucao, tarefa: TarefaDaAnalise, fuso: string, agora: Date): Promise<Periodo> {
  if (tarefa.periodo_inicio && tarefa.periodo_fim) return { de: tarefa.periodo_inicio, ate: tarefa.periodo_fim };
  const medido = await periodoJaMedido(admin, orgId, tarefaId);
  if (medido) return medido;
  const ligada = (await vinculosDaLeitura(admin, orgId, tarefaId)).length > 0;
  return periodo({}, fuso, agora, ligada ? DIAS_DO_VINCULO : DIAS_PADRAO);
}

export async function guardarRetrato(
  admin: SupabaseClient, orgId: string, tarefaId: string, execucaoId: string | null, calculado: RetratoCalculado,
): Promise<RetratoDeMetrica> {
  const { conversas: _, ...colunas } = calculado;
  const { id } = await ler<{ id: string }>(
    "retrato",
    admin
      .from("trabalhadores_metricas").insert({ organization_id: orgId, tarefa_id: tarefaId, execucao_id: execucaoId, ...colunas })
      .select("id").single(),
  );
  return { id, ...calculado };
}

/** O que o pedido escolheu ou, no que ele não disse, os últimos `dias`, inteiros. */
function periodo(
  pedido: Pick<MetricaPedida, "de" | "ate">,
  fuso: string,
  agora: Date,
  dias = DIAS_PADRAO,
): Periodo {
  const ultimo = pedido.ate ?? diaNoFuso(agora, fuso);
  const primeiro = pedido.de ?? diaMais(ultimo, 1 - dias);
  if (primeiro > ultimo || primeiro < diaMais(ultimo, -DIAS_DEMAIS)) {
    throw new RecusaDaAnalise("periodo_invalido", "O período pedido não vale. Use dias em ordem, com até um ano.");
  }
  return { de: limitesDoDia(primeiro, fuso).inicio.toISOString(), ate: limitesDoDia(ultimo, fuso).fim.toISOString() };
}

/** Aritmética de calendário, nunca blocos de 24 horas. */
export function diaMais(dia: string, dias: number): string {
  const data = new Date(`${dia}T00:00:00Z`);
  data.setUTCDate(data.getUTCDate() + dias);
  return data.toISOString().slice(0, 10);
}
