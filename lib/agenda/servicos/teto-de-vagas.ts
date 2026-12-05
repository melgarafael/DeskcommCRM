import { diaLocalISO } from "../fuso";

/** O motivo com que a prévia devolve a vaga barrada — o mesmo texto de `MOTIVOS_DO_SERVICO`. */
export const MOTIVO_DO_TETO = "teto_de_vagas_por_dia";

export interface VagaDaPrevia {
  starts_at: string;
  available: boolean;
  occupied?: number;
  reason?: string | null;
  remaining_capacity?: number | null;
}

/**
 * O TETO DE VAGAS POR DIA — a cota do convênio (issue #5369).
 *
 * ═══ O que estava faltando ══════════════════════════════════════════════════
 *
 * A capacidade da agenda é por HORÁRIO: 1 no individual, o limite da turma ou do
 * horário no coletivo (`capacidadeEfetiva`, em `regras.ts`). Clínica que atende
 * convênio tem uma cota DIÁRIA menor do que a capacidade do profissional — 20
 * atendimentos no dia, no máximo 8 de convênio — e nada no sistema dizia isso.
 * O contorno era abrir dois serviços e publicar poucos horários no de convênio:
 * o teto virava a quantidade de horários publicados, e o agente de IA oferecia
 * exatamente esses, mesmo com a cota do dia já gasta.
 *
 * ═══ Por que a conta é aqui, e não no banco ═════════════════════════════════
 *
 * Porque a prévia já devolve, por horário, quantas vagas foram tomadas
 * (`occupied`); o que falta é a régua do DIA. Uma regra só, pura, com o fuso e o
 * teto como parâmetros: a borda que quebra — um horário das 02h UTC que em São
 * Paulo ainda é o dia anterior — é um caso de teste de três linhas, e não uma
 * janela que só aparece em produção.
 *
 * O teto é do SERVIÇO, e o dia é o dia LOCAL dele. Particular em outro serviço
 * não entra na conta por construção: são outras linhas, de outro serviço.
 *
 * `teto` nulo (ou não positivo) devolve a prévia intacta — é o padrão da coluna
 * nova, e é o que garante que quem não usa cota não muda de comportamento.
 */
export function aplicarTetoDeVagas<T extends VagaDaPrevia>(
  linhas: readonly T[],
  fuso: string,
  teto: number | null | undefined,
): T[] {
  if (teto == null || !(teto > 0)) return [...linhas];

  const diaDe = (linha: VagaDaPrevia) => diaLocalISO(new Date(linha.starts_at), fuso);

  // O que o dia já gastou: toda vaga tomada, em qualquer horário dele, inclusive
  // as que o agente não vai oferecer de novo.
  const gastas = new Map<string, number>();
  for (const linha of linhas) {
    const dia = diaDe(linha);
    gastas.set(dia, (gastas.get(dia) ?? 0) + (linha.occupied ?? 0));
  }

  const restante = new Map<string, number>();
  for (const [dia, ocupadas] of gastas) restante.set(dia, Math.max(0, teto - ocupadas));

  return linhas.map((linha) => {
    if (!linha.available) return linha;
    const dia = diaDe(linha);
    const livres = restante.get(dia) ?? 0;
    // Uma vaga por horário oferecido: é a unidade da agenda individual, que é
    // onde a cota do convênio existe.
    if (livres <= 0) {
      return { ...linha, available: false, remaining_capacity: 0, reason: MOTIVO_DO_TETO } as T;
    }
    restante.set(dia, livres - 1);
    return linha;
  });
}
