/**
 * O PAINEL DE FILTROS DO INBOX (#7373) — abrir antes de usar um filtro dele.
 *
 * No computador, número, etiqueta, atendente e fila moram num painel aberto
 * pelo botão «Filtros». Fechado, eles continuam no DOM (`hidden`), mas fora da
 * vista: um spec que clica num deles sem abrir o painel reprova com
 * `received: hidden`. É o sintoma certo — o controle existe, quem mudou foi o
 * lugar — e o conserto é o spec fazer o gesto que a pessoa faz.
 *
 * Abre só se estiver FECHADO, lendo `aria-expanded`: com um filtro do painel
 * ligado ele já nasce aberto, e um clique a mais o fecharia. O botão é
 * procurado sempre — se ele sumir da tela, o clique reprova, em vez de o
 * ajudante se desligar sozinho e passar no defeito.
 *
 * Tenta de novo porque, logo depois de uma recarga, o botão já está na tela
 * antes de o React o ligar, e o clique dado nessa fresta se perde.
 */
import { expect, type Page } from "@playwright/test";

export async function abrirPainelDeFiltros(page: Page): Promise<void> {
  const botao = page.getByTestId("abrir-painel-de-filtros");
  await expect(botao).toBeVisible();
  await expect(async () => {
    if ((await botao.getAttribute("aria-expanded")) !== "true") await botao.click({ timeout: 2_000 });
    await expect(botao).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}
