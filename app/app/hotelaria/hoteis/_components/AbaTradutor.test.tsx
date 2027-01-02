import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, expect, it, vi } from "vitest";

import { traduzir, type Mapeamento } from "@/lib/hotelaria/mapeamento";

import { AbaTradutor } from "./AbaTradutor";
import type { HotelDetalhado } from "./tipos";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { post } }));

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture ??= () => false;
  HTMLElement.prototype.setPointerCapture ??= () => undefined;
  HTMLElement.prototype.releasePointerCapture ??= () => undefined;
  HTMLElement.prototype.scrollIntoView ??= () => undefined;
});

const amostra = {
  codigo: "R-77",
  status: "confirmada",
  chegada: "2026-12-28",
  saida: "2026-12-30",
  hospede: { nome: "Example guest" },
};
const hotel: HotelDetalhado = {
  id: "hotel",
  nome: "Example hotel",
  adaptador: "universal",
  ativa: true,
  channel_session_id: null,
  funil_id: null,
  ultimo_recebimento_em: null,
  falhas_seguidas: 0,
  estado_da_conexao: "nunca_recebeu",
  fuso: "UTC",
  horario_checkin: null,
  horario_checkout: null,
  link_de_avaliacao: null,
  mapeamento: { campos: { id_externo: { caminho: "codigo" } } },
  etapa_por_status: {},
  capturando_amostra: false,
  amostra,
  amostra_em: "2026-12-28T10:00:00Z",
  caminho_da_entrada: "",
  recebimentos: [],
};

it.each([true, false])("hides a result for an edited mapping (pending: %s)", async (pending) => {
  const response = Promise.withResolvers<void>();
  post.mockReset().mockImplementation(async (_path: string, { mapeamento }: { mapeamento: Mapeamento }) => ({
    data: traduzir(amostra, mapeamento),
  })).mockImplementationOnce(async (_path: string, { mapeamento }: { mapeamento: Mapeamento }) => {
    await response.promise;
    return { data: traduzir(amostra, mapeamento) };
  });
  const user = userEvent.setup();
  render(<AbaTradutor hotel={hotel} aoMudar={vi.fn()} />);
  const preview = screen.getByRole("button", { name: "Pré-visualizar" });
  const success = "A reserva foi entendida assim:";
  await user.click(preview);
  if (!pending) {
    response.resolve();
    expect(await screen.findByText(success)).toBeInTheDocument();
  }

  const code = screen.getByRole("combobox", { name: "Código da reserva" });
  await user.click(code);
  await user.click(await screen.findByRole("option", { name: "Não vem do sistema do hotel" }));
  expect(code).toHaveTextContent("Não vem do sistema do hotel");
  if (pending) await act(async () => response.resolve());

  expect(screen.queryByText(success)).not.toBeInTheDocument();
  await user.click(preview);
  expect(await screen.findByText("Ainda não dá para entender a reserva:")).toBeInTheDocument();
  expect(post).toHaveBeenLastCalledWith("/api/v1/hotelaria/propriedades/hotel/previa", { mapeamento: {} });
});

it("hides the previous result when the displayed sample changes", async () => {
  post.mockReset().mockResolvedValue({ data: traduzir(amostra, hotel.mapeamento) });
  const user = userEvent.setup();
  const reload = vi.fn();
  const { rerender } = render(<AbaTradutor hotel={hotel} aoMudar={reload} />);
  await user.click(screen.getByRole("button", { name: "Pré-visualizar" }));
  const success = "A reserva foi entendida assim:";
  expect(await screen.findByText(success)).toBeInTheDocument();

  const updated = {
    ...hotel,
    amostra: { ...amostra, codigo: "R-78" },
    amostra_em: "2026-12-28T10:15:00Z",
  };
  rerender(<AbaTradutor hotel={updated} aoMudar={reload} />);
  expect(screen.queryByText(success)).not.toBeInTheDocument();
});
