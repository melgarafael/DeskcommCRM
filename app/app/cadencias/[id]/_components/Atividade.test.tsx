import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Atividade } from "./Atividade";
const t = (s: string) => s;
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => t }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
const linha = (id: string, incerta = false) => ({
  id,
  status: incerta ? "parada" : "ativa",
  motivo_parada: incerta ? "falha" : null,
  ultimo_erro: incerta ? "cadencia_delivery_unconfirmed" : null,
  emails_enviados: 0,
  aberturas: 0,
  rastreio_consentido: false,
  created_at: "2026-10-26T12:00:00Z",
  proximo_em: "2026-10-27T12:00:00Z",
  crm_leads: { title: `Negócio ${id}` },
});
function pagina(data: unknown[], cursor: string | null) {
  return new Response(JSON.stringify({ data, meta: { cursor } }));
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("alcança inscrições e eventos antigos e explica envio incerto", async () => {
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(pagina([linha("incerta", true)], "inscricoes-2"))
    .mockResolvedValueOnce(pagina([linha("antiga")], null))
    .mockResolvedValueOnce(
      pagina(
        [
          {
            id: "evt-1",
            enrollment_id: "incerta",
            tipo: "email_falhou",
            passo_id: "email-1",
            created_at: "2026-10-26T12:00:00Z",
          },
        ],
        "eventos-2",
      ),
    )
    .mockResolvedValueOnce(
      pagina(
        [
          {
            id: "evt-0",
            enrollment_id: "incerta",
            tipo: "inscrito",
            passo_id: null,
            created_at: "2026-10-25T12:00:00Z",
          },
        ],
        null,
      ),
    );
  vi.stubGlobal("fetch", http);
  render(<Atividade id="cad-1" ativa />);
  expect(await screen.findByText(/O provedor pode ter aceitado/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(await screen.findByText("Negócio antiga")).toBeInTheDocument();
  expect(screen.queryByText("Negócio incerta")).not.toBeInTheDocument();
  expect(http.mock.calls[1]![0]).toContain("cursor=inscricoes-2");
  expect(screen.getByRole("button", { name: "Próxima página" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Página anterior" }));
  expect(screen.getByText("Negócio incerta")).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("button", { name: "Ver histórico" })[0]!);
  const painel = await screen.findByLabelText("Histórico da inscrição");
  expect(await within(painel).findByText("Falha no passo")).toBeInTheDocument();
  fireEvent.click(within(painel).getByRole("button", { name: "Carregar mais eventos" }));
  expect(await within(painel).findByText("Inscrição criada.")).toBeInTheDocument();
  expect(within(painel).getByText("Falha no passo")).toBeInTheDocument();
  expect(http.mock.calls[3]![0]).toContain("enrollment_id=incerta&cursor=eventos-2");
  expect(within(painel).queryByRole("button", { name: "Carregar mais eventos" })).toBeNull();
});
it("falha da página seguinte preserva linhas e cursor para tentar de novo", async () => {
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(pagina([linha("primeira")], "p2"))
    .mockResolvedValueOnce(new Response("falhou", { status: 500 }))
    .mockResolvedValueOnce(pagina([linha("segunda")], null));
  vi.stubGlobal("fetch", http);
  render(<Atividade id="cad-1" ativa />);
  fireEvent.click(await screen.findByRole("button", { name: "Próxima página" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Não foi possível carregar mais inscrições.",
  );
  expect(screen.getByText("Negócio primeira")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Próxima página" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(await screen.findByText("Negócio segunda")).toBeInTheDocument();
  expect(http.mock.calls[2]![0]).toContain("cursor=p2");
});

it("ignora a página antiga que chega depois de atualizar as inscrições", async () => {
  let concluir!: (res: Response) => void;
  const pendente = new Promise<Response>((resolve) => {
    concluir = resolve;
  });
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(pagina([linha("primeira")], "p2"))
    .mockReturnValueOnce(pendente)
    .mockResolvedValueOnce(pagina([linha("atualizada")], null));
  vi.stubGlobal("fetch", http);
  render(<Atividade id="cad-1" ativa />);
  fireEvent.click(await screen.findByRole("button", { name: "Próxima página" }));
  fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
  expect(await screen.findByText("Negócio atualizada")).toBeInTheDocument();
  await act(async () => {
    concluir(pagina([linha("atrasada")], null));
    await pendente;
  });
  expect(screen.queryByText("Negócio atrasada")).not.toBeInTheDocument();
  expect(screen.getByText("Negócio atualizada")).toBeInTheDocument();
});

// Portado da upstream (#5719, "retain the refreshed enrollment pagination cursor"),
// com o botão da paginação no lugar de "Carregar mais inscrições".
it("keeps the refreshed enrollment cursor when an older page finishes late", async () => {
  let completeOldPage!: (response: Response) => void;
  const oldPage = new Promise<Response>((resolve) => {
    completeOldPage = resolve;
  });
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(pagina([linha("primeira")], "old-cursor"))
    .mockReturnValueOnce(oldPage)
    .mockResolvedValueOnce(pagina([linha("nova")], "new-cursor"))
    .mockResolvedValueOnce(pagina([linha("primeira"), linha("antiga")], null));
  vi.stubGlobal("fetch", http);
  render(<Atividade id="cad-1" ativa />);

  fireEvent.click(await screen.findByRole("button", { name: "Próxima página" }));
  fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
  expect(await screen.findByText("Negócio nova")).toBeInTheDocument();
  await act(async () => completeOldPage(pagina([linha("antiga")], null)));

  expect(screen.queryByText("Negócio antiga")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(await screen.findByText("Negócio primeira")).toBeInTheDocument();
  expect(screen.getByText("Negócio antiga")).toBeInTheDocument();
  expect(http.mock.calls[3]![0]).toContain("cursor=new-cursor");
});
