import { expect, type Page } from "./test";

/**
 * Abre todos os grupos da Central de avisos (#5351).
 *
 * Avisos e tarefas do mesmo negócio — inclusive os que apontam para a conversa
 * ou o contato — viram UM grupo, que nasce FECHADO a cada carga da lista. A
 * linha de cada aviso só existe no DOM com o grupo aberto, então a spec abre
 * todos antes de procurar uma linha.
 *
 * Termina conferindo que nenhum grupo ficou fechado: sem isso, um
 * `toHaveCount(0)` posterior passaria porque a linha está escondida, e não
 * porque saiu da lista.
 */
export async function abrirGruposDaCentral(page: Page): Promise<void> {
  // A lista carregou: existe ao menos um aviso solto ou um grupo.
  await expect(
    page.getByTestId("inbox-item").or(page.getByTestId("inbox-grupo")).first(),
  ).toBeVisible({ timeout: 30_000 });
  const fechados = page
    .getByTestId("inbox-grupo")
    .getByRole("button", { name: /^(Ver os itens|Ver los elementos)$/ });
  // Cada clique troca o rótulo para "Ocultar", então o primeiro da lista avança.
  for (let restantes = await fechados.count(); restantes > 0; restantes--) {
    await fechados.first().click();
  }
  await expect(fechados).toHaveCount(0);
}
