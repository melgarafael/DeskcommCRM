/**
 * PAINEL DE CONSULTORIA do Desempenho — a conta, sem banco nem tela.
 *
 * Um funil por vez: quantos negócios e quanto valor há em cada etapa, há quanto
 * tempo estão nela contra o prazo da própria etapa, o que está sem cuidado e o
 * que agir primeiro.
 *
 * O tempo é o da ENTRADA NA ETAPA (`entradaNaEtapa`, a mesma âncora dos
 * relatórios), contra `crm_stages.expected_duration_hours`. Etapa sem prazo não
 * ganha um prazo inventado: o negócio fica «sem prazo».
 */
import { entradaNaEtapa, horasNaEtapa } from "@/lib/metrics/tempo-da-etapa";
import { somaPorMoeda } from "@/lib/money";

export type Semaforo = "verde" | "amarelo" | "vermelho" | "estourado" | "sem_prazo";

export const SEMAFOROS: readonly Semaforo[] = [
  "verde",
  "amarelo",
  "vermelho",
  "estourado",
  "sem_prazo",
];

/** Até metade do prazo, verde; até 80%, amarelo; até o fim, vermelho; depois, estourado. */
export function semaforo(horas: number, prazoHoras: number | null): Semaforo {
  if (!prazoHoras || prazoHoras <= 0) return "sem_prazo";
  const uso = horas / prazoHoras;
  if (uso > 1) return "estourado";
  if (uso > 0.8) return "vermelho";
  if (uso > 0.5) return "amarelo";
  return "verde";
}

export interface EtapaDoPainel {
  id: string;
  name: string;
  expected_duration_hours: number | null;
}

export interface NegocioDoPainel {
  id: string;
  title: string;
  stage_id: string | null;
  stage_changed_at: string | null;
  created_at: string;
  value_cents: number | null;
  currency: string | null;
  owner_user_id: string | null;
}

export interface TarefaDoPainel {
  lead_id: string | null;
  title: string;
  due_date: string | null;
}

export interface CaixaDaEtapa {
  id: string;
  nome: string;
  quantidade: number;
  valor: Map<string, number>;
  prazoHoras: number | null;
  medianaHoras: number | null;
  semaforos: Record<Semaforo, number>;
}

export interface ItemDaFila {
  id: string;
  titulo: string;
  etapa: string;
  dias: number;
  semaforo: Semaforo;
  responsavelId: string | null;
  proximaTarefa: string | null;
  tarefaAtrasada: boolean;
}

export interface PainelDeConsultoria {
  abertos: number;
  valor: Map<string, number>;
  caixas: CaixaDaEtapa[];
  estourados: number;
  semProximaTarefa: number;
  comTarefaAtrasada: number;
  semValor: number;
  fila: ItemDaFila[];
}

export const TAMANHO_DA_FILA = 10;

const PESO: Record<Semaforo, number> = {
  estourado: 3,
  vermelho: 2,
  amarelo: 1,
  verde: 0,
  sem_prazo: 0,
};

const moedaDe = (n: NegocioDoPainel) => (n.currency ?? "").trim().toUpperCase() || "BRL";
const temValor = (n: NegocioDoPainel) => (n.value_cents ?? 0) > 0;

export function montarPainelDeConsultoria(entrada: {
  etapas: readonly EtapaDoPainel[];
  negocios: readonly NegocioDoPainel[];
  /** Só as tarefas ainda abertas. */
  tarefas: readonly TarefaDoPainel[];
  agora: Date;
}): PainelDeConsultoria {
  const { etapas, negocios, tarefas, agora } = entrada;

  // A próxima tarefa de cada negócio: a de prazo mais antigo; sem prazo vai ao fim.
  const proxima = new Map<string, TarefaDoPainel>();
  const instante = (t: TarefaDoPainel) =>
    t.due_date ? new Date(t.due_date).getTime() : Number.POSITIVE_INFINITY;
  for (const tarefa of tarefas) {
    if (!tarefa.lead_id) continue;
    const atual = proxima.get(tarefa.lead_id);
    if (!atual || instante(tarefa) < instante(atual)) proxima.set(tarefa.lead_id, tarefa);
  }

  const etapaPorId = new Map(etapas.map((e) => [e.id, e]));
  const itens = negocios.map((n) => {
    const etapa = n.stage_id ? etapaPorId.get(n.stage_id) : undefined;
    const horas = horasNaEtapa(n, agora);
    const tarefa = proxima.get(n.id) ?? null;
    return {
      negocio: n,
      etapa,
      horas,
      cor: semaforo(horas, etapa?.expected_duration_hours ?? null),
      tarefa,
      atrasada: !!tarefa?.due_date && new Date(tarefa.due_date).getTime() < agora.getTime(),
    };
  });

  const caixas = etapas.map((etapa): CaixaDaEtapa => {
    const daEtapa = itens.filter((i) => i.negocio.stage_id === etapa.id);
    const horas = daEtapa.map((i) => i.horas).sort((a, b) => a - b);
    const meio = Math.floor(horas.length / 2);
    const mediana = horas.length === 0
      ? null
      : horas.length % 2
        ? horas[meio]!
        : (horas[meio - 1]! + horas[meio]!) / 2;
    const semaforos = { verde: 0, amarelo: 0, vermelho: 0, estourado: 0, sem_prazo: 0 };
    for (const i of daEtapa) semaforos[i.cor] += 1;
    return {
      id: etapa.id,
      nome: etapa.name,
      quantidade: daEtapa.length,
      valor: somaPorMoeda(daEtapa.map((i) => i.negocio).filter(temValor), (n) => n.value_cents, moedaDe),
      prazoHoras: etapa.expected_duration_hours,
      medianaHoras: mediana,
      semaforos,
    };
  });

  const urgencia = (i: (typeof itens)[number]) =>
    PESO[i.cor] * 10 + (i.atrasada ? 2 : 0) + (i.tarefa ? 0 : 1);

  const fila = itens
    .filter((i) => urgencia(i) > 0)
    .sort(
      (a, b) =>
        urgencia(b) - urgencia(a) ||
        entradaNaEtapa(a.negocio).localeCompare(entradaNaEtapa(b.negocio)),
    )
    .slice(0, TAMANHO_DA_FILA)
    .map((i): ItemDaFila => ({
      id: i.negocio.id,
      titulo: i.negocio.title,
      etapa: i.etapa?.name ?? "",
      dias: Math.floor(i.horas / 24),
      semaforo: i.cor,
      responsavelId: i.negocio.owner_user_id,
      proximaTarefa: i.tarefa?.title ?? null,
      tarefaAtrasada: i.atrasada,
    }));

  return {
    abertos: negocios.length,
    valor: somaPorMoeda(negocios.filter(temValor), (n) => n.value_cents, moedaDe),
    caixas,
    estourados: itens.filter((i) => i.cor === "estourado").length,
    semProximaTarefa: itens.filter((i) => !i.tarefa).length,
    comTarefaAtrasada: itens.filter((i) => i.atrasada).length,
    semValor: negocios.filter((n) => !temValor(n)).length,
    fila,
  };
}

export interface FechadoNoMes {
  status: string;
  lost_reason: string | null;
  value_cents: number | null;
  currency: string | null;
  levado_para?: string | null;
}

export interface ResultadoDoMes {
  ganhos: number;
  perdidos: number;
  valorGanho: Map<string, number>;
  /** `null` quando nada fechou no mês: «sem dado» não é 0%. */
  conversao: number | null;
  motivos: Array<{ motivo: string; quantidade: number }>;
}

/** Ganhos e perdas do mês. Quem só trocou de funil já chega filtrado por `trocou`. */
export function resultadoDoMes(
  fechados: readonly FechadoNoMes[],
  trocou: (f: FechadoNoMes) => boolean,
): ResultadoDoMes {
  const ganhos = fechados.filter((f) => f.status === "won");
  const perdidos = fechados.filter((f) => f.status === "lost" && !trocou(f));
  const porMotivo = new Map<string, number>();
  for (const p of perdidos) {
    const motivo = p.lost_reason?.trim() || "";
    porMotivo.set(motivo, (porMotivo.get(motivo) ?? 0) + 1);
  }
  const total = ganhos.length + perdidos.length;
  return {
    ganhos: ganhos.length,
    perdidos: perdidos.length,
    valorGanho: somaPorMoeda(
      ganhos.filter((g) => (g.value_cents ?? 0) > 0),
      (g) => g.value_cents,
      (g) => (g.currency ?? "").trim().toUpperCase() || "BRL",
    ),
    conversao: total === 0 ? null : Math.round((ganhos.length / total) * 100),
    motivos: [...porMotivo.entries()]
      .map(([motivo, quantidade]) => ({ motivo, quantidade }))
      .sort((a, b) => b.quantidade - a.quantidade)
      .slice(0, 5),
  };
}
