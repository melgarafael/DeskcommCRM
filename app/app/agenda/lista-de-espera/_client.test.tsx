/**
 * A rota de tipos devolve também os DESATIVADOS, porque a tela de cadastro precisa deles
 * para reativar. A inscrição na lista de espera os recusa com 404: o campo só pode
 * oferecer os ativos, sem filtrar o cache que outras telas compartilham.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getMock = vi.hoisted(() => vi.fn());
const postMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: getMock, post: postMock, patch: vi.fn() },
}));

import { ListaDeEspera } from "./_client";

const ATIVO = { id: "11111111-1111-4111-8111-111111111111", name: "Avaliação", is_active: true };
const DESATIVADO = { id: "22222222-2222-4222-8222-222222222222", name: "Clareamento antigo", is_active: false };

const ANA = { id: "33333333-3333-4333-8333-333333333333", name: "Ana Silva" };
const BIA = { id: "44444444-4444-4444-8444-444444444444", name: "Bia Silva" };

function montar(tipos: unknown[]) {
  getMock.mockImplementation(async (url: string) => {
    if (url === "/api/v1/agenda/tipos") return { data: tipos };
    if (url.startsWith("/api/v1/contacts?")) {
      const search = new URLSearchParams(url.split("?")[1]).get("search") ?? "";
      return { data: [ANA, BIA].filter((contact) => contact.name.includes(search)) };
    }
    return {
      data: {
        config: { ativa: true, prazo_maximo_minutos: 60, margem_antes_minutos: 30, prazo_minimo_minutos: 10 },
        fila: [],
      },
    };
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ListaDeEspera podeConfigurar={false} podeOperar />
    </QueryClientProvider>,
  );
  return qc;
}

beforeEach(() => vi.clearAllMocks());

describe("Waitlist enrollment", () => {
  async function selectAna() {
    const qc = montar([ATIVO]);
    const search = await screen.findByRole("textbox", { name: "Contato" });
    fireEvent.change(search, { target: { value: "Silva" } });
    const contacts = await screen.findByRole("combobox", { name: "Contato" });
    fireEvent.change(contacts, { target: { value: ANA.id } });
    fireEvent.change(screen.getByLabelText("Atendimento"), { target: { value: ATIVO.id } });
    const consent = screen.getByRole("checkbox");
    fireEvent.click(consent);
    const enroll = screen.getByRole("button", { name: "Inscrever" });
    expect(enroll).toBeEnabled();
    return { search, contacts, consent, enroll, qc };
  }

  it("clears the previous selection and consent when a new search replaces the results", async () => {
    const { search, consent, enroll } = await selectAna();
    fireEvent.change(search, { target: { value: "Bia" } });
    await screen.findByRole("option", { name: BIA.name });
    expect(enroll).toBeDisabled();
    expect(consent).not.toBeChecked();
    expect(screen.getByRole("combobox", { name: "Contato" })).toHaveValue("");
  });

  it("requires fresh consent when selecting a different person from the same results", async () => {
    const { contacts, consent, enroll } = await selectAna();
    fireEvent.change(contacts, { target: { value: BIA.id } });
    expect(consent).not.toBeChecked();
    expect(enroll).toBeDisabled();
    fireEvent.click(consent);
    fireEvent.click(enroll);
    await waitFor(() =>
      expect(postMock).toHaveBeenCalledWith("/api/v1/agenda/lista-de-espera", {
        contact_id: BIA.id,
        event_type_id: ATIVO.id,
        consentimento: true,
      }),
    );
  });

  it("prevents submitting a selection removed by a contact list refresh", async () => {
    const { qc, consent, enroll } = await selectAna();
    qc.setQueryData(["contatos", "lista-de-espera", "Silva"], [BIA]);
    await waitFor(() => expect(screen.queryByRole("option", { name: ANA.name })).toBeNull());
    expect(enroll).toBeDisabled();
    expect(consent).not.toBeChecked();
  });
});

describe("lista de espera · o campo Atendimento", () => {
  it("oferece só os tipos ativos, e o cache compartilhado guarda todos", async () => {
    const qc = montar([ATIVO, DESATIVADO]);
    const campo = await screen.findByLabelText("Atendimento");
    await within(campo).findByRole("option", { name: "Avaliação" });

    expect(within(campo).queryByRole("option", { name: "Clareamento antigo" })).toBeNull();
    expect(qc.getQueryData(["agenda", "tipos"])).toEqual([ATIVO, DESATIVADO]);
  });

  it("sem nenhum tipo ativo, avisa onde resolver em vez de mostrar um campo vazio", async () => {
    montar([DESATIVADO]);
    await waitFor(() => expect(screen.getByText(/Nenhum atendimento ativo/)).toBeInTheDocument());
    expect(screen.queryByRole("option", { name: "Escolha o atendimento" })).toBeNull();
    expect(screen.getByRole("button", { name: "Inscrever" })).toBeDisabled();
  });
});
