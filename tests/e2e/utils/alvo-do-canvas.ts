import { expect, type Locator } from "@playwright/test";

/** Mede antes do clique: o scroll automático do Playwright esconderia a regressão do PR #5424. */
export async function conferirAlvoDoCanvas(alvo: Locator) {
  await expect(alvo).toBeInViewport({ ratio: 1 });
  await expect.poll(
    () => alvo.evaluate((el) => {
      const caixa = el.getBoundingClientRect();
      const centro = document.elementFromPoint(caixa.x + caixa.width / 2, caixa.y + caixa.height / 2);
      return el.contains(centro);
    }),
    { message: `O centro de ${alvo} precisa receber o clique` },
  ).toBe(true);
}
