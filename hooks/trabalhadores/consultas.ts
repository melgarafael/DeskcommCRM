"use client";

import { useEffect } from "react";
import { useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import { TAREFA_ENCERRADA, type SituacaoDaTarefa, type SituacaoDoItem } from "@/lib/trabalhadores/contratos";
import {
  comOSistema,
  gatilhoSchema,
  type AnaliseDetalhe,
  type AvaliacaoDoResultado,
  type ConfiguracaoDosTrabalhadores,
  type ContasEExecutor,
  type ConversaDaAnalise,
  type DisparoDaRotina,
  type EnsaioDetalhe,
  type EnsaioResumo,
  type EventoDaTarefa,
  type EventosDaTarefa,
  type FiltroDeProposta,
  type FiltroDeTarefa,
  type Gatilho,
  type InicioDosTrabalhadores,
  type ModeloDeTrabalhador,
  type Pagina,
  type PendenciasDaTarefa,
  type PreviaDaRotina,
  type PropostaDetalhe,
  type PropostaResumo,
  type Rotina,
  type TarefaDetalhe,
  type TarefaResumo,
  type Trabalhador,
  type Unico,
} from "@/lib/trabalhadores/respostas";

import { CHAVE, RAIZ } from "./raiz";


const VIVA_MS = 4_000;
const PARADA_MS = 20_000;

const encerrada = (s: SituacaoDaTarefa) => TAREFA_ENCERRADA.includes(s);
const andando = (x: PendenciasDaTarefa & { situacao: SituacaoDaTarefa }) => x.situacao === "na_fila" || x.situacao === "em_execucao" || comOSistema(x);

function rota(caminho: string, filtros: Record<string, string | undefined> = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(filtros)) if (v) q.set(k, v);
  const texto = q.toString();
  return `${RAIZ}${caminho}${texto ? `?${texto}` : ""}`;
}

const ler = async <T>(caminho: string, filtros?: Record<string, string | undefined>): Promise<T> =>
  (await apiClient.get<Unico<T>>(rota(caminho, filtros))).data;

function usePaginas<T>(
  chave: readonly unknown[],
  caminho: string,
  filtros: Record<string, string | undefined>,
  opcoes: { enabled?: boolean; intervalo?: (itens: T[]) => number | false } = {},
) {
  return useInfiniteQuery({
    queryKey: [CHAVE, ...chave, filtros],
    enabled: opcoes.enabled ?? true,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => apiClient.get<Pagina<T>>(rota(caminho, { ...filtros, cursor: pageParam })),
    getNextPageParam: (p) => (p.meta?.has_more ? (p.meta.cursor ?? undefined) : undefined),
    refetchInterval: (q) => opcoes.intervalo?.(q.state.data?.pages.flatMap((p) => p.data) ?? []) ?? false,
  });
}

export function useInicio(desde: string | null) {
  return useQuery({
    queryKey: [CHAVE, "inicio", desde],
    queryFn: () => ler<InicioDosTrabalhadores>("/inicio", { desde: desde ?? undefined }),
    refetchInterval: (q) => (q.state.data?.trabalhando_agora.length || q.state.data?.na_fila ? 8_000 : 30_000),
  });
}

export function useTarefas(filtros: { filtro: FiltroDeTarefa; busca?: string }) {
  return usePaginas<TarefaResumo>(
    ["tarefas"],
    "/tarefas",
    { filtro: filtros.filtro === "todas" ? undefined : filtros.filtro, busca: filtros.busca },
    { intervalo: (itens) => (itens.some((x) => andando(x)) ? 8_000 : 30_000) },
  );
}

/** Junta a leva nova à que já está na tela: sem repetir, em ordem. */
export function juntarEventos(antes: EventosDaTarefa | undefined, leva: EventosDaTarefa): EventosDaTarefa {
  if (!antes) return leva;
  const porSeq = new Map<number, EventoDaTarefa>();
  for (const e of [...antes.eventos, ...leva.eventos]) porSeq.set(e.seq, e);
  return {
    ...leva,
    eventos: [...porSeq.values()].sort((a, b) => a.seq - b.seq),
    ultimo_seq: Math.max(antes.ultimo_seq, leva.ultimo_seq),
  };
}

const chaveDosEventos = (id: string) => [CHAVE, "eventos", id] as const;

async function buscarEventos(qc: QueryClient, id: string): Promise<EventosDaTarefa> {
  const antes = qc.getQueryData<EventosDaTarefa>(chaveDosEventos(id));
  return juntarEventos(antes, await ler<EventosDaTarefa>(`/tarefas/${id}/eventos`, { depois: String(antes?.ultimo_seq ?? 0) }));
}

/**
 * A tarefa ao vivo. Os eventos são pedidos só a partir do último visto; quando chega um evento que
 * o retrato da tarefa ainda não reflete, o retrato é relido. Tarefa encerrada para de perguntar.
 */
export function useTarefaAoVivo(id: string) {
  const qc = useQueryClient();
  const tarefa = useQuery({ queryKey: [CHAVE, "tarefa", id], queryFn: () => ler<TarefaDetalhe>(`/tarefas/${id}`) });
  const eventos = useQuery({
    queryKey: chaveDosEventos(id),
    queryFn: () => buscarEventos(qc, id),
    refetchInterval: (q) => {
      const d = q.state.data;
      if (!d) return PARADA_MS;
      if (d.tem_mais) return 500;
      if (encerrada(d.situacao)) return false;
      return andando({ decisoes_pendentes: 0, sem_confirmacao: 0, aplicando: false, ...tarefa.data, situacao: d.situacao }) ? VIVA_MS : PARADA_MS;
    },
  });
  const chegou = eventos.data?.ultimo_seq ?? 0;
  const refletido = tarefa.data?.evento_seq;
  useEffect(() => {
    if (refletido !== undefined && chegou > refletido) {
      void qc.invalidateQueries({ queryKey: [CHAVE, "tarefa", id] });
    }
    // Só um evento NOVO relê o retrato: se `refletido` entrasse aqui, um retrato atrasado pediria outro sem parar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chegou, id, qc]);
  return { tarefa, eventos };
}

export function useAnalise(id: string) {
  return useQuery({ queryKey: [CHAVE, "analise", id], queryFn: () => ler<AnaliseDetalhe>(`/analises/${id}`) });
}
export function useConversasDaAnalise(id: string, enabled: boolean) {
  return usePaginas<ConversaDaAnalise>(["analise-conversas", id], `/analises/${id}/conversas`, {}, { enabled });
}

export function usePropostas(situacao: FiltroDeProposta) {
  return usePaginas<PropostaResumo>(["propostas"], "/propostas", { situacao }, { intervalo: () => 30_000 });
}
export function useProposta(id: string) {
  return useQuery({
    queryKey: [CHAVE, "proposta", id],
    queryFn: () => ler<PropostaDetalhe>(`/propostas/${id}`),
    // Quem volta do teste, ou da tarefa, decide sobre o estado de agora.
    refetchOnMount: "always",
    refetchInterval: (q) => {
      const s = q.state.data?.situacao;
      if (s === "em_revisao" && (q.state.data?.em_teste || ["na_fila", "rodando"].includes(q.state.data?.ultimo_teste?.situacao ?? ""))) return VIVA_MS;
      const tem = (item: SituacaoDoItem) => q.state.data?.itens.some((i) => i.situacao === item);
      if (s === "aplicando" || s === "aprovada" || tem("revertendo")) return VIVA_MS;
      return s === "em_revisao" || tem("incerto") ? PARADA_MS : false;
    },
  });
}

export function useEnsaios() {
  return usePaginas<EnsaioResumo>(["ensaios"], "/ensaios", {});
}
export function useEnsaio(id: string) {
  return useQuery({
    queryKey: [CHAVE, "ensaio", id],
    queryFn: () => ler<EnsaioDetalhe>(`/ensaios/${id}`),
    refetchInterval: (q) => (["na_fila", "rodando"].includes(q.state.data?.situacao ?? "") ? VIVA_MS : false),
  });
}

export function useAvaliacoes(tarefaId?: string) {
  return usePaginas<AvaliacaoDoResultado>(["avaliacoes"], "/avaliacoes", { tarefa_id: tarefaId });
}

export function useEquipe() {
  return useQuery({ queryKey: [CHAVE, "equipe"], queryFn: () => ler<Trabalhador[]>("/equipe"), refetchOnWindowFocus: "always" });
}
export function useModelos() {
  return useQuery({ queryKey: [CHAVE, "modelos"], queryFn: () => ler<ModeloDeTrabalhador[]>("/modelos") });
}

export function useRotinas() {
  return useQuery({ queryKey: [CHAVE, "rotinas"], queryFn: () => ler<Rotina[]>("/rotinas"), refetchInterval: 60_000 });
}
export function useDisparos(id: string, enabled: boolean) {
  return usePaginas<DisparoDaRotina>(["disparos", id], `/rotinas/${id}/disparos`, {}, { enabled });
}
/** As próximas datas do horário que está no formulário. Rotina por evento não tem data. */
export function usePreviaDaRotina(gatilho: Gatilho) {
  const valido = gatilho.gatilho === "horario" && gatilhoSchema.safeParse(gatilho).success;
  return useQuery({
    queryKey: [CHAVE, "previa", gatilho],
    enabled: valido,
    queryFn: async () => (await apiClient.post<Unico<PreviaDaRotina>>(`${RAIZ}/rotinas/previa`, gatilho)).data,
  });
}

export function useConfiguracao() {
  return useQuery({
    queryKey: [CHAVE, "configuracao"],
    queryFn: () => ler<ConfiguracaoDosTrabalhadores>("/configuracao"),
  });
}
export function useContas(enabled = true) {
  return useQuery({
    queryKey: [CHAVE, "contas"],
    enabled,
    queryFn: () => ler<ContasEExecutor>("/contas"),
    refetchInterval: 15_000,
  });
}
