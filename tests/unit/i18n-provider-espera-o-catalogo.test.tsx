import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * O `IdiomaProvider` como o navegador o monta: sem catálogo embutido.
 */
async function montar(locale: string) {
  vi.resetModules();
  vi.doMock("#catalogos-embutidos", () => ({ CATALOGOS_EMBUTIDOS: {} }));
  const { IdiomaProvider, useAplicarIdioma, useT } = await import("@/lib/i18n/IdiomaProvider");
  const { carregarCatalogo } = await import("@/lib/i18n/catalogos");
  const vistos: string[] = [];
  function Tela() {
    const t = useT();
    const aplicar = useAplicarIdioma();
    vistos.push(t("Roteiro principal"));
    return (
      <>
        <p>{t("Roteiro principal")}</p>
        <button onClick={() => aplicar("en")}>en</button>
        <button onClick={() => aplicar("pt-BR")}>pt</button>
      </>
    );
  }
  await act(async () => {
    render(
      <IdiomaProvider locale={locale}>
        <Tela />
      </IdiomaProvider>,
    );
    await carregarCatalogo("en");
  });
  return { vistos, carregarCatalogo };
}

afterEach(() => {
  cleanup();
  vi.doUnmock("#catalogos-embutidos");
  vi.resetModules();
});

describe("a tela espera o catálogo do idioma", () => {
  it("nunca mostra português a quem usa inglês", async () => {
    const { vistos } = await montar("en");
    expect(await screen.findByText("Main script")).toBeTruthy();
    expect(new Set(vistos)).toEqual(new Set(["Main script"]));
  });

  it("chama use() sem condição", () => {
    // Pela FONTE, porque o jsdom não reproduz: num Chrome de verdade, com o
    // `use()` dentro de um `if`, a tela saía certa e o React acusava erro no
    // console a cada abertura em inglês.
    const fonte = readFileSync(join(process.cwd(), "lib/i18n/IdiomaProvider.tsx"), "utf8");
    expect(fonte).toMatch(/^ {2}use\(carregarCatalogo\(idioma\)\);$/m);
    // E só no componente que espera: no provider, ele rodaria em todo render e o
    // `act()` largaria as atualizações de toda tela testada dentro dele.
    expect(fonte.match(/\buse\(carregarCatalogo/g)).toHaveLength(1);
    expect(fonte.indexOf("use(carregarCatalogo")).toBeGreaterThan(
      fonte.indexOf("function EsperarCatalogo"),
    );
  });

  it("a última escolha vence o catálogo que demorou", async () => {
    const { carregarCatalogo } = await montar("pt-BR");
    await act(async () => {
      screen.getByText("en").click();
      screen.getByText("pt").click();
      await carregarCatalogo("en");
    });
    expect(screen.getByText("Roteiro principal")).toBeTruthy();
  });
});
