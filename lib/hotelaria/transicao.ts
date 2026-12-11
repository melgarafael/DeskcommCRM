/**
 * A decisão de cada reserva que chega: aplica ou não, e quais eventos de
 * automação ela gera. Pura — é ela que impede a reserva cancelada de "voltar"
 * por um evento atrasado (R2 do plano) e o hóspede de receber a mesma
 * mensagem duas vezes (a chave da entrega, R1).
 *
 * Decisão 4 do parecer (docs/superpowers/specs/2026-12-03-hotelaria-design.md):
 * com `atualizado_em` dos dois lados, vale o mais novo, sempre (inclusive
 * reativar uma cancelada, que PMS reais fazem). Sem ele, o status só anda para
 * frente e os terminais não saem do lugar.
 */
import { createHash } from "node:crypto";

import type { ReservaCanonica, StatusCanonico } from "@/lib/hotelaria/contrato";

export type EstadoGravado = {
  status: StatusCanonico;
  chegada: string;
  saida: string;
  /** `hotelaria_reservas.versao_externa` como o banco devolveu (microssegundos e fuso inclusos). */
  versao_externa: string | null;
};

export type TipoDeEvento =
  | "hotelaria.reserva_confirmada"
  | "hotelaria.checkin"
  | "hotelaria.checkout"
  | "hotelaria.reserva_cancelada"
  | "hotelaria.nao_compareceu"
  | "hotelaria.datas_alteradas";

export type DecisaoDeTransicao =
  | { aplicar: false; motivo: "versao_antiga" | "status_retrocede" }
  | { aplicar: true; eventos: TipoDeEvento[]; statusMudou: boolean; datasMudaram: boolean };

/** O evento que cada status emite ao ser alcançado. `pendente` não emite nada. */
export const EVENTO_DO_STATUS: Readonly<Record<StatusCanonico, TipoDeEvento | null>> = {
  pendente: null,
  confirmada: "hotelaria.reserva_confirmada",
  hospedada: "hotelaria.checkin",
  finalizada: "hotelaria.checkout",
  cancelada: "hotelaria.reserva_cancelada",
  nao_compareceu: "hotelaria.nao_compareceu",
};

const POSTO: Readonly<Partial<Record<StatusCanonico, number>>> = {
  pendente: 0,
  confirmada: 1,
  hospedada: 2,
  finalizada: 3,
};
const TERMINAIS: ReadonlySet<StatusCanonico> = new Set(["finalizada", "cancelada", "nao_compareceu"]);

/**
 * Instante ISO-8601 em MICROssegundos desde a época, ou `null` se ilegível.
 *
 * `Date` do JS só tem milissegundos e o `timestamptz` do banco tem
 * microssegundos: comparar por `new Date()` faria dois instantes diferentes
 * no mesmo milissegundo parecerem iguais. Aceita a forma do PostgREST
 * (`2026-12-01T10:00:00.123456+00:00`) e a do Postgres (`2026-12-01 10:00:00.123456+00`).
 */
export function instanteEmMicrossegundos(texto: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.(\d+))?\s*(Z|[+-]\d{2}(?::?\d{2})?)$/i.exec(texto.trim());
  if (!m || !m[4]) return null;
  let fuso = m[4].toUpperCase();
  if (/^[+-]\d{2}$/.test(fuso)) fuso += ":00";
  else if (/^[+-]\d{4}$/.test(fuso)) fuso = `${fuso.slice(0, 3)}:${fuso.slice(3)}`;
  const fracao = (m[3] ?? "").padEnd(6, "0").slice(0, 6);
  const ms = Date.parse(`${m[1]}T${m[2]}${fuso}`);
  if (!Number.isFinite(ms)) return null;
  return ms * 1000 + Number(fracao);
}

export function decidirTransicao(atual: EstadoGravado | null, nova: ReservaCanonica): DecisaoDeTransicao {
  if (atual === null) {
    // Reserva nova: só o evento do status em que ela JÁ está. Quem é importado
    // hospedado não ganha "confirmação" retroativa.
    const evento = EVENTO_DO_STATUS[nova.status];
    return { aplicar: true, eventos: evento ? [evento] : [], statusMudou: true, datasMudaram: false };
  }

  const versaoNova = nova.atualizado_em ? instanteEmMicrossegundos(nova.atualizado_em) : null;
  const versaoGravada = atual.versao_externa ? instanteEmMicrossegundos(atual.versao_externa) : null;
  const statusMudou = atual.status !== nova.status;

  if (versaoNova !== null && versaoGravada !== null) {
    if (versaoNova < versaoGravada) return { aplicar: false, motivo: "versao_antiga" };
    // Mais nova (ou a mesma): vale o que o PMS diz, em qualquer direção.
  } else if (statusMudou) {
    if (TERMINAIS.has(atual.status)) return { aplicar: false, motivo: "status_retrocede" };
    const postoNovo = POSTO[nova.status];
    const postoAtual = POSTO[atual.status];
    // Cancelar e não comparecer saem de qualquer status não terminal.
    if (postoNovo !== undefined && postoAtual !== undefined && postoNovo < postoAtual) {
      return { aplicar: false, motivo: "status_retrocede" };
    }
  }

  const datasMudaram = atual.chegada !== nova.chegada || atual.saida !== nova.saida;
  const eventos: TipoDeEvento[] = [];
  const evento = statusMudou ? EVENTO_DO_STATUS[nova.status] : null;
  if (evento) eventos.push(evento);
  if (datasMudaram) eventos.push("hotelaria.datas_alteradas");
  return { aplicar: true, eventos, statusMudou, datasMudaram };
}

function ordenado(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(ordenado);
  if (valor === null || typeof valor !== "object") return valor;
  const saida: Record<string, unknown> = {};
  for (const chave of Object.keys(valor as Record<string, unknown>).sort()) {
    const v = (valor as Record<string, unknown>)[chave];
    if (v !== undefined) saida[chave] = ordenado(v);
  }
  return saida;
}

/** A impressão digital da reserva traduzida: sha256 hex do JSON com chaves ordenadas. */
export function chaveDaEntrega(reserva: ReservaCanonica): string {
  return createHash("sha256").update(JSON.stringify(ordenado(reserva))).digest("hex");
}
