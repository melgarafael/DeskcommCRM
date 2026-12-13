import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

import { NewProposalClient } from "./_client";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }));
const push = vi.hoisted(() => vi.fn());
const showApiError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError }));

const negocio = (id: string, title: string) => ({
  id,
  title,
  contact_id: `c-${id}`,
  contact: { id: `c-${id}`, name: "Maria", display_name: null, phone_number: null },
});

function montar(props: Partial<React.ComponentProps<typeof NewProposalClient>> = {}) {
  render(
    <NewProposalClient
      initialLeads={[negocio("novo", "Negócio novo")]}
      preselectedLead={negocio("antigo", "Negócio antigo")}
      validadePadrao="2026-12-20"
      podeDescartar
      {...props}
    />,
  );
}

async function enviar() {
  fireEvent.change(screen.getByLabelText(/Título da proposta/), { target: { value: "Proposta X" } });
  fireEvent.click(screen.getByRole("button", { name: "Criar e abrir editor" }));
  await waitFor(() => expect(api.post).toHaveBeenCalled());
}

const conflito = () => new ApiError(409, "validation_failed", { rascunho_aberto_id: "r1" }, "req");

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockResolvedValue({ data: { situacao: "ok" } });
});

describe("Nova proposta", () => {
  it("avisa que o responsável não tem telefone e mostra a configuração para administradores", async () => {
    api.get.mockResolvedValue({ data: { situacao: "sem_telefone" } });
    montar({ podeConfigurarTelefones: true });
    expect(await screen.findByText(/O responsável pelo negócio está sem WhatsApp cadastrado/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Cadastrar telefone da equipe" })).toHaveAttribute("href", "/app/ai/cases/avisos");
  });

  it("orienta quem não administra a pedir o cadastro", async () => {
    api.get.mockResolvedValue({ data: { situacao: "sem_telefone" } });
    montar();
    expect(await screen.findByText(/Peça a uma pessoa administradora/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Cadastrar telefone da equipe" })).not.toBeInTheDocument();
  });
  it("negócio da ficha, fora da lista inicial, já vem selecionado e é o enviado", async () => {
    montar();
    expect(screen.getByRole("combobox")).toHaveTextContent("Negócio antigo");
    api.post.mockResolvedValue({ data: { id: "p1" } });
    await enviar();
    expect(api.post).toHaveBeenCalledWith("/api/v1/proposals", expect.objectContaining({ lead_id: "antigo" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/app/proposals/p1"));
  });

  it("a validade é a que a organização configurou", () => {
    montar();
    expect(screen.getByLabelText("Validade da proposta")).toHaveValue("2026-12-20");
  });

  it("a busca vai ao servidor e o escolhido não se perde", async () => {
    montar();
    api.get.mockResolvedValue({ data: [negocio("outro", "Outro")] });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "joão & cia" } });
    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith(
        `/api/v1/proposals/negocios?q=${encodeURIComponent("joão & cia")}`,
        expect.anything(),
      ),
    );
    expect(await screen.findByText("Negócios encontrados: 1.")).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveTextContent("Negócio antigo");
  });

  it("busca sem resultado diz isso", async () => {
    montar();
    api.get.mockResolvedValue({ data: [] });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } });
    expect(await screen.findByText("Nenhum negócio encontrado com este filtro.")).toBeInTheDocument();
  });

  it("rascunho já aberto: abre o existente", async () => {
    montar();
    api.post.mockRejectedValue(conflito());
    await enviar();
    fireEvent.click(await screen.findByRole("button", { name: "Abrir rascunho existente" }));
    expect(push).toHaveBeenCalledWith("/app/proposals/r1");
    expect(showApiError).not.toHaveBeenCalled();
  });

  it("rascunho já aberto: descarta e cria outro", async () => {
    montar();
    api.post.mockRejectedValueOnce(conflito()).mockResolvedValueOnce({ data: { id: "p2" } });
    api.delete.mockResolvedValue({});
    await enviar();
    fireEvent.click(await screen.findByRole("button", { name: "Descartar e criar novo" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/app/proposals/p2"));
    expect(api.delete).toHaveBeenCalledWith("/api/v1/proposals/r1");
  });

  it("descarte que falha não cria outra proposta", async () => {
    montar();
    api.post.mockRejectedValueOnce(conflito());
    api.delete.mockRejectedValue(new Error("falhou"));
    await enviar();
    fireEvent.click(await screen.findByRole("button", { name: "Descartar e criar novo" }));
    await waitFor(() => expect(showApiError).toHaveBeenCalled());
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("quem não é gestor não vê o descarte", async () => {
    montar({ podeDescartar: false });
    api.post.mockRejectedValue(conflito());
    await enviar();
    expect(await screen.findByRole("button", { name: "Abrir rascunho existente" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Descartar e criar novo" })).not.toBeInTheDocument();
  });
});
