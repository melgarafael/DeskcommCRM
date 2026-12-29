/**
 * O aviso que ABRE na tela no fim do teste grátis. O que estes casos
 * seguram: ele leva a pagar, fecha com um toque sem voltar a cada tela, volta
 * quando muda o dia, e nunca tapa a própria tela do plano.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ caminho: "/app/inbox" }));
vi.mock("next/navigation", () => ({ usePathname: () => h.caminho }));

import { AvisoDoFimDoTeste } from "@/components/cobranca/AvisoDoFimDoTeste";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const abrir = (aviso: Parameters<typeof AvisoDoFimDoTeste>[0]["aviso"]) =>
  render(
    <IdiomaProvider locale="es">
      <AvisoDoFimDoTeste aviso={aviso} />
    </IdiomaProvider>,
  );

beforeEach(() => {
  h.caminho = "/app/inbox";
  window.sessionStorage.clear();
});
afterEach(cleanup);

describe("AvisoDoFimDoTeste", () => {
  it("⭐ abre com os dias que faltam e leva à tela do plano", () => {
    abrir({ tipo: "acabando", dias: 3 });
    expect(screen.getByRole("dialog").textContent).toContain("3 días");
    expect(screen.getByRole("link", { name: "Activar mi plan" }).getAttribute("href")).toBe("/app/settings/billing");
  });

  it("⭐ «Más tarde» fecha, e o mesmo aviso não reabre na próxima tela; no dia seguinte, volta", () => {
    abrir({ tipo: "acabando", dias: 3 });
    fireEvent.click(screen.getByRole("button", { name: "Más tarde" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    abrir({ tipo: "acabando", dias: 3 });
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    abrir({ tipo: "acabando", dias: 2 });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("teste acabado: diz que o acesso vai ser bloqueado e que os dados ficam", () => {
    abrir({ tipo: "acabou" });
    const texto = screen.getByRole("dialog").textContent ?? "";
    expect(texto).toContain("Tu prueba gratis terminó");
    expect(texto).toContain("Tus datos quedan guardados");
  });

  it("⭐ não abre na tela do plano: taparia o botão de assinar", () => {
    h.caminho = "/app/settings/billing";
    abrir({ tipo: "acabou" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
