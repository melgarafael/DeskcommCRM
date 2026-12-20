/**
 * O campo de data e hora do agendamento: converte entre o que o
 * `<input type="datetime-local">` entende e o instante que a rota exige.
 *
 * Módulo PURO (sem React, sem servidor), de propósito: a conversão é o ponto frágil
 * da tela (fuso, horário de verão) e precisa de teste que force o fuso do processo.
 * Todas as leituras são no fuso do navegador de quem olha.
 */

const dois = (n: number) => String(n).padStart(2, "0");

/** O valor que o `<input type="datetime-local">` entende (`2026-12-20T15:30`), no fuso de quem olha. */
export function paraCampoLocal(d: Date): string {
  return `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}T${dois(d.getHours())}:${dois(d.getMinutes())}`;
}

/**
 * O instante do campo como ISO COM o deslocamento do fuso de quem escolheu
 * (`2026-12-20T15:30:00-03:00`), que é o que a rota exige. `null` quando o campo
 * está vazio ou não é uma data.
 */
export function isoComOffset(valorDoCampo: string): string | null {
  const d = new Date(valorDoCampo);
  if (!valorDoCampo || Number.isNaN(d.getTime())) return null;
  const deslocamento = -d.getTimezoneOffset();
  const sinal = deslocamento >= 0 ? "+" : "-";
  const abs = Math.abs(deslocamento);
  return `${paraCampoLocal(d)}:00${sinal}${dois(Math.floor(abs / 60))}:${dois(abs % 60)}`;
}
