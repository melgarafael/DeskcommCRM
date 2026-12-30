import { fireEvent, screen } from "@testing-library/react";

/**
 * Abre o painel de filtros do Inbox no computador, se estiver fechado.
 *
 * Desde que a fila única que rolava escondida virou o painel «Filtros · N»,
 * os seletores de número, etiqueta, atendente e fila ficam `hidden` até o
 * clique — e `getByRole` (com razão) não acha o que está escondido. Abrir
 * só quando fechado: com filtro do painel ligado ele já nasce aberto, e um
 * clique a mais o FECHARIA.
 */
export function abrirPainelDeFiltros(): void {
  const botao = screen.queryByTestId("abrir-painel-de-filtros");
  if (botao && botao.getAttribute("aria-expanded") !== "true") fireEvent.click(botao);
}
