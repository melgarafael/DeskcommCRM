/**
 * O VOCABULÁRIO DO RECEBIMENTO DO CLIENTE FINAL (issue #3509).
 *
 * ─── O eixo, para não confundir com o outro ─────────────────────────────────
 *
 * `lib/cobranca` é o DONO da instalação cobrando as empresas dele (assinatura do
 * CRM). Isto aqui é o contrário: a empresa cobrando o CLIENTE dela. São dois
 * eixos, dois vocabulários e duas tabelas — e o dia em que alguém achar que dá
 * para reaproveitar `cobranca_assinaturas` para isso é o dia em que o extrato do
 * dono passa a ter pagamento de terceiro dentro.
 *
 * ─── Por que `provavel` não existe ──────────────────────────────────────────
 *
 * O estado de um recebimento é o que o BANCO diz (`pagamento_recebimentos.
 * status`). `criando` é a reserva feita antes de chamar o gateway; `a_conferir`
 * é dinheiro que chegou e não bate com a cobrança (`conferir_motivo` diz por
 * quê); `sugerida` é a proposta da IA, que nunca tocou o gateway. Nenhum deles é "provavelmente pago": quem marca pago é a leitura no
 * gateway ou, no modo manual, o aviso com o segredo do recebimento.
 */

/** Os provedores que este degrau conhece. Um nome novo entra aqui + no adaptador de aviso. */
export const PROVEDORES_DE_RECEBIMENTO = ["infinitepay"] as const;
export type ProvedorDeRecebimento = (typeof PROVEDORES_DE_RECEBIMENTO)[number];

/** O nome do provedor como a pessoa o conhece — o que a timeline escreve. */
export const NOME_DO_PROVEDOR: Record<ProvedorDeRecebimento, string> = { infinitepay: "InfinitePay" };

export function ehProvedorDeRecebimento(bruto: string): bruto is ProvedorDeRecebimento {
  return (PROVEDORES_DE_RECEBIMENTO as readonly string[]).includes(bruto);
}

/**
 * O estado do recebimento — o MESMO vocabulário do CHECK da tabela (migration
 * 9312). Duas listas existem porque o banco precisa recusar sozinho (um `psql`
 * na mão não passa por este arquivo); o par é medido em
 * `tests/invariants/vocabulario-banco-x-typescript.test.ts`.
 */
export const SITUACOES_DO_RECEBIMENTO = [
  "pendente",
  "paga",
  "expirada",
  "cancelada",
  "estornada",
  "criando",
  "a_conferir",
  "sugerida",
] as const;
export type SituacaoDoRecebimento = (typeof SITUACOES_DO_RECEBIMENTO)[number];

/** De quem partiu a cobrança. A sugestão da IA que uma pessoa aprovou continua `ia`. */
export const ORIGENS_DO_RECEBIMENTO = ["pessoa", "ia"] as const;
export type OrigemDoRecebimento = (typeof ORIGENS_DO_RECEBIMENTO)[number];

/** O que acontece com o negócio quando a cobrança é paga. */
export const AO_PAGAR = ["ganhar_negocio", "so_registrar"] as const;
export type AoPagar = (typeof AO_PAGAR)[number];

/** Como se soube que pagou. */
export const PROVAS_DO_RECEBIMENTO = ["conferido_no_gateway", "aviso_sem_conferencia", "baixa_manual"] as const;
export type ProvaDoRecebimento = (typeof PROVAS_DO_RECEBIMENTO)[number];

/** Por que alguém da equipe precisa olhar o dinheiro que chegou. */
export const MOTIVOS_DE_CONFERENCIA = ["a_menor", "a_maior", "fora_do_prazo", "em_dobro"] as const;
export type MotivoDeConferencia = (typeof MOTIVOS_DE_CONFERENCIA)[number];

/** Por que uma pessoa deu a cobrança como paga à mão. Código fechado: texto livre guardaria dado do cliente. */
export const MOTIVOS_DE_BAIXA = ["recebido_por_fora", "conferido_na_conta", "combinado_com_cliente"] as const;
export type MotivoDeBaixa = (typeof MOTIVOS_DE_BAIXA)[number];

/**
 * Os nomes de evento que CONFIRMAM pagamento.
 *
 * ⚠️ Esta lista é a nossa leitura do contrato público, não uma tradução
 * verificada: a InfinitePay não documenta assinatura nem publica um enum estável
 * de eventos (ver a pergunta 3 da issue #3509). Por isso ela é TOLERANTE para
 * nomes conhecidos e FECHADA para o resto: evento fora daqui não muda nada e
 * devolve `ignorado`. O que NÃO se faz é tratar "não sei o que é" como pago.
 */
export const EVENTOS_QUE_PAGAM = ["paid", "settled", "payment.paid", "pago", "aprovado"] as const;

/** Evento de pagamento já não vale mais (estorno/cancelamento): não vira `paga`. */
export const EVENTOS_QUE_ENCERRAM = ["refunded", "canceled", "cancelled", "expired", "estornado"] as const;

/** O corpo de um aviso de pagamento é pequeno: id do evento e alguns campos. */
export const LIMITE_DO_CORPO = 1_048_576;

/**
 * Teto do valor. Não é regra de negócio: é o limite em que um `valor` absurdo
 * (dígito a mais, centavos em unidade errada) para de ser possível sem alguém
 * perceber. R$ 1.000.000,00.
 */
export const VALOR_MAXIMO_CENTS = 100_000_000;

/** O id do pagamento no provedor cabe em 128 caracteres em qualquer formato que já vimos. */
export const TAMANHO_MAXIMO_DO_ID_EXTERNO = 128;

/** O evento de cada situação que encerra a cobrança. Fora daqui, ela segue em aberto. */
export const EVENTO_DA_SITUACAO: Partial<Record<SituacaoDoRecebimento, "pagamento.pago" | "pagamento.a_conferir" | "pagamento.cancelado" | "pagamento.expirado" | "pagamento.estornado">> = {
  paga: "pagamento.pago",
  a_conferir: "pagamento.a_conferir",
  cancelada: "pagamento.cancelado",
  expirada: "pagamento.expirado",
  estornada: "pagamento.estornado",
};
