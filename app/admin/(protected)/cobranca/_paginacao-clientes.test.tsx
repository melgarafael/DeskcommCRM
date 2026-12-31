import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/admin/cobranca",
  useSearchParams: () => new URLSearchParams("aba=clientes&pagina=1"),
}));

import { PaginacaoDosClientes } from "./_paginacao-clientes";

afterEach(() => {
  cleanup();
  push.mockReset();
});

it("navega trocando a página na URL, sem sair da aba Clientes", () => {
  render(<PaginacaoDosClientes pagina={1} total={1234} tamanho={20} />);
  expect(screen.getByTestId("paginacao-resumo")).toHaveTextContent("Mostrando 1–20 de 1234");

  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(push).toHaveBeenCalledWith("/admin/cobranca?aba=clientes&pagina=2&tamanho=20");

  fireEvent.click(screen.getByRole("button", { name: "Última página" }));
  expect(push).toHaveBeenLastCalledWith("/admin/cobranca?aba=clientes&pagina=62&tamanho=20");
});
