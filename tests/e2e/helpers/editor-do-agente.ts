import { expect, type Page } from "@playwright/test";

/**
 * Abre o modo avançado do editor do agente, como a pessoa faria.
 *
 * Agente NOVO abre no modo simples, e agente com ajuste avançado já abre no
 * avançado (doc 434, opção C). O teste que mede um campo do avançado chama
 * isto antes; num agente que já abriu no avançado, não faz nada.
 *
 * 90 s: a primeira renderização desta rota em `next start` passa de 30 s.
 *
 * `.first()`: com um campo escondido em erro, o aviso traz um segundo botão
 * com o mesmo nome, e o do topo vem antes.
 */
export async function abrirConfiguracoesAvancadas(page: Page): Promise<void> {
  const avancado = page.getByRole("button", { name: "Usar modo simples" });
  const abrir = page.getByRole("button", { name: "Abrir configurações avançadas" }).first();
  await expect(avancado.or(abrir).first()).toBeVisible({ timeout: 90_000 });
  if (await avancado.isVisible()) return;
  await abrir.click();
  await expect(avancado).toBeVisible();
}
