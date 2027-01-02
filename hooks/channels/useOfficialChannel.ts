"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import type { OrigemDaConexaoOficial } from "@/lib/channels/meta/origem-da-conexao";
import type { NumeroNoServico } from "@/lib/channels/servico-de-conexao/api";

export interface OfficialChannelState {
  /**
   * A janela da Meta (Embedded Signup, #4074). `null`/ausente = a instalação não
   * cadastrou App ID, Configuration ID e chave secreta em `/admin/meta`, e o botão
   * não aparece.
   */
  embeddedSignup?: { appId: string; configId: string; graphVersion: string } | null;
  /**
   * O serviço de conexão que esta instalação oferece (módulo `conexao_por_servico`).
   * `null`/ausente = módulo desligado, e o cartão não aparece.
   */
  servicoDeConexao?: { rotulo: string; urlDeCadastro: string } | null;
  /** As mensagens DESTE número chegam pelo serviço: não há webhook para colar na Meta. */
  entregaPeloServico?: boolean;
  channel_session_id?: string | null;
  connected: boolean;
  /** Existe token gravado? O token em si NUNCA volta — ver a rota. */
  hasToken: boolean;
  phoneNumberId: string | null;
  wabaId: string | null;
  /** Base pública da API — usada no painel "Para integrar". */
  endpoint: string | null;
  displayName: string | null;
  phoneNumber: string | null;
  status: string | null;
  /**
   * DE ONDE veio a conexão (#4074): `embedded_signup` = janela da Meta com o app
   * da instalação; `token_manual` = credencial colada na aba; a terceira = o serviço
   * de conexão. `inferida` marca
   * as linhas anteriores à migration 9328, que só podiam ser manuais. `null` =
   * coluna ausente ou valor desconhecido — a tela não inventa rótulo.
   */
  origem?: {
    valor: OrigemDaConexaoOficial;
    rotulo: string;
    inferida: boolean;
  } | null;
  webhook: {
    callbackUrl: string;
    verifyToken: string | null;
    /**
     * De onde vem o token que vale. `instalacao` = cadastrado na tela de
     * administração: existe, mas não volta num GET (foi mostrado uma vez, lá).
     * Opcional: ausente é lido como desconhecido, e a tela cai no aviso genérico.
     */
    verifyTokenOrigem?: "ambiente" | "instalacao" | null;
    /** Onde se cadastra o App da Meta — só para quem pode abrir a tela da instalação. */
    configurarEm?: string | null;
    fields: string[];
  } | null;
  /**
   * O que a instalação já fez SOZINHA com o webhook deste número (fatia F1 da #850):
   * a Meta foi apontada para o endereço desta sessão, ou ainda não.
   *
   * `registrado: false` NÃO é canal quebrado: ele envia normalmente; o que depende
   * disto é a ENTREGA. Nulo = banco sem a migration 0311 (a tela volta ao passo
   * manual, que é o estado anterior — e continua verdadeiro).
   */
  webhookRegistro: {
    registrado: boolean;
    url: string | null;
    erro: string | null;
    em: string | null;
  } | null;
}

export interface ConnectInput {
  phone_number_id: string;
  waba_id: string;
  token: string;
}

export interface RegistroDoWebhook {
  registrado: boolean;
  url: string | null;
  erro: string | null;
  em: string;
  callbackUrl: string;
}

export function useOfficialChannel() {
  return useQuery({
    queryKey: ["official-channel"],
    queryFn: async () => apiClient.get<{ data: OfficialChannelState }>("/api/v1/channels/official"),
    staleTime: 15_000,
  });
}

export function useConnectOfficialChannel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: ConnectInput) =>
      apiClient.post<{ data: { connected: boolean; displayName: string; phoneNumber: string | null } }>(
        "/api/v1/channels/official",
        input,
      ),
    onError: showApiError,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["official-channel"] });
    },
  });
}

export interface EmbeddedSignupInput {
  code: string;
  /** Na coexistência a Meta pode não mandar o número; o servidor o busca pela conta. */
  phone_number_id?: string;
  waba_id: string;
  modo?: "coexistencia" | "padrao";
}

/** Conecta o número escolhido na janela da Meta (Embedded Signup, #4074). */
export function useConnectOfficialEmbeddedSignup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: EmbeddedSignupInput) =>
      apiClient.post<{ data: { connected: boolean; displayName: string; phoneNumber: string | null } }>(
        "/api/v1/channels/official/embedded-signup",
        input,
      ),
    onError: showApiError,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["official-channel"] });
    },
  });
}

/** Os números da conta no serviço de conexão. A chave vai no corpo e não é guardada. */
export function useNumerosDoServico() {
  return useMutation({
    mutationFn: async (chave: string) =>
      apiClient.post<{ data: { numeros: NumeroNoServico[] } }>("/api/v1/channels/official/connection-service", {
        acao: "listar",
        chave,
      }),
    onError: showApiError,
  });
}

/** O número já entrega noutro sistema — a resposta que pede confirmação, e não um erro. */
export function entregaEmOutroSistema(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.code !== "state_conflict") return null;
  const atual = err.details?.entrega_atual;
  return typeof atual === "string" ? atual : null;
}

export function useConectarPeloServico() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { chave: string; numero: string; substituir_entrega: boolean }) =>
      apiClient.post<{
        data: {
          displayName: string;
          phoneNumber: string | null;
          webhookRegistro: { registrado: boolean; erro: string | null } | null;
        };
      }>(
        "/api/v1/channels/official/connection-service",
        { acao: "conectar", ...input },
        // São até cinco chamadas em sequência, ao serviço e à Meta. Desistir antes não
        // cancela nada no servidor: só esconde da tela se conectou ou não.
        { timeoutMs: 90_000 },
      ),
    onError: (err) => {
      if (entregaEmOutroSistema(err) === null) showApiError(err);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["official-channel"] });
    },
  });
}

/**
 * "Tentar de novo" o registro do webhook — sem pedir a credencial outra vez.
 *
 * A rota responde 200 mesmo quando a Meta recusa (o motivo vem em `erro`), e é de
 * propósito: aqui o que interessa é o MOTIVO na tela. Por isso não há toast de erro
 * genérico no sucesso — a invalidação recarrega o estado e o aviso âmbar com o motivo
 * fica onde o operador pode lê-lo, em vez de desaparecer em três segundos.
 */
export function useRegistrarWebhookOficial() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      apiClient.post<{ data: RegistroDoWebhook }>("/api/v1/channels/official/webhook", {}),
    onError: showApiError,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["official-channel"] });
    },
  });
}
