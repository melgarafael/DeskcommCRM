/**
 * PRAZOS DO FUNIL, seção do Desempenho — a conta, sem banco nem tela.
 *
 * Um funil por vez: quantos negócios há em cada etapa, há quanto tempo estão
 * nela contra o prazo da própria etapa, e o que está sem cuidado.
 *
 * O tempo é o da ENTRADA NA ETAPA (`horasNaEtapa`, a mesma âncora dos
 * relatórios), contra `crm_stages.expected_duration_hours`. Etapa sem prazo não
 * ganha um prazo inventado: o negócio fica «sem prazo».
 */
import { horasNaEtapa } from "@/lib/metrics/tempo-da-etapa";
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

/** «6 h», «1 d 12 h», «90 d»: o prazo da etapa pode ser configurado em horas. */
export function diasEHoras(horas: number): string {
  const total = Math.round(horas);
  const dias = Math.floor(total / 24);
  const resto = total % 24;
  if (!dias) return `${resto} h`;
  return resto ? `${dias} d ${resto} h` : `${dias} d`;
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
  due_date: string | null;
}

export interface CaixaDaEtapa {
  /** `null` = a caixa «Fora das etapas». */
  id: string | null;
  nome: string;
  quantidade: number;
  valor: Map<string, number>;
  prazoHoras: number | null;
  medianaHoras: number | null;
  semaforos: Record<Semaforo, number>;
}

export interface PrazosDoFunil {
  abertos: number;
  /** Soma do valor dos abertos, por moeda. */
  valor: Map<string, number>;
  caixas: CaixaDaEtapa[];
  /** Abertos sem etapa, ou em etapa que não está no quadro. Sem eles a soma não fecha. */
  foraDasEtapas: CaixaDaEtapa | null;
  estourados: number;
  semProximaTarefa: number;
  comTarefaAtrasada: number;
  semValor: number;
}

const moedaDe = (n: NegocioDoPainel) => (n.currency ?? "").trim().toUpperCase() || "BRL";
const temValor = (n: NegocioDoPainel) => (n.value_cents ?? 0) > 0;

export function montarPrazosDoFunil(entrada: {
  etapas: readonly EtapaDoPainel[];
  negocios: readonly NegocioDoPainel[];
  /** Só as tarefas ainda abertas. */
  tarefas: readonly TarefaDoPainel[];
  agora: Date;
}): PrazosDoFunil {
  const { etapas, negocios, tarefas, agora } = entrada;

  const comTarefa = new Set<string>();
  const atrasados = new Set<string>();
  for (const tarefa of tarefas) {
    if (!tarefa.lead_id) continue;
    comTarefa.add(tarefa.lead_id);
    if (tarefa.due_date && new Date(tarefa.due_date).getTime() < agora.getTime()) {
      atrasados.add(tarefa.lead_id);
    }
  }

  const etapaPorId = new Map(etapas.map((e) => [e.id, e]));
  const itens = negocios.map((n) => {
    const etapa = n.stage_id ? etapaPorId.get(n.stage_id) : undefined;
    const horas = horasNaEtapa(n, agora);
    return { negocio: n, etapa, horas, cor: semaforo(horas, etapa?.expected_duration_hours ?? null) };
  });

  const caixa = (
    id: string | null,
    nome: string,
    prazoHoras: number | null,
    daCaixa: typeof itens,
  ): CaixaDaEtapa => {
    const horas = daCaixa.map((i) => i.horas).sort((a, b) => a - b);
    const meio = Math.floor(horas.length / 2);
    const mediana = horas.length === 0
      ? null
      : horas.length % 2
        ? horas[meio]!
        : (horas[meio - 1]! + horas[meio]!) / 2;
    const semaforos = { verde: 0, amarelo: 0, vermelho: 0, estourado: 0, sem_prazo: 0 };
    for (const i of daCaixa) semaforos[i.cor] += 1;
    return {
      id,
      nome,
      quantidade: daCaixa.length,
      valor: somaPorMoeda(daCaixa.map((i) => i.negocio).filter(temValor), (n) => n.value_cents, moedaDe),
      prazoHoras,
      medianaHoras: mediana,
      semaforos,
    };
  };

  const fora = itens.filter((i) => !i.etapa);

  return {
    abertos: negocios.length,
    valor: somaPorMoeda(negocios.filter(temValor), (n) => n.value_cents, moedaDe),
    caixas: etapas.map((e) =>
      caixa(e.id, e.name, e.expected_duration_hours, itens.filter((i) => i.etapa?.id === e.id)),
    ),
    foraDasEtapas: fora.length ? caixa(null, "", null, fora) : null,
    estourados: itens.filter((i) => i.cor === "estourado").length,
    semProximaTarefa: negocios.filter((n) => !comTarefa.has(n.id)).length,
    comTarefaAtrasada: negocios.filter((n) => atrasados.has(n.id)).length,
    semValor: negocios.filter((n) => !temValor(n)).length,
  };
}
