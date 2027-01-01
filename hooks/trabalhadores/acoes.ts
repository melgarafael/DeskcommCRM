"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import type {
  AchadoMudou,
  AndamentoDaProposta,
  ConectarConta,
  ConfiguracaoDosTrabalhadores,
  Criado,
  CriarEnsaio,
  CriarRotina,
  CriarTrabalhador,
  Decidir,
  LiberarCaso,
  MudarConfiguracao,
  MudarRotina,
  MudarTrabalhador,
  PedidoDeAcao,
  PedidoDeComentario,
  PedidoDeContribuicao,
  PedidoSobreAchado,
  PedirTarefa,
  PropostaParou,
  ResultadoDaContribuicao,
  SimulacaoDaRotina,
  TarefaMudou,
  TrabalhadorExportado,
  Unico,
  VirarRotina,
} from "@/lib/trabalhadores/respostas";

import { CHAVE, RAIZ } from "./raiz";

/** Escrita do módulo: devolve `data`, mostra o erro e relê o que estiver na tela, dê certo ou não. */
function useEscrita<E, R>(executar: (entrada: E) => Promise<Unico<R>>, aoFalhar: (erro: unknown, entrada: E) => void = showApiError) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (entrada: E) => (await executar(entrada)).data,
    onError: (erro, entrada) => aoFalhar(erro, entrada),
    // Depois de tempo esgotado o servidor pode ter gravado: por isso relê também no erro.
    onSettled: () => qc.invalidateQueries({ queryKey: [CHAVE] }),
  });
}

/**
 * Quem está na tela já provou o próprio acesso. Quando o pedido devolve a tarefa para a fila, esta
 * recusa fala de quem CRIOU a tarefa, ou a de cima, e a frase do servidor diria a coisa errada a quem lê.
 */
function useRecusaDoAutor<E>(devolveParaAFila: (entrada: E) => boolean) {
  const t = useT();
  return (erro: unknown, entrada: E) => {
    if (erro instanceof ApiError && erro.code === "trabalhadores_autor_sem_acesso" && devolveParaAFila(entrada)) {
      toast.warning(t("Quem criou esta tarefa, ou a tarefa de onde ela veio, não tem mais acesso. Nada mudou. Se ainda precisar, crie outra tarefa."));
    } else showApiError(erro);
  };
}

/** `chave` é a mesma enquanto o pedido for o mesmo: enviar de novo depois de uma falha não cria duas tarefas. */
export const useCriarTarefa = () =>
  useEscrita(({ chave, ...tarefa }: PedirTarefa & { chave: string }) =>
    apiClient.post<Unico<Criado>>(`${RAIZ}/tarefas`, tarefa, { idempotencyKey: chave }),
  );
export const useMudarTarefa = () =>
  useEscrita(
    ({ id, ...pedido }: PedidoDeAcao & { id: string }) =>
      apiClient.post<Unico<TarefaMudou>>(`${RAIZ}/tarefas/${id}/acoes`, pedido),
    useRecusaDoAutor(({ acao }) => acao === "retomar"),
  );
export const useComentar = (id: string) =>
  useEscrita(
    (c: PedidoDeComentario) => apiClient.post<Unico<Criado>>(`${RAIZ}/tarefas/${id}/comentarios`, c),
    useRecusaDoAutor(({ tipo }) => tipo !== "comentario"),
  );
export const useVirarRotina = (id: string) =>
  useEscrita((r: VirarRotina) => apiClient.post<Unico<Criado>>(`${RAIZ}/tarefas/${id}/virar-rotina`, r));

export const useAgirNoAchado = () =>
  useEscrita(({ id, ...pedido }: PedidoSobreAchado & { id: string }) =>
    apiClient.post<Unico<AchadoMudou>>(`${RAIZ}/achados/${id}/acoes`, pedido),
  );

export const useDecidir = (id: string) =>
  useEscrita(
    (d: Decidir) => apiClient.post<Unico<AndamentoDaProposta>>(`${RAIZ}/propostas/${id}/decidir`, d),
    useRecusaDoAutor(({ decisao }) => decisao === "pedir_ajuste"),
  );
/** Algo mudou depois da aprovação: o servidor diz o quê e, quando consegue, deixa outra proposta pronta. */
export function paradaDaProposta(erro: unknown): PropostaParou | null {
  if (!(erro instanceof ApiError) || erro.status !== 409 || !Array.isArray(erro.details?.diferencas)) return null;
  const { diferencas, nova_proposta_id } = erro.details as Partial<PropostaParou>;
  return { diferencas: diferencas ?? [], nova_proposta_id: nova_proposta_id ?? null };
}
export const useAplicar = (id: string) =>
  useEscrita(
    (_: void) => apiClient.post<Unico<AndamentoDaProposta>>(`${RAIZ}/propostas/${id}/aplicar`, {}),
    // A parada aparece inteira na tela da proposta, não num aviso que some.
    (erro) => {
      if (!paradaDaProposta(erro)) showApiError(erro);
    },
  );
/** O pedido em arquivo. Só lê; o resultado volta por `useTrazerContribuicao`. */
export const useBaixarContribuicao = (id: string) =>
  useMutation({
    mutationFn: async () =>
      (await apiClient.get<Unico<PedidoDeContribuicao>>(`${RAIZ}/contribuicoes/${id}/pedido`)).data,
    onError: showApiError,
  });
export const useTrazerContribuicao = (id: string) =>
  useEscrita((r: ResultadoDaContribuicao) =>
    apiClient.post<Unico<{ entrega_id: string }>>(`${RAIZ}/contribuicoes/${id}/resultado`, r),
  );
export const useReverter = (id: string) =>
  useEscrita((_: void) => apiClient.post<Unico<AndamentoDaProposta>>(`${RAIZ}/propostas/${id}/reverter`, {}));
export const useEnsaiar = () =>
  useEscrita((pedido: CriarEnsaio) => apiClient.post<Unico<Criado>>(`${RAIZ}/ensaios`, pedido));
/** A pessoa aceita que esta pergunta piorou: a proposta volta a poder ser aprovada. */
export const useLiberarCaso = (ensaioId: string) =>
  useEscrita((pedido: LiberarCaso) => apiClient.post<Unico<Criado>>(`${RAIZ}/ensaios/${ensaioId}/liberar`, pedido));

export const useCriarTrabalhador = () =>
  useEscrita((x: CriarTrabalhador) => apiClient.post<Unico<Criado>>(`${RAIZ}/equipe`, x));
export const useMudarTrabalhador = () =>
  useEscrita(({ id, ...x }: MudarTrabalhador & { id: string }) =>
    apiClient.patch<Unico<Criado>>(`${RAIZ}/equipe/${id}`, x),
  );
export const useClonarTrabalhador = () =>
  useEscrita((id: string) => apiClient.post<Unico<Criado>>(`${RAIZ}/equipe/${id}/clonar`, {}));
export const useImportarTrabalhador = () =>
  useEscrita((x: TrabalhadorExportado) => apiClient.post<Unico<Criado>>(`${RAIZ}/equipe/importar`, x));
export const useExportarTrabalhador = () =>
  useMutation({
    mutationFn: async (id: string) =>
      (await apiClient.get<Unico<TrabalhadorExportado>>(`${RAIZ}/equipe/${id}/exportar`)).data,
    onError: showApiError,
  });
export const useUsarModelo = () =>
  useEscrita((id: string) => apiClient.post<Unico<Criado>>(`${RAIZ}/modelos/${id}/usar`, {}));

export const useCriarRotina = () =>
  useEscrita((r: CriarRotina) => apiClient.post<Unico<Criado>>(`${RAIZ}/rotinas`, r));
export const rotinaMudou = (erro: unknown): boolean => erro instanceof ApiError && erro.code === "trabalhadores_rotina_mudou";
export const useMudarRotina = () =>
  useEscrita(
    ({ id, ...r }: MudarRotina & { id: string }) => apiClient.patch<Unico<Criado>>(`${RAIZ}/rotinas/${id}`, r),
    // Aparece no próprio formulário, com o botão de recarregar, não num aviso que some.
    (erro) => {
      if (!rotinaMudou(erro)) showApiError(erro);
    },
  );
export const useExcluirRotina = () =>
  useEscrita(async (id: string) => {
    await apiClient.delete(`${RAIZ}/rotinas/${id}`);
    return { data: null };
  });
export const useSimularRotina = () =>
  useMutation({
    mutationFn: async (id: string) =>
      (await apiClient.post<Unico<SimulacaoDaRotina>>(`${RAIZ}/rotinas/${id}/simular`, {})).data,
    onError: showApiError,
  });

export const useMudarConfiguracao = () =>
  useEscrita((c: MudarConfiguracao) => apiClient.put<Unico<ConfiguracaoDosTrabalhadores>>(`${RAIZ}/configuracao`, c));
export const useConectarConta = () =>
  useEscrita((c: ConectarConta) => apiClient.post<Unico<Criado>>(`${RAIZ}/contas`, c));
export const useDesconectarConta = () =>
  useEscrita(async (id: string) => {
    await apiClient.delete(`${RAIZ}/contas?id=${encodeURIComponent(id)}`);
    return { data: null };
  });
