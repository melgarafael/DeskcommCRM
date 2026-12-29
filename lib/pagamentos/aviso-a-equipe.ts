/** As frases dos avisos à equipe sobre uma cobrança. O botão do aviso leva a ela. */
import { formatCents } from "@/lib/money";

import type { Aviso } from "./avisos";
import type { Cobranca } from "./cobranca";
import type { AvisoSemMudanca } from "./desfecho";

type Frase = Pick<Aviso, "titulo" | "corpo" | "severity">;

const PAGO: Frase = {
  titulo: "Pagamento recebido: {pago}",
  corpo: "Um cliente pagou uma cobrança enviada pela conversa. O valor confere.",
  severity: "info",
};
const POR_MOTIVO: Record<NonNullable<Cobranca["conferir_motivo"]>, Frase> = {
  a_maior: { titulo: "Recebido a mais: {pago} de {valor}", corpo: "A cobrança foi marcada como paga. Combine com o cliente o que fazer com a diferença." },
  a_menor: { titulo: "Recebido a menos: {pago} de {valor}", corpo: "O dinheiro chegou, mas não cobre a cobrança. Ela não foi dada como paga: confira e combine com o cliente." },
  fora_do_prazo: { titulo: "Pago depois de cancelada: {pago}", corpo: "O cliente pagou com o código que já tinha recebido. O dinheiro está na conta da empresa: decida se vale a venda ou se devolve." },
  em_dobro: { titulo: "Pagamento em dobro: {pago} de {valor}", corpo: "A mesma cobrança recebeu mais de um pagamento. Confira na conta e devolva o que sobrou." },
};
const CANCELADA: Frase = {
  titulo: "Cobrança de {valor} cancelada fora do CRM",
  corpo: "Ela foi apagada no painel do meio de pagamento. O link e o código que o cliente recebeu não valem mais.",
};
const DEVOLVIDA: Frase = { titulo: "Dinheiro devolvido: cobrança de {valor}", corpo: "O pagamento voltou para o cliente. O negócio não foi mexido: se a venda acabou, mude-o você." };
const DEVOLVIDA_EM_PARTE: Frase = { titulo: "Devolvido em parte: {devolvido} de {pago}", corpo: "O meio de pagamento informou a devolução de uma parte. A cobrança continua paga." };
const VENCEU: Frase = { titulo: "Cobrança de {valor} venceu sem pagamento", corpo: "Ela foi encerrada no meio de pagamento no prazo combinado. Se o cliente ainda quiser pagar, crie outra.", severity: "info" };
const SEM_MUDANCA: Record<AvisoSemMudanca, Frase> = {
  devolvendo: { titulo: "Devolução em andamento: cobrança de {valor}", corpo: "O meio de pagamento informou que o dinheiro está sendo devolvido ao cliente. A cobrança muda quando a devolução terminar." },
  contestada: { titulo: "Pagamento contestado: cobrança de {valor}", corpo: "O cliente contestou o pagamento. Responda pelo painel do meio de pagamento, dentro do prazo dele." },
  situacao_desconhecida: { titulo: "Confira a cobrança de {valor} no meio de pagamento", corpo: "O meio de pagamento informou uma situação que o CRM não conhece. Nada foi mudado aqui." },
};

const comValores = (frase: Frase, c: Cobranca): Aviso => ({
  ...frase,
  valores: { valor: formatCents(c.valor_cents, c.moeda), pago: formatCents(c.valor_pago_cents ?? c.valor_cents, c.moeda), devolvido: formatCents(c.valor_devolvido_cents ?? 0, c.moeda) },
  teste: c.conta?.mode === "teste",
});

export function avisoDoEvento(tipo: "pagamento.pago" | "pagamento.a_conferir" | "pagamento.cancelado", c: Cobranca): Aviso {
  if (tipo === "pagamento.cancelado") return comValores(CANCELADA, c);
  return comValores(c.conferir_motivo ? POR_MOTIVO[c.conferir_motivo] : PAGO, c);
}
export const avisoSemMudanca = (aviso: AvisoSemMudanca, c: Cobranca): Aviso => comValores(SEM_MUDANCA[aviso], c);
/** O que só avisa: nenhum outro consumidor precisa do evento ainda. */
export const avisoDeDevolucao = (c: Cobranca): Aviso => comValores(c.status === "estornada" ? DEVOLVIDA : DEVOLVIDA_EM_PARTE, c);
export const avisoDeVencimento = (c: Cobranca): Aviso => comValores(VENCEU, c);
/** Todas as frases, para a cerca do dicionário. */
export const FRASES_DOS_AVISOS: readonly Frase[] = [PAGO, CANCELADA, DEVOLVIDA, DEVOLVIDA_EM_PARTE, VENCEU, ...Object.values(POR_MOTIVO), ...Object.values(SEM_MUDANCA)];
