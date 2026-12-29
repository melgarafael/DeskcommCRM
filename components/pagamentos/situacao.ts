/** Como a tela escreve a situação de uma cobrança. O cartão e a lista usam a mesma régua. */
import type { CobrancaNaTela } from "@/lib/pagamentos/cobranca";
import type { MotivoDeBaixa, MotivoDeConferencia, SituacaoDoRecebimento } from "@/lib/pagamentos/vocabulario";

export type CobrancaDaTela = CobrancaNaTela & { contato?: string | null };

export const ROTULO_DA_SITUACAO: Record<SituacaoDoRecebimento, string> = {
  criando: "Criando",
  pendente: "Aguardando o pagamento",
  paga: "Paga",
  a_conferir: "A conferir",
  expirada: "Vencida",
  cancelada: "Cancelada",
  estornada: "Devolvida",
  sugerida: "Sugerida pela IA",
};

export const COR_DA_SITUACAO: Record<SituacaoDoRecebimento, "neutral" | "info" | "success" | "warning"> = {
  criando: "neutral",
  pendente: "info",
  paga: "success",
  a_conferir: "warning",
  expirada: "neutral",
  cancelada: "neutral",
  estornada: "warning",
  sugerida: "info",
};

export const FRASE_DO_MOTIVO: Record<MotivoDeConferencia, string> = {
  a_menor: "O cliente pagou menos que o cobrado.",
  a_maior: "O cliente pagou mais que o cobrado.",
  fora_do_prazo: "O pagamento chegou depois de a cobrança ter sido encerrada.",
  em_dobro: "O cliente pagou mais de uma vez.",
};

export const ROTULO_DA_BAIXA: Record<MotivoDeBaixa, string> = {
  recebido_por_fora: "O cliente pagou por outro meio",
  conferido_na_conta: "Conferi o dinheiro na conta",
  combinado_com_cliente: "Combinei a diferença com o cliente",
};

/** `2026-12-30` → `30/12/2026`, sem passar por fuso: é um dia, não um instante. */
export const diaCivil = (dia: string) => dia.split("-").reverse().join("/");
