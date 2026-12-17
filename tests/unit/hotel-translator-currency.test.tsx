import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { AbaTradutor } from "@/app/app/hotelaria/hoteis/_components/AbaTradutor";
import type { HotelDetalhado } from "@/app/app/hotelaria/hoteis/_components/tipos";
import { apiClient } from "@/lib/api/client";

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    post: vi.fn().mockResolvedValue({ data: { ok: true, reservas: [], avisos: [] } }),
    patch: vi.fn().mockResolvedValue({}),
  },
}));

it.each([{ moeda: "USD" }, undefined])("preserves the hotel's currency defaults (%j) on preview and save", async (fixos) => {
  const mapeamento = {
    campos: { id_externo: { caminho: "code" } },
    ...(fixos ? { fixos } : {}),
  };
  const hotel = { id: "hotel", amostra: { code: "R77" }, mapeamento } as HotelDetalhado;
  const reload = vi.fn().mockResolvedValue(undefined);
  render(<AbaTradutor hotel={hotel} aoMudar={reload} />);

  fireEvent.click(screen.getByRole("button", { name: "Pré-visualizar" }));
  await screen.findByText("A reserva foi entendida assim:");
  fireEvent.click(screen.getByRole("button", { name: "Salvar tradutor" }));
  await waitFor(() => expect(reload).toHaveBeenCalledOnce());

  const url = "/api/v1/hotelaria/propriedades/hotel";
  expect(apiClient.post).toHaveBeenLastCalledWith(`${url}/previa`, { mapeamento });
  expect(apiClient.patch).toHaveBeenLastCalledWith(url, { mapeamento });
});
