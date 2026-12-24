import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
const copiar = vi.hoisted(() => vi.fn());
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: copiar }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { DialogoLinkDaMono } from "./LinkDaMono";

const montar = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DialogoLinkDaMono conversationId="conv-1" aberto onAbertoChange={() => {}} />
    </QueryClientProvider>,
  );
const gerar = async (valor: string) => {
  await userEvent.type(await screen.findByLabelText("Valor em hryvnias"), valor);
  await userEvent.click(screen.getByRole("button", { name: "Gerar link" }));
};

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ data: { disponivel: true } });
  api.post.mockResolvedValue({ data: { link_de_pagamento: "https://pay.mbnk.biz/abc" } });
});

describe("link de pagamento do monobank na conversa", () => {
  it("manda o valor em copiykas e mostra o link", async () => {
    montar();
    await gerar("1250,50");

    expect(api.post).toHaveBeenCalledWith("/api/v1/conversations/conv-1/pagamentos", { valor_cents: 125050 });
    expect(await screen.findByDisplayValue("https://pay.mbnk.biz/abc")).toBeTruthy();
  });

  it("copia o link e confirma", async () => {
    copiar.mockResolvedValue(true);
    montar();
    await gerar("10");
    await userEvent.click(await screen.findByRole("button", { name: "Copiar link" }));

    expect(copiar).toHaveBeenCalledWith("https://pay.mbnk.biz/abc");
    expect(await screen.findByRole("button", { name: "Link copiado" })).toBeTruthy();
  });

  it("quando a cópia falha, avisa em vez de fingir que copiou", async () => {
    copiar.mockResolvedValue(false);
    montar();
    await gerar("10");
    await userEvent.click(await screen.findByRole("button", { name: "Copiar link" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Não consegui copiar");
    expect(screen.queryByRole("button", { name: "Link copiado" })).toBeNull();
  });

  it("valor ilegível não chama o servidor", async () => {
    montar();
    await gerar("abc");

    expect(api.post).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Informe um valor maior que zero.");
  });

  it("sem conta conectada avisa e não oferece o formulário", async () => {
    api.get.mockResolvedValue({ data: { disponivel: false } });
    montar();

    expect(await screen.findByText(/Conecte o monobank em Integrações/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Gerar link" })).toBeNull();
  });
});
