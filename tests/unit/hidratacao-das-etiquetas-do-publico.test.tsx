/**
 * AS ETIQUETAS DO PÚBLICO DA CAMPANHA NÃO DIVERGEM NA HIDRATAÇÃO (#6555).
 *
 * Medido na prova pela tela do lote AE: com o seletor de chips do #6404,
 * `/app/campaigns/new` deu `Minified React error #418` em 5 de 28 cargas (0 de
 * 28 na main). O campo desenha as sugestões a partir do vocabulário de
 * etiquetas (`useContactTagVocabulary`, react-query): no SSR não há vocabulário
 * e o HTML sai sem o grupo "Sugestões de etiquetas"; quando a resposta chegava
 * antes da hidratação, o primeiro render do cliente já trazia o grupo. É o
 * #3736 (badge das abas) e o #6697 (seletor de número) por outra consulta.
 *
 * Componente de produção, consultas dublês, `renderToString` e `hydrateRoot` de
 * verdade — o molde de `hidratacao-do-seletor-de-numero.test.tsx`.
 */
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** O vocabulário que "chega" do servidor de dados. `undefined` = ainda não chegou. */
let vocabulario: string[] | undefined;

vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: vocabulario, isError: false }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useOrgIdDaOrgAtiva: () => "org-1" }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

import { EtiquetasDoPublico } from "@/app/app/campaigns/_components/EtiquetasDoPublico";

const campo = () => (
  <EtiquetasDoPublico
    id="com-alguma"
    value=""
    onChange={() => {}}
    rotulo="Com alguma destas etiquetas"
  />
);
const GRUPO = '[aria-label="Sugestões de etiquetas"]';

beforeEach(() => {
  vocabulario = undefined;
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("Campanhas › as etiquetas do público hidratam sem divergir do vocabulário", () => {
  it("controle: o HTML do servidor sai SEM sugestões (não há vocabulário no servidor)", () => {
    vocabulario = ["vip", "cliente"];
    const html = renderToString(campo());
    expect(html).toContain("Nenhuma etiqueta escolhida.");
    expect(html, "o servidor passou a imprimir as sugestões: a divergência volta").not.toContain(
      "Sugestões de etiquetas",
    );
  });

  it("o vocabulário chega ANTES da hidratação: nenhum erro recuperável, e as sugestões aparecem depois", async () => {
    const html = renderToString(campo());
    // A consulta resolve entre o HTML e a hidratação — a janela do #418.
    vocabulario = ["vip", "cliente"];

    const erros: unknown[] = [];
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);

    await act(async () => {
      hydrateRoot(container, campo(), { onRecoverableError: (erro) => erros.push(erro) });
    });

    expect(erros, "o React teve de recuperar a árvore: as sugestões divergiram do HTML").toEqual(
      [],
    );
    expect(consoleError.mock.calls.filter((c) => /hydrat/i.test(String(c[0])))).toEqual([]);

    // E as sugestões NÃO sumiram para sempre: depois de montar, elas estão lá.
    expect(container.querySelectorAll(GRUPO).length).toBe(1);
    expect(container.querySelector('[data-testid="sugestao-vip"]')).not.toBeNull();
  });
});
