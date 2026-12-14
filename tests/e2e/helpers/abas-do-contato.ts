/**
 * AS ABAS DO PAINEL DO CONTATO (#5472) — trocar de aba antes de ler o bloco.
 *
 * O painel deixou de ser uma coluna única. No computador ele abre na aba
 * **Resumo** e as outras três ficam com `lg:hidden` — estão no DOM, mas fora da
 * vista. Um spec que lê "demandas", "memória", "anúncio", "Negócios recentes",
 * o acervo ou a linha do tempo sem trocar de aba passa a medir um bloco
 * escondido e reprova com `received: hidden`. É o sintoma certo: o bloco existe,
 * quem mudou foi o lugar.
 *
 * O conserto é o spec aprender o gesto que a pessoa faz — clicar na aba — e
 * NUNCA afrouxar a asserção (nada de `isVisible()` condicional, nada de `skip`).
 * Por isso a decisão de clicar é tomada pela LARGURA da viewport, não por
 * `isVisible()` do botão: um ajudante que se auto-desliga quando o gatilho some
 * passaria justamente no defeito que ele existe para pegar (barra de abas
 * desaparecida no desktop).
 *
 * ─── Um ajudante, uma verdade ──────────────────────────────────────────────
 *
 * O clique é por `data-aba-botao`, o atributo que a casca publica em
 * `components/inbox/painel-do-contato-abas.tsx`, e não pelo rótulo: o rótulo é
 * traduzido (`Resumo`/`Resumen`) e o atributo não. A que aba cada bloco pertence
 * também não é redigitada aqui: vem de `lib/inbox/abas-do-contato.ts`, o mesmo
 * mapa que a casca lê. Se um bloco mudar de aba, a spec acompanha sozinha em vez
 * de guardar uma segunda verdade que envelhece calada.
 *
 * ─── Abaixo de `lg` não há barra para clicar ───────────────────────────────
 *
 * A casca não esconde aba nenhuma no celular (a regra é que nada que já está na
 * vista suma): os quatro painéis ficam empilhados e a barra de abas só aparece
 * no computador. Então, abaixo do corte do `lg`, o bloco já está na tela e o
 * ajudante só confirma que o painel da aba existe.
 */
import { expect, type Page, type Locator } from "@playwright/test";
import { LUGAR_DO_BLOCO, type AbaDoContato } from "@/lib/inbox/abas-do-contato";
import type { IdModuloDaLateral } from "@/lib/inbox/modulos-da-lateral";

/** O corte do `lg` do Tailwind — onde `TabsList` deixa de ser `hidden`. */
const LARGURA_COM_BARRA_DE_ABAS = 1024;

/**
 * O painel de uma aba. `data-aba` é o contrato da casca e `role="tabpanel"` é o
 * do Radix; os dois juntos não dependem do idioma nem da posição na tela.
 */
export function painelDaAba(page: Page, aba: AbaDoContato): Locator {
  return page.locator(`[role="tabpanel"][data-aba="${aba}"]`);
}

/** O painel onde o bloco mora — resolvido pelo mapa do produto, não à mão. */
export function painelDoBloco(page: Page, bloco: IdModuloDaLateral): Locator {
  return painelDaAba(page, LUGAR_DO_BLOCO[bloco].aba);
}

/**
 * Abre a aba e só devolve depois que ela está marcada como ativa.
 *
 * A espera final é o que impede a spec de ler o bloco antes do React trocar os
 * painéis: `data-estado="ativa"` é escrito pela própria casca no render que
 * segue o clique.
 */
export async function abrirAbaDoContato(page: Page, aba: AbaDoContato): Promise<void> {
  const largura = page.viewportSize()?.width ?? LARGURA_COM_BARRA_DE_ABAS;

  if (largura < LARGURA_COM_BARRA_DE_ABAS) {
    // Sem barra de abas: os quatro painéis estão empilhados e na vista. Exigir
    // UM painel visível mantém a prova de que a aba existe, sem inventar um
    // clique que a tela não oferece.
    await expect(page.locator(`[role="tabpanel"][data-aba="${aba}"]:visible`)).toHaveCount(1);
    return;
  }

  const gatilho = page.locator(`[data-aba-botao="${aba}"]:visible`);
  await expect(gatilho, `a aba "${aba}" precisa de um gatilho na vista`).toHaveCount(1);
  if ((await gatilho.getAttribute("aria-selected")) !== "true") {
    await gatilho.click();
  }
  await expect(painelDaAba(page, aba)).toHaveAttribute("data-estado", "ativa");
}

/** Abre a aba que hospeda o bloco — o gesto que o atendente faz para lê-lo. */
export async function abrirAbaDoBloco(page: Page, bloco: IdModuloDaLateral): Promise<void> {
  await abrirAbaDoContato(page, LUGAR_DO_BLOCO[bloco].aba);
}
