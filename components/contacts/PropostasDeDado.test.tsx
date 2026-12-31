import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PropostasDeDado } from "./PropostasDeDado";

const PROPOSTA = {
  id: "p1",
  campo: "name",
  valor_proposto: "Alex",
  valor_anterior: "Customer",
  trecho: "Call me Alex",
  expires_at: "2099-01-01T00:00:00.000Z",
};
const OUTRA = { ...PROPOSTA, id: "p2", campo: "email", valor_proposto: "alex@example.test" };

function resposta(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

afterEach(() => vi.unstubAllGlobals());

describe("contact data proposal decisions", () => {
  it.each([
    ["Esta sugestão já foi decidida.", []],
    ["Esta sugestão venceu pelo prazo.", [OUTRA]],
  ] as const)("keeps the rejection visible after reloading the queue: %s", async (message, remaining) => {
    const confirmar = vi.fn();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(resposta({ data: { items: [PROPOSTA] } }))
      .mockResolvedValueOnce(resposta({ error: { code: "proposal_not_pending", message } }, 409))
      .mockResolvedValueOnce(resposta({ data: { items: remaining } }));
    vi.stubGlobal("fetch", fetchMock);

    render(<PropostasDeDado contactId="contact-1" podeDecidir aoDecidir={confirmar} />);
    await userEvent.click(await screen.findByRole("button", { name: "Está certo, salvar" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(screen.getByText(message)).toBeVisible();
    expect(screen.queryByText(PROPOSTA.trecho)).not.toBeInTheDocument();
    if (remaining.length) expect(screen.getByText(OUTRA.valor_proposto)).toBeVisible();
    else expect(screen.queryByRole("button", { name: "Está certo, salvar" })).not.toBeInTheDocument();
    expect(confirmar).not.toHaveBeenCalled();
  });

  it("removes the last proposal and refreshes the contact after a successful confirmation", async () => {
    const confirmar = vi.fn();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(resposta({ data: { items: [PROPOSTA] } }))
      .mockResolvedValueOnce(resposta({ data: { decision: "accepted" } }))
      .mockResolvedValueOnce(resposta({ data: { items: [] } }));
    vi.stubGlobal("fetch", fetchMock);

    render(<PropostasDeDado contactId="contact-1" podeDecidir aoDecidir={confirmar} />);
    await userEvent.click(await screen.findByRole("button", { name: "Está certo, salvar" }));
    await waitFor(() => expect(confirmar).toHaveBeenCalledOnce());
    expect(screen.queryByText("O assistente ouviu isto na conversa")).not.toBeInTheDocument();
  });
});
