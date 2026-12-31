/**
 * O que as telas de hotéis leem da API (`app/api/v1/hotelaria/propriedades`).
 * Os campos cifrados nunca chegam aqui.
 */
import { ApiError } from "@/lib/api/types";
import type { CampoCanonico, StatusCanonico } from "@/lib/hotelaria/contrato";
import type { Formato, Mapeamento } from "@/lib/hotelaria/mapeamento";

export type EstadoDaConexao = "recebendo" | "falhando" | "nunca_recebeu";

export interface HotelDaLista {
  id: string;
  nome: string;
  adaptador: string;
  ativa: boolean;
  channel_session_id: string | null;
  funil_id: string | null;
  ultimo_recebimento_em: string | null;
  falhas_seguidas: number;
  estado_da_conexao: EstadoDaConexao;
}

export interface Recebimento {
  id: string;
  recebido_em: string;
  origem: "webhook" | "api" | "sincronizacao" | "teste";
  estado: "processado" | "repetido" | "desatualizado" | "recusado";
  erro: string | null;
  external_id: string | null;
}

export interface HotelDetalhado extends HotelDaLista {
  fuso: string;
  horario_checkin: string | null;
  horario_checkout: string | null;
  link_de_avaliacao: string | null;
  mapeamento: Mapeamento;
  etapa_por_status: Partial<Record<StatusCanonico, string>>;
  capturando_amostra: boolean;
  amostra: unknown;
  amostra_em: string | null;
  caminho_da_entrada: string;
  recebimentos: Recebimento[];
}

export const URL_DOS_HOTEIS = "/api/v1/hotelaria/propriedades";

/** O nome que a tela mostra para o adaptador (o vocabulário vive no registro). */
export function nomeDoAdaptador(id: string, t: (texto: string) => string): string {
  return id === "universal" ? t("Conexão universal") : id;
}

/** A frase da API quando ela veio no envelope da casa; senão, a frase dada. */
export function mensagemDoErro(erro: unknown, padrao: string): string {
  if (erro instanceof ApiError && !erro.semEnvelope && erro.message) return erro.message;
  return padrao;
}

/** Os rótulos dos campos do contrato, na ordem do tradutor. */
export const ROTULO_DO_CAMPO: Readonly<Record<CampoCanonico, string>> = {
  id_externo: "Código da reserva",
  status: "Status",
  chegada: "Chegada",
  saida: "Saída",
  "hospede.nome": "Nome do hóspede",
  "hospede.telefone": "Telefone do hóspede",
  "hospede.email": "E-mail do hóspede",
  quarto: "Quarto",
  tipo_de_quarto: "Tipo de quarto",
  adultos: "Adultos",
  criancas: "Crianças",
  valor_total_cents: "Valor total",
  valor_em_aberto_cents: "Valor em aberto",
  moeda: "Moeda",
  canal: "Canal de venda",
  observacoes: "Observações",
  atualizado_em: "Data de atualização",
};

export const ROTULO_DO_FORMATO: Readonly<Record<Formato, string>> = {
  texto: "Texto",
  numero: "Número",
  data_iso: "Data (2026-12-20)",
  data_br: "Data (20/12/2026)",
  dinheiro_decimal: "Dinheiro (1234,56)",
  telefone_br: "Telefone do Brasil",
};

export const ROTULO_DO_STATUS: Readonly<Record<StatusCanonico, string>> = {
  pendente: "Pendente",
  confirmada: "Confirmada",
  hospedada: "Hospedada",
  finalizada: "Finalizada",
  cancelada: "Cancelada",
  nao_compareceu: "Não compareceu",
};

/** Uma folha do JSON da amostra: o caminho no formato do tradutor e o valor. */
export interface Folha {
  caminho: string;
  valor: string;
}

/**
 * As folhas da amostra (`booking.guest.phones[0]`), para o seletor de caminho.
 * Para na profundidade 12 e em 500 folhas: amostra é uma reserva, não um dump.
 */
export function folhasDaAmostra(raiz: unknown): Folha[] {
  const saida: Folha[] = [];
  const andar = (no: unknown, caminho: string, profundidade: number) => {
    if (saida.length >= 500 || profundidade > 12) return;
    if (Array.isArray(no)) {
      no.forEach((filho, i) => andar(filho, `${caminho}[${i}]`, profundidade + 1));
      return;
    }
    if (no !== null && typeof no === "object") {
      for (const [chave, filho] of Object.entries(no as Record<string, unknown>)) {
        // O tradutor lê caminho com ponto e índice: chave com ponto ou colchete não é endereçável.
        if (/[.[\]\s]/.test(chave) || !chave) continue;
        andar(filho, caminho ? `${caminho}.${chave}` : chave, profundidade + 1);
      }
      return;
    }
    if (caminho) saida.push({ caminho, valor: no === null ? "null" : String(no) });
  };
  andar(raiz, "", 0);
  return saida;
}

/** Os caminhos que apontam para uma LISTA (candidatos a "várias reservas na mesma entrega"). */
export function listasDaAmostra(raiz: unknown): string[] {
  const saida: string[] = [];
  const andar = (no: unknown, caminho: string, profundidade: number) => {
    if (profundidade > 6 || saida.length >= 50) return;
    if (Array.isArray(no)) {
      if (caminho && no.some((i) => i !== null && typeof i === "object")) saida.push(caminho);
      return;
    }
    if (no !== null && typeof no === "object") {
      for (const [chave, filho] of Object.entries(no as Record<string, unknown>)) {
        if (/[.[\]\s]/.test(chave) || !chave) continue;
        andar(filho, caminho ? `${caminho}.${chave}` : chave, profundidade + 1);
      }
    }
  };
  andar(raiz, "", 0);
  return saida;
}
