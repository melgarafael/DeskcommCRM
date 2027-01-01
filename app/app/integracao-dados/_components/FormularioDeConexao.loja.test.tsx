import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConexaoExternaRow } from "@/hooks/external-db/useConexoesExternas";

const deps = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), push: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: deps }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: deps.push }) }));
// O Select do Radix não abre no jsdom: aqui só interessa a opção escolhida.
vi.mock("@/components/ui/select", () => ({
  Select: (p: { value: string; onValueChange: (v: string) => void; disabled?: boolean; children: React.ReactNode }) => (
    <select value={p.value} disabled={p.disabled} onChange={(e) => p.onValueChange(e.target.value)}>
      {p.children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: (p: { children: React.ReactNode }) => <>{p.children}</>,
  SelectItem: (p: { value: string; children: React.ReactNode }) => <option value={p.value}>{p.children}</option>,
}));

import { FormularioDeConexao } from "./FormularioDeConexao";

const abrir = (conexao?: ConexaoExternaRow) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FormularioDeConexao open onOpenChange={vi.fn()} conexao={conexao} />
    </QueryClientProvider>,
  );
const escolherLoja = () =>
  fireEvent.change(screen.getAllByRole("combobox")[0]!, { target: { value: "loja-woocommerce" } });
const escrever = (rotulo: string, valor: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
const salvar = () => fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

beforeEach(() => {
  vi.clearAllMocks();
  deps.post.mockResolvedValue({ data: { id: "c-1", ok: true } });
  deps.patch.mockResolvedValue({ data: { id: "c-1" } });
});

describe("ligar a loja WooCommerce", () => {
  it("a loja oferece os dois caminhos, e o do banco usa o formulário do MySQL", () => {
    abrir();
    expect(screen.queryByText("Como ligar a loja")).toBeNull();
    escolherLoja();
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.getByLabelText("Chave do consumidor")).toBeInTheDocument();
    expect(screen.queryByLabelText("Host")).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /Acesso direto ao banco do site/ }));
    expect(screen.getByLabelText("Host")).toBeInTheDocument();
    expect(screen.getByLabelText("Porta")).toHaveValue("3306");
    expect(screen.queryByLabelText("Chave do consumidor")).toBeNull();
  });

  it("pela chave: grava, testa na hora e abre a conexão", async () => {
    abrir();
    escolherLoja();
    escrever("Nome da conexão", "Loja");
    escrever("Endereço da loja", "https://loja.exemplo/shop/");
    escrever("Chave do consumidor", "ck_0123456789");
    escrever("Segredo do consumidor", "cs_0123456789");
    salvar();
    await waitFor(() => expect(deps.push).toHaveBeenCalledWith("/app/integracao-dados/c-1"));
    expect(deps.post.mock.calls[0]![1]).toMatchObject({
      db_type: "woocommerce_api",
      host: "loja.exemplo",
      port: 443,
      database_name: "/shop",
      username: "ck_0123456789",
      password: "cs_0123456789",
    });
    expect(deps.post.mock.calls[1]![0]).toBe("/api/v1/external-db/connections/c-1/test");
  });

  it("endereço sem https e chave trocada são recusados antes de sair da tela", () => {
    abrir();
    escolherLoja();
    escrever("Nome da conexão", "Loja");
    escrever("Endereço da loja", "http://loja.exemplo");
    escrever("Chave do consumidor", "cs_0123456789");
    salvar();
    expect(screen.getByText(/precisa começar com https/)).toBeInTheDocument();
    expect(screen.getByText(/A chave começa com ck_/)).toBeInTheDocument();
    expect(deps.post).not.toHaveBeenCalled();
  });

  it("editar sem digitar a chave mantém a guardada", async () => {
    abrir({
      id: "c-1",
      db_type: "woocommerce_api",
      label: "Loja",
      host: "loja.exemplo",
      port: 443,
      database_name: "/",
      username: "…3456789",
      enabled: true,
    } as ConexaoExternaRow);
    escrever("Nome da conexão", "Loja nova");
    salvar();
    await waitFor(() => expect(deps.patch).toHaveBeenCalled());
    expect(deps.patch.mock.calls[0]![1]).toEqual({
      label: "Loja nova",
      host: "loja.exemplo",
      port: 443,
      database_name: "/",
      enabled: true,
    });
  });
});
