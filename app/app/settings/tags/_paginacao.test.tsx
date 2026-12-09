import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PaginacaoDeTags } from "./_paginacao";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

describe("paginação de etiquetas", () => {
  it("navega preservando busca, tamanho e ordem e reinicia ao mudar direção", async () => {
    const user = userEvent.setup();
    render(<PaginacaoDeTags pagina={2} tamanho={20} total={47} busca="vip" ordem="asc" />);
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(push).toHaveBeenCalledWith("/app/settings/tags?page=3&tamanho=20&busca=vip&ordem=asc");
    await user.selectOptions(screen.getByRole("combobox", { name: "Ordenar por" }), "desc");
    expect(push).toHaveBeenLastCalledWith("/app/settings/tags?page=1&tamanho=20&busca=vip&ordem=desc");
  });
});
