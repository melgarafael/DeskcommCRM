/**
 * O PERÍODO QUE UM PAGAMENTO MANUAL COMPRA (issue #5430).
 *
 * Sem provedor conectado — país sem Stripe/Asaas/Efi, transferência ou Pix
 * direto — quem confirma o pagamento é o dono da instalação, à mão. Este
 * arquivo é a conta PURA que a rota usa: dado o dia em que o dinheiro entrou e
 * o vencimento que a linha já tinha, devolve o período pago (início e fim).
 *
 * Duas regras, e cada uma tem caso em `pagamento-manual.test.ts`:
 *   - renovação com antecedência não perde dia: o período novo começa no
 *     vencimento atual quando ele ainda está no futuro (o teto de 60 dias do
 *     "Dar prazo" não existe aqui — o plano anual cabe);
 *   - mês e ano andam no calendário, não em 30/365 dias: 31/01 + 1 mês é
 *     28/02 (ou 29/02 em ano bissexto), nunca 03/03.
 *
 * Sem banco e sem relógio: quem lê e grava é a rota
 * `app/api/v1/admin/tenants/[id]/assinatura/pagamento/route.ts`.
 */

/** Dias que cada intervalo do plano compra. Fora dos dois → `null` (a rota recusa). */
export function mesesDoIntervalo(intervalo: string): number | null {
  if (intervalo === "mes") return 1;
  if (intervalo === "ano") return 12;
  return null;
}

/** `inicio` + N meses no calendário UTC, com o dia preso ao último do mês de destino. */
export function somarMeses(inicio: Date, meses: number): Date {
  const destino = new Date(Date.UTC(inicio.getUTCFullYear(), inicio.getUTCMonth() + meses, 1));
  const ano = destino.getUTCFullYear();
  const mes = destino.getUTCMonth();
  const ultimoDiaDoDestino = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      ano,
      mes,
      Math.min(inicio.getUTCDate(), ultimoDiaDoDestino),
      inicio.getUTCHours(),
      inicio.getUTCMinutes(),
      inicio.getUTCSeconds(),
      inicio.getUTCMilliseconds(),
    ),
  );
}

export interface PeriodoPago {
  readonly inicio: Date;
  readonly fim: Date;
}

/**
 * O período pago por um pagamento confirmado em `pagoEm`, para um plano de
 * `intervalo` (`mes` | `ano`). `vencimentoAtual` só entra quando está no
 * futuro: renovar antes não pode encurtar o que a empresa já pagou.
 */
export function periodoDoPagamento(pagoEm: Date, vencimentoAtual: Date | null, intervalo: string): PeriodoPago | null {
  const meses = mesesDoIntervalo(intervalo);
  if (meses === null) return null;
  const inicio = vencimentoAtual !== null && vencimentoAtual.getTime() > pagoEm.getTime() ? vencimentoAtual : pagoEm;
  return { inicio, fim: somarMeses(inicio, meses) };
}

/** `YYYY-MM-DD` (o dia do pagamento, sem hora) → meia-noite UTC daquele dia. */
export function diaDoPagamento(texto: string): Date | null {
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(texto);
  if (!partes) return null;
  const ano = Number(partes[1]);
  const mes = Number(partes[2]);
  const dia = Number(partes[3]);
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  // 2026-02-31 vira 03/03 no Date: o dia tem de voltar igual.
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia ? d : null;
}
