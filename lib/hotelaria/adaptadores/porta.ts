/**
 * A PORTA DE ADAPTADORES: o que um adaptador de PMS (Cloudbeds, HBook, …)
 * implementa para o módulo Hotelaria. O adaptador traduz o mundo do PMS para o
 * contrato (`lib/hotelaria/contrato.ts`) e nada mais: nunca recebe cliente do
 * banco, nunca grava, nunca emite evento (doutrina de extensões nº 2). Quem grava
 * é a ingestão (`lib/hotelaria/ingestao.ts`, T3), igual para todos.
 *
 * Todo adaptador roda o kit de conformidade (`./conformidade.ts`) no seu teste.
 * Guia para quem constrói um: docs/integracao/hotelaria-adaptadores.md (T9).
 */
import { z } from "zod";

import { MOEDA, type ReservaCanonica } from "@/lib/hotelaria/contrato";
import type { Mapeamento, ResultadoDaTraducao } from "@/lib/hotelaria/mapeamento";

export interface ContextoDoAdaptador {
  /** As credenciais da propriedade, já decifradas e validadas por `AdaptadorDePms.credenciais`. */
  credenciais: unknown;
  /** O único caminho para a rede: o `fetch` com a proteção anti-SSRF de quem chama. */
  fetch: typeof fetch;
  /** O relógio. O adaptador nunca lê `Date.now()` direto (o kit testa com relógio fixo). */
  agora: () => Date;
  propriedadeId: string;
  /** O tradutor da propriedade. Só o adaptador universal usa. */
  mapeamento: Mapeamento;
}

export interface EntregaRecebida {
  corpo: unknown;
  /** Cabeçalhos em minúsculas. A autenticação da entrega já foi feita antes. */
  cabecalhos: Record<string, string>;
}

export interface ConsultaDeDisponibilidade {
  chegada: string;
  saida: string;
  adultos: number;
  criancas: number;
}

export const ofertaDeQuartoSchema = z.object({
  tipo_de_quarto: z.string().trim().min(1).max(200),
  disponiveis: z.number().int().min(0),
  preco_total_cents: z.number().int().min(0).optional(),
  moeda: z.string().regex(MOEDA).optional(),
});
export type OfertaDeQuarto = z.infer<typeof ofertaDeQuartoSchema>;

/**
 * O que `receber` devolve. É o resultado do tradutor (`traduzir`), para que um
 * erro de um adaptador chegue a quem configura do mesmo jeito que o do
 * universal: campo e motivo, nunca o valor recebido. `{ ignorar }` é a entrega
 * que não é sobre reserva (um ping, um evento de tarifa): recibo nenhum, 200.
 */
export type ResultadoDoRecebimento = ResultadoDaTraducao | { ignorar: string };

export interface AdaptadorDePms {
  /** Slug que vai em `hotelaria_propriedades.adaptador` (`^[a-z][a-z0-9_]{1,40}$`). */
  id: string;
  nome: string;
  descricao: string;
  /** Schema das credenciais que a tela pede. Ausente = o adaptador não precisa. */
  credenciais?: z.ZodTypeAny;
  /** Entrega do webhook → reservas do contrato. Nunca lança: entrega inválida é `ok: false` ou `{ ignorar }`. */
  receber?(ctx: ContextoDoAdaptador, entrega: EntregaRecebida): Promise<ResultadoDoRecebimento>;
  /** Busca no PMS o que mudou desde `desde`. Termina: no máximo 1000 reservas por rodada. */
  sincronizar?(ctx: ContextoDoAdaptador, desde: Date): AsyncIterable<ReservaCanonica>;
  disponibilidade?(ctx: ContextoDoAdaptador, consulta: ConsultaDeDisponibilidade): Promise<OfertaDeQuarto[]>;
  testarConexao?(ctx: ContextoDoAdaptador): Promise<{ ok: true } | { ok: false; motivo: string }>;
}

export const ID_DE_ADAPTADOR = /^[a-z][a-z0-9_]{1,40}$/;

/** Quantas reservas uma rodada de `sincronizar` pode entregar (o kit prende). */
export const MAXIMO_POR_SINCRONIZACAO = 1000;
