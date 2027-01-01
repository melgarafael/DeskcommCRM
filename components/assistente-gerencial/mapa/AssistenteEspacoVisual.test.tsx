import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { apiClient } from "@/lib/api/client";
import { AssistenteEspacoVisual } from "./AssistenteEspacoVisual";
import { useMapaSessao } from "./MapaSessao";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock("./CanvasMapaMental", () => ({
  CanvasMapaMental: () => {
    const mapa = useMapaSessao();
    return <output data-testid="mapa">{JSON.stringify(mapa.nodes.map((n) => n.position))}</output>;
  },
}));
const sessao = { organizacao: "empresa", usuario: "gestor" };
const id = "382064b0-a42a-4774-869c-9d1ca53da8f3";
const espaco = {
  id,
  name: "Vendas",
  updated_at: "2026-12-15T10:00:00Z",
  connection_style: "angular" as const,
  viewport: { x: 36, y: 40, zoom: 1.25 },
  graph: {
    nodes: [{ id: "a", position: { x: 275, y: 135 }, data: { label: "Ideias" } }],
    edges: [],
  },
};
const clicar = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("abre a conversa privada do mapa, deixa revisar, aplicar e desfazer sem gravar", async () => {
  vi.mocked(apiClient.get).mockResolvedValue({ data: { messages: [], expires_at: null } });
  const destino = {
    nodes: [{ ...espaco.graph.nodes[0], position: { x: 403, y: 222 } }],
    edges: [],
  };
  vi.mocked(apiClient.post).mockResolvedValue({
    data: {
      resposta: "Mover",
      edicao: { descricao: "Mover", rascunho: destino },
      expires_at: new Date(Date.now() + 50000).toISOString(),
    },
  });
  render(<AssistenteEspacoVisual sessao={sessao} espaco={espaco} />);
  clicar(/^Assistente do Studio:/);
  await waitFor(() =>
    expect(apiClient.get).toHaveBeenCalledWith(
      "/api/v1/assistente-gerencial/historico/studio/" + id,
      expect.objectContaining({
        headers: { "X-Editor-Org": "empresa", "X-Editor-User": "gestor" },
      }),
    ),
  );
  await waitFor(() => expect(screen.getByLabelText("Pedido para a IA")).toBeEnabled());
  clicar("Abrir assistente em janela flutuante");
  expect(screen.getByRole("dialog", { name: "Assistente do Studio" })).toBeVisible();
  fireEvent.change(screen.getByLabelText("Pedido para a IA"), { target: { value: "Mova ideias" } });
  clicar("Enviar");
  await screen.findByText("Aplicar ao rascunho");
  expect(apiClient.post).toHaveBeenCalledWith(
    "/api/v1/assistente-gerencial/mapa",
    expect.objectContaining({ espaco_id: id, mapa: espaco.graph }),
    expect.anything(),
  );
  expect(screen.getByTestId("mapa")).toHaveTextContent("275");
  clicar("Aplicar ao rascunho");
  expect(screen.getByTestId("mapa")).toHaveTextContent("403");
  clicar("Desfazer última alteração da IA");
  expect(screen.getByTestId("mapa")).toHaveTextContent("275");
  clicar("Recolher conversa");
  expect(screen.getByRole("button", { name: "Refazer" })).toBeEnabled();
  clicar("Refazer");
  expect(screen.getByTestId("mapa")).toHaveTextContent("403");
  clicar("Desfazer");
  expect(screen.getByTestId("mapa")).toHaveTextContent("275");
  expect(apiClient.put).not.toHaveBeenCalled();
});
it("mantém posições, zoom e edições locais em conflito, sem misturar outro espaço", async () => {
  vi.mocked(apiClient.put).mockRejectedValueOnce(new Error("Conflito"));
  const { rerender } = render(<AssistenteEspacoVisual sessao={sessao} espaco={espaco} />);
  clicar("Tópico");
  clicar("Salvar");
  await waitFor(() =>
    expect(apiClient.put).toHaveBeenCalledWith(
      "/api/v1/assistente-gerencial/espacos/" + id,
      expect.objectContaining({
        versao_esperada: espaco.updated_at,
        viewport: espaco.viewport,
        graph: expect.objectContaining({ nodes: expect.arrayContaining(espaco.graph.nodes) }),
      }),
      expect.anything(),
    ),
  );
  expect(screen.getByText("Alterações não salvas")).toBeVisible();
  expect(JSON.parse(screen.getByTestId("mapa").textContent!)).toHaveLength(2);
  rerender(<AssistenteEspacoVisual sessao={sessao} espaco={null} />);
  expect(screen.getByTestId("mapa")).toHaveTextContent("[]");
});
