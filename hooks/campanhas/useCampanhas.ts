"use client";
/**
 * As consultas e as ações da tela de Campanhas.
 *
 * Uma campanha `running` muda sozinha (o cron envia de minuto em minuto), então
 * a tela de detalhe RECONSULTA enquanto ela anda e para quando ela para — polling
 * eterno numa campanha concluída é bateria e banco gastos para ver o mesmo número.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import type { ContagemDaCampanha, TaxasDaCampanha } from "@/lib/campanhas/metricas";
import type { FonteDaCampanha } from "@/lib/campanhas/modelo";
import type { JanelaDoNumero } from "@/lib/campanhas/previsao-de-envio";
import type { StatusDaCampanha } from "@/lib/campanhas/tipos";

export interface CampanhaDaLista {
  id: string;
  name: string;
  status: StatusDaCampanha;
  /** Nulo em campanha de e-mail (baseline: `campaigns_numero_ou_email_check`). */
  channel_session_id: string | null;
  snapshot_total: number;
  snapshot_eligible: number;
  snapshot_excluded: number;
  scheduled_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  created_by: string | null;
  /** Migration 0710: `template` = modelo aprovado pelo número oficial; 9334: `email`. */
  message_mode?: "text" | "template" | "email";
  provider_template_name?: string | null;
}

export interface CampanhaDetalhada extends CampanhaDaLista {
  /** Números EXTRAS do rodízio (migration 0377). O principal é channel_session_id. */
  channel_session_ids?: string[];
  /** Destino do card e quem atende (migration 0378). `null` = a regra do número. */
  pipeline_id?: string | null;
  stage_id?: string | null;
  agent_id?: string | null;
  description: string | null;
  message_body: string | null;
  /** Migration 9334 (#3441): assunto do e-mail; `null` nas campanhas de WhatsApp. */
  email_subject?: string | null;
  base_legal: string;
  lia_ref: string | null;
  audience_filter: Record<string, unknown>;
  content_version: number;
  prepared_at: string | null;
  paused_at: string | null;
  failure_code: string | null;
  /** A frase do motivo, quando a campanha parou sozinha por uma falha do envio inteiro. */
  failure_detail?: string | null;
  provider_template_language?: string | null;
  provider_template_variables?: Record<string, FonteDaCampanha>;
  intervalo_segundos: number | null;
  /** A27: com o mínimo, a espera de cada envio varia até este máximo. */
  intervalo_max_segundos?: number | null;
  janela_inicio_hora: number | null;
  janela_fim_hora: number | null;
  teto_diario: number | null;
  teto_horario: number | null;
  /** Migration 0711: `rapida` = tudo de uma vez pelo número oficial; `gradual` = uma por minuto. */
  velocidade?: "gradual" | "rapida" | "transmissao";
  /** Migration 0712: o id do broadcast no provedor, depois que a lista foi entregue. */
  provider_broadcast_id?: string | null;
  /** Migration 0765: texto sai em balões, um por parágrafo. */
  split_messages?: boolean;
  /** #5310: mídia anexada em campanhas por QR (imagem, vídeo ou PDF). */
  midia_storage_path?: string | null;
  midia_media_mime?: string | null;
  midia_media_size_bytes?: number | null;
  /** #6888: URL assinada para prévia da mídia salva (null se ausente ou indisponível). */
  midia_url?: string | null;
  /**
   * O modo de teste do número, ANTES de iniciar (#5386, saída 2): quantos
   * destinatários ainda na fila a trava vai recusar. `null` = nada a avisar
   * (número fora do modo de teste, ou fila toda dentro dele). Vem só quando a
   * campanha está `ready`, que é onde "Iniciar envio" e "Enviar teste" existem.
   */
  modo_de_teste?: { vao_falhar: number } | null;
  /**
   * O horário de proteção de cada número da campanha, o principal primeiro
   * (#6145). `null` = não foi possível ler, ou a campanha não está `ready`.
   */
  janelas_dos_numeros?: JanelaDoNumero[] | null;
}

export interface Destinatario {
  id: string;
  contact_id: string;
  /** Por qual número esta pessoa foi falada. `null` = ainda não saiu. */
  channel_session_id: string | null;
  status: string;
  eligibility_status: string;
  exclusion_reason: string | null;
  legenda_da_exclusao: string | null;
  /** A frase da falha (em português; a tela traduz), quando a plataforma disse por quê. */
  motivo_da_falha?: string | null;
  /**
   * O código da falha ao lado da frase (#5386): a tela decide o que oferecer
   * sem reinterpretar o texto. `pre_go_live` / `pre_go_live_indisponivel` são o
   * modo de teste do canal; o resto segue mostrando `motivo_da_falha`.
   */
  codigo_da_falha?: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  replied_at: string | null;
  contacts: { name: string | null; display_name: string | null } | null;
}

export interface Metricas {
  contagem: ContagemDaCampanha;
  taxas: TaxasDaCampanha;
  progresso: number;
  parcial: boolean;
}

export interface PreviaDaAudiencia {
  total: number;
  elegiveis: number;
  excluidos: number;
  motivos: Record<string, number>;
  /** O recorte bateu o teto de 20.000 negócios e há linha além dele (#2404). */
  truncado: boolean;
  amostra: Array<{ nome: string | null; motivo: string | null }>;
  legenda: Record<string, string>;
}

/** Campanha que ainda vai mudar sozinha — é quem justifica reconsultar. */
const EM_MOVIMENTO: ReadonlySet<StatusDaCampanha> = new Set([
  "preparing",
  "running",
  "scheduled",
]);

export function useCampanhas(filtros: { status?: string; limit?: number }) {
  return useInfiniteQuery({
    queryKey: ["campanhas", filtros],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams();
      if (filtros.status) qs.set("status", filtros.status);
      qs.set("limit", String(filtros.limit ?? 30));
      if (pageParam) qs.set("cursor", pageParam);
      try {
        return await apiClient.get<{ data: CampanhaDaLista[]; meta?: { cursor?: string; has_more?: boolean } }>(
          `/api/v1/campaigns?${qs.toString()}`,
        );
      } catch (err) {
        showApiError(err);
        throw err;
      }
    },
    getNextPageParam: (ultima) => (ultima.meta?.has_more ? ultima.meta.cursor : undefined),
  });
}

export function useCampanha(id: string) {
  return useQuery({
    queryKey: ["campanha", id],
    queryFn: async () => (await apiClient.get<{ data: CampanhaDetalhada }>(`/api/v1/campaigns/${id}`)).data,
    refetchInterval: (q) => (q.state.data && EM_MOVIMENTO.has(q.state.data.status) ? 10_000 : false),
  });
}

export function useMetricasDaCampanha(id: string, status?: StatusDaCampanha) {
  return useQuery({
    queryKey: ["campanha-metricas", id],
    queryFn: async () =>
      (await apiClient.get<{ data: Metricas }>(`/api/v1/campaigns/${id}/metrics`)).data,
    refetchInterval: status && EM_MOVIMENTO.has(status) ? 10_000 : false,
  });
}

export function useDestinatarios(id: string, filtros: { status?: string }) {
  return useInfiniteQuery({
    queryKey: ["campanha-destinatarios", id, filtros],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams();
      if (filtros.status) qs.set("status", filtros.status);
      qs.set("limit", "50");
      if (pageParam) qs.set("cursor", pageParam);
      return await apiClient.get<{
        data: Destinatario[];
        meta?: { cursor?: string; has_more?: boolean };
      }>(`/api/v1/campaigns/${id}/recipients?${qs.toString()}`);
    },
    getNextPageParam: (ultima) => (ultima.meta?.has_more ? ultima.meta.cursor : undefined),
  });
}

export type AcaoDeCampanha =
  | "preparar"
  | "iniciar"
  | "agendar"
  | "pausar"
  | "retomar"
  | "cancelar"
  | "duplicar"
  | "testar";

export function useAcaoDeCampanha(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (entrada: { acao: AcaoDeCampanha; corpo?: Record<string, unknown> }) =>
      await apiClient.post<{ data: Record<string, unknown> }>(
        `/api/v1/campaigns/${id}/${entrada.acao}`,
        entrada.corpo ?? {},
      ),
    // Também na falha: uma ação pode gravar parte antes de falhar (o
    // cancelamento sem a fila fechada), e a tela tem de mostrar o estado real.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["campanha", id] });
      void qc.invalidateQueries({ queryKey: ["campanha-metricas", id] });
      void qc.invalidateQueries({ queryKey: ["campanha-destinatarios", id] });
      void qc.invalidateQueries({ queryKey: ["campanhas"] });
    },
    onError: (err) => showApiError(err),
  });
}

export function usePreviaDaAudiencia() {
  return useMutation({
    mutationFn: async (corpo: {
      audience_filter: Record<string, unknown>;
      message_body: string;
      campaign_id?: string;
      modelo?: {
        channel_session_id: string;
        name: string;
        language: string;
        variables: Record<string, FonteDaCampanha>;
      };
    }) => (await apiClient.post<{ data: PreviaDaAudiencia }>("/api/v1/campaigns/preview", corpo)).data,
    onError: (err) => showApiError(err),
  });
}

export function useCriarCampanha() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (corpo: Record<string, unknown>) =>
      (await apiClient.post<{ data: CampanhaDaLista }>("/api/v1/campaigns", corpo)).data,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["campanhas"] }),
    onError: (err) => showApiError(err),
  });
}

export function useEditarCampanha(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (corpo: Record<string, unknown>) =>
      (await apiClient.patch<{ data: CampanhaDetalhada }>(`/api/v1/campaigns/${id}`, corpo)).data,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["campanha", id] });
      void qc.invalidateQueries({ queryKey: ["campanhas"] });
    },
    onError: (err) => showApiError(err),
  });
}

/** Uma variável de um modelo, como a campanha a mostra (rota `campaigns/modelos`). */
export interface VariavelDoModelo {
  chave: string;
  rotulo: string;
  tipo: "texto" | "midia" | "sufixo_de_link" | "cupom" | "nao_suportada";
  origens: FonteDaCampanha["kind"][];
  contexto_antes: string;
  contexto_depois: string;
}

export interface ModeloParaCampanha {
  name: string;
  language: string;
  status: string;
  category: string | null;
  aprovado: boolean;
  parameter_format: string | null;
  components: unknown;
  saved_values: Record<string, string>;
  variaveis: VariavelDoModelo[];
}

/**
 * O que uma campanha pode mandar pelo número escolhido: o modo dele e, no
 * oficial, os modelos espelhados da conexão. `enabled` só com número escolhido.
 */
export function useModelosDaCampanha(channelSessionId: string) {
  return useQuery({
    queryKey: ["campanhas", "modelos", channelSessionId],
    enabled: channelSessionId !== "",
    queryFn: async () =>
      (
        await apiClient.get<{
          data: { modo: "text" | "template" | null; transmissao: boolean; modelos: ModeloParaCampanha[] };
        }>(
          `/api/v1/campaigns/modelos?channel_session_id=${encodeURIComponent(channelSessionId)}`,
        )
      ).data,
  });
}
