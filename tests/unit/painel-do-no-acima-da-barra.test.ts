import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * O PAINEL DO PASSO NÃO PODE NASCER ATRÁS DA BARRA DE ABAS DO CELULAR.
 *
 * Abaixo de `lg`, os painéis do nó e da aresta do construtor de follow-up viram
 * folha de baixo (`fixed`). Ancorados em `bottom-0`, o rodapé deles (o botão de
 * excluir, o fim do formulário) ficava por baixo da barra inferior, que também é
 * `fixed`. A casca publica quanto as peças de baixo ocupam em `--rodape-ocupado`
 * (`lib/ui/rodape-ocupado.tsx`); o painel sobe essa altura. Em `lg` é `static`,
 * e o `bottom` não vale nada. A prova medida é `tests/e2e/ia-no-celular.spec.ts`.
 */
const FONTE = readFileSync("app/app/ai/followups/[id]/_components/FlowCanvas.tsx", "utf8");
const POSICIONAMENTO = readFileSync("lib/visual/painel-canvas.ts", "utf8");
const PAINEL = readFileSync("components/visual/PainelDoCanvas.tsx", "utf8");

describe("painéis do construtor acima da barra inferior", () => {
  it("as duas folhas sobem a altura que o rodapé ocupa", () => {
    expect(POSICIONAMENTO).toContain("fixed inset-x-0 bottom-[var(--rodape-ocupado,0px)]");
    expect(POSICIONAMENTO).not.toMatch(/fixed inset-x-0 bottom-0\b/);
    for (const testid of ["node-config-sheet", "edge-config-sheet"]) {
      expect(FONTE).toMatch(new RegExp(`<PainelDoCanvas\\s+data-testid="${testid}"`));
    }
    expect(PAINEL).toMatch(/<aside\s[^>]*painelCanvasFlutuante/);
  });
});
