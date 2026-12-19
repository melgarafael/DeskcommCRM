export type SituacaoFeegow = { id: number; status: string };

/** Nome da situação do agendamento; sem correspondência, devolve null. */
export function nomeDaSituacao(
  statusId: number,
  situacoes: readonly SituacaoFeegow[] | undefined,
): string | null {
  const nome = situacoes?.find((situacao) => situacao.id === statusId)?.status.trim();
  return nome ? nome : null;
}
