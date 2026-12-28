import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  disposicaoDaTela,
  ehLayoutDeExtensao,
  esquemaDaContribuicaoDeLayout,
  LAYOUTS_DE_EXTENSAO,
  layoutAplicavel,
  linhaBrutaDeLayout,
  TELA_DO_LAYOUT,
  type LayoutDeExtensao,
} from "@/lib/extensions/layout";

/**
 * LAYOUT DE EXTENSÃO (issue #5977) — a condição do DONO no gancho puro:
 *
 *   1. o host declara uma lista FECHADA de disposições e o manifesto só pode
 *      nomear uma delas (`esquemaDaContribuicaoDeLayout`);
 *   2. a escolha da ORGANIZAÇÃO só aplica quando é igual à disposição que a
 *      extensão oferece (`layoutAplicavel`) e incide na tela mapeada;
 *   3. REMOVER a escolha (ou desativar a extensão) volta ao padrão do produto —
 *      `layoutAplicavel` devolve `null` e `disposicaoDaTela` também;
 *   4. o mecanismo NÃO muda cores: a saída é só o id da disposição, sem token,
 *      valor de cor ou folha de estilo.
 *
 * A outra ponta (manifesto, permissão `layout.apply`, gravação em
 * `configuration` e a Inbox aplicando na grade) mora em
 * `tests/unit/layout-de-extensao-gancho.test.ts` e
 * `tests/unit/inbox-layout-de-extensao.test.tsx`, porque dependem de módulos
 * que cruzam com o JSX/DOM (e este arquivo fica no projeto `cercas`).
 *
 * SABOTAGEM medida (escrita antes da execução, log em /tmp/5977-sabot.log):
 *  - S1: fazer `layoutAplicavel` aceitar qualquer `configuracao.layout` sem
 *    conferir a contribuição do manifesto ⇒ o caso "escolha que a extensão não
 *    oferece não aplica" deve REPROVAR.
 *  - S2: remover o retorno `null` quando `layout === null` em `disposicaoDaTela`
 *    ⇒ o caso "remover a escolha volta ao padrão" deve REPROVAR.
 */

const contribuicaoDeLayout = { layout: { id: "inbox-em-trilho" } } as const;

const linha = (
  configuracao: Readonly<Record<string, unknown>>,
  contribuicao: unknown = contribuicaoDeLayout,
) => ({ configuracao, contribuicao });

describe("layout de extensão — a lista fechada do host", () => {
  it("o exemplo Inbox em trilho está na lista e mapeado para a tela inbox", () => {
    expect(LAYOUTS_DE_EXTENSAO).toContain("inbox-em-trilho");
    expect(TELA_DO_LAYOUT["inbox-em-trilho"]).toBe("inbox");
    expect(ehLayoutDeExtensao("inbox-em-trilho")).toBe(true);
    expect(ehLayoutDeExtensao("inbox-livre")).toBe(false);
  });

  it("a contribuição aceita só um id da lista, sem chaves extras", () => {
    expect(esquemaDaContribuicaoDeLayout.safeParse({ id: "inbox-em-trilho" }).success).toBe(true);
    expect(esquemaDaContribuicaoDeLayout.safeParse({ id: "inbox-livre" }).success).toBe(false);
    expect(
      esquemaDaContribuicaoDeLayout.safeParse({ id: "inbox-em-trilho", css: "body{}" }).success,
    ).toBe(false);
  });
});

describe("layout de extensão — aplicar e remover volta ao padrão", () => {
  it("escolha igual à disposição do manifesto aplica a Inbox em trilho", () => {
    const escolhido = layoutAplicavel([linha({ layout: "inbox-em-trilho" })]);
    expect(escolhido).toBe("inbox-em-trilho");
    expect(disposicaoDaTela(escolhido, "inbox")).toBe("inbox-em-trilho");
  });

  it("sem escolha gravada, ou escolha removida, nada é aplicado — padrão do produto", () => {
    expect(layoutAplicavel([linha({})])).toBeNull();
    expect(layoutAplicavel([linha({ layout: undefined })])).toBeNull();
    // Removida = chave ausente do configuration (é o que a tela grava ao
    // escolher "Nenhuma" / padrão do produto).
    expect(layoutAplicavel([linha({ density: "comfortable", show_description: true })])).toBeNull();
    expect(disposicaoDaTela(null, "inbox")).toBeNull();
  });

  it("escolha que a extensão não oferece não aplica", () => {
    expect(
      layoutAplicavel([linha({ layout: "inbox-em-trilho" }, { layout: { id: "outro" } })]),
    ).toBeNull();
    expect(layoutAplicavel([linha({ layout: "inbox-em-trilho" }, {})])).toBeNull();
    expect(layoutAplicavel([linha({ layout: "outro" })])).toBeNull();
  });

  it("duas extensões disputando a mesma disposição é empate — não aplica", () => {
    expect(
      layoutAplicavel([
        linha({ layout: "inbox-em-trilho" }),
        linha({ layout: "inbox-em-trilho" }),
      ]),
    ).toBeNull();
  });

  it("linhaBrutaDeLayout lê a forma aninhada do banco e ignora quem não escolheu", () => {
    const crua = {
      configuration: { density: "comfortable", show_description: true, layout: "inbox-em-trilho" },
      extension_installations: {
        extension_artifacts: { manifest: { contributions: contribuicaoDeLayout } },
      },
    };
    expect(layoutAplicavel([linhaBrutaDeLayout(crua)!])).toBe("inbox-em-trilho");
    expect(
      linhaBrutaDeLayout({
        configuration: { density: "comfortable", show_description: true },
        extension_installations: {
          extension_artifacts: { manifest: { contributions: contribuicaoDeLayout } },
        },
      }),
    ).toBeNull();
    expect(linhaBrutaDeLayout({ configuration: { layout: "inbox-em-trilho" } })).toBeNull();
  });
});

describe("layout de extensão — o mecanismo não muda cores", () => {
  it("a saída do gancho é só o id da disposição, sem token nem valor de cor", () => {
    const escolhido: LayoutDeExtensao | null = layoutAplicavel([
      { configuracao: { layout: "inbox-em-trilho" }, contribuicao: contribuicaoDeLayout },
    ]);
    const serializado = JSON.stringify(escolhido);
    expect(serializado).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(serializado).not.toContain("--color-");
    expect(serializado).not.toMatch(/rgba?\(/i);
    expect(serializado).not.toContain("style");
  });

  it("o módulo do gancho não emite token de cor nem declaração de estilo", () => {
    const fonte = readFileSync(join(process.cwd(), "lib/extensions/layout.ts"), "utf8");
    expect(fonte).not.toContain("--color-");
    expect(fonte).not.toMatch(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/);
    expect(fonte).not.toMatch(/rgba?\(/);
    expect(fonte).not.toMatch(/\bbackgroundColor\b|\bstyle=/);
  });
});
