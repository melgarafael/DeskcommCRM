/**
 * #5995 — A 375 px, EXCLUIR UMA CAIXA DE AUTOMAÇÃO PELO TOQUE.
 *
 * O defeito medido na prova do #5424: com uma caixa selecionada, o painel vira
 * folha de baixo de `75vh` e cobre a barra de ações; o «Excluir caixa» só
 * existia na barra (dentro de «Mais ações»), e fechar o painel desfaz a
 * seleção. Não sobrava caminho por toque.
 *
 * O conserto põe o excluir no RODAPÉ do painel — fora da área rolável, então
 * sempre na vista — e a régua de quem pode sair passa a ser uma função do
 * domínio (`caixaPodeSairDoDesenho`), usada pelo botão da barra e pelo do
 * painel. Os casos abaixo trancam as três metades:
 *
 *   1. a régua: gatilho nunca sai, caixa de grupo preservado nunca sai;
 *   2. o botão do painel existe, é tocável e chama a confirmação;
 *   3. o rodapé fica FORA do bloco rolável do painel — é isso que o mantém
 *      alcançável com a folha aberta no celular.
 *
 * A prova de tela a 375 px (toque de verdade, `toBeInViewport` + centro do alvo)
 * é `tests/e2e/designer-de-automacoes.spec.ts`, em «barra da automação no
 * celular».
 */
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { caixaPodeSairDoDesenho } from "@/lib/automation/desenho-da-regra";
import { PainelDoCanvas } from "@/components/visual/PainelDoCanvas";

import { ExcluirDaCaixa } from "@/app/app/webhooks/automacoes/[id]/_components/PainelDaCaixa";

const FONTE_DO_CANVAS = readFileSync(
  "app/app/webhooks/automacoes/[id]/_components/CanvasDaAutomacao.tsx",
  "utf8",
);

function comIdioma(no: ReactNode) {
  return render(<IdiomaProvider locale="pt-BR">{no}</IdiomaProvider>);
}

/** Abre o painel da forma que o editor abre: com um conteúdo e um rodapé. */
function painel(rodape: ReactNode, aberto = true) {
  return comIdioma(
    <PainelDoCanvas
      data-testid="designer-painel"
      lado="direita"
      aberto={aberto}
      rodape={rodape}
      aoFechar={() => {}}
    >
      <p>formulário da caixa</p>
    </PainelDoCanvas>,
  );
}

describe("quem pode sair do desenho", () => {
  it("o gatilho é o começo da automação e nunca sai", () => {
    expect(
      caixaPodeSairDoDesenho({ kind: "gatilho", evento: "lead.created", tela: {} as never }),
    ).toBe(false);
  });

  it("a caixa de condições comum sai", () => {
    expect(caixaPodeSairDoDesenho({ kind: "condicoes", linhas: [] })).toBe(true);
  });

  it("a caixa que guarda um grupo preservado não sai (#2727)", () => {
    // Sem ela o salvar mandaria `[]`, que vale "todas", e a regra dispararia
    // para todo mundo.
    expect(
      caixaPodeSairDoDesenho({
        kind: "condicoes",
        linhas: [],
        grupoPreservado: { any: [{ field: "lead.title", op: "eq", value: "x" }] } as never,
      }),
    ).toBe(false);
  });

  it("a caixa de ação sai", () => {
    expect(
      caixaPodeSairDoDesenho({
        kind: "acao",
        acao: { type: "add_tag", config: { tags: ["x"] } } as never,
      }),
    ).toBe(true);
  });
});

describe("o excluir da caixa no painel", () => {
  it("é um botão com o rótulo da ação e chama a confirmação", () => {
    const aoExcluir = vi.fn();
    comIdioma(<ExcluirDaCaixa onExcluir={aoExcluir} />);

    const botao = screen.getByTestId("designer-painel-excluir");
    expect(botao.textContent).toContain("Excluir caixa");
    // `size` default do Button = 44 px abaixo de `lg` (o alvo de toque da casca).
    expect(botao.className).toContain("w-full");
    fireEvent.click(botao);
    expect(aoExcluir).toHaveBeenCalledTimes(1);
  });

  it("mora no rodapé do painel, FORA da área rolável", () => {
    const { container } = painel(<ExcluirDaCaixa onExcluir={() => {}} />);

    const caixa = screen.getByTestId("designer-painel");
    const excluir = within(caixa).getByTestId("designer-painel-excluir");
    // Dentro do painel…
    expect(caixa.contains(excluir)).toBe(true);
    // …e fora do bloco que rola: o que rola sai da vista, e a 375 px a folha é
    // o ÚNICO lugar alcançável.
    expect(excluir.closest(".overflow-y-auto")).toBeNull();
    expect(
      container.querySelector('[data-testid="designer-painel-rodape"]')?.contains(excluir),
    ).toBe(true);
  });

  it("painel fechado não desenha rodapé", () => {
    painel(<ExcluirDaCaixa onExcluir={() => {}} />, false);
    expect(screen.queryByTestId("designer-painel-excluir")).toBeNull();
  });
});

describe("o designer liga o rodapé à seleção", () => {
  it("passa o excluir da caixa para o painel e ele abre a confirmação", () => {
    // Leitura da fonte: o rodapé só existe se o designer o passar. É o mesmo
    // padrão de `tests/unit/painel-do-no-acima-da-barra.test.ts`.
    expect(FONTE_DO_CANVAS).toContain("rodape={rodapeDoPainel}");
    expect(FONTE_DO_CANVAS).toMatch(
      /const rodapeDoPainel =\s*selecionado && caixaPodeSairDoDesenho\(selecionado\.data\) \? \(\s*<ExcluirDaCaixa onExcluir=\{\(\) => setConfirmarExclusao\(true\)\} \/>/,
    );
    // A mesma régua governa o botão da barra: um só critério, dois lugares.
    expect(FONTE_DO_CANVAS).toContain(
      "const podeExcluir = Boolean((selecionado && caixaPodeSairDoDesenho(selecionado.data)) || ligacao);",
    );
  });
});
