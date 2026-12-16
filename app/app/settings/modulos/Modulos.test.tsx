/**
 * A mesa "Módulos desta empresa" (#5178) com a hotelaria instalada (veredito da
 * T8 do plano da hotelaria): a hotelaria aparece com o estado e o caminho para a
 * tela dela — sem um segundo interruptor na mesma chave. Sem ela, a mesa fica
 * exatamente como era.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/app/actions/settings/definir-modulo-da-empresa", () => ({ definirModuloDaEmpresa: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { Modulos } from "./Modulos";

afterEach(cleanup);

describe("Módulos desta empresa — hotelaria", () => {
  it("sem a hotelaria instalada: nenhuma linha dela, e a mesa vazia diz que não há módulo", () => {
    render(<Modulos instalados={[]} />);
    expect(screen.queryByTestId("modulo-com-tela-propria-hotelaria")).toBeNull();
    expect(screen.getByText("Nenhum módulo desta lista está instalado nesta instalação.")).toBeTruthy();
  });

  it("instalada e desligada na empresa: aparece com o estado e o link, sem switch", () => {
    render(<Modulos instalados={[]} comTelaPropria={[{ modulo: "hotelaria", ativa: false }]} />);
    const linha = screen.getByTestId("modulo-com-tela-propria-hotelaria");
    expect(linha.textContent).toContain("Hotelaria");
    expect(linha.textContent).toContain("Desligada nesta empresa.");
    expect(screen.getByRole("link", { name: "Abrir a configuração da hotelaria" }).getAttribute("href")).toBe(
      "/app/settings/hotelaria",
    );
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("Nenhum módulo desta lista está instalado nesta instalação.")).toBeNull();
  });

  it("ligada, ao lado dos interruptores de Honorários: cada um no seu lugar", () => {
    render(
      <Modulos
        instalados={[{ capacidade: "honorarios", ativa: true }]}
        comTelaPropria={[{ modulo: "hotelaria", ativa: true }]}
      />,
    );
    expect(screen.getByTestId("modulo-com-tela-propria-hotelaria").textContent).toContain("Ligada nesta empresa.");
    expect(screen.getAllByRole("switch")).toHaveLength(1);
  });
});
