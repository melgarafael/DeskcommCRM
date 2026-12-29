// @vitest-environment jsdom
/**
 * A loja reconectada durante a desconexão não aparece como desconectada: a tela
 * avisa que a conexão nova ficou, em vez do sucesso ou de um código cru.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { disconnectNuvemshop } from "@/app/actions/integrations/disconnectNuvemshop";

import { DisconnectButton } from "./ConnectButton";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/actions/integrations/connectNuvemshop", () => ({ connectNuvemshop: vi.fn() }));
vi.mock("@/app/actions/integrations/disconnectNuvemshop", () => ({ disconnectNuvemshop: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/lib/auth/ir-ao-desafio-de-mfa", () => ({ irAoDesafioDeMfa: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

it("reconexão durante a desconexão: avisa, e não diz que desconectou", async () => {
  vi.mocked(disconnectNuvemshop).mockResolvedValue({ ok: false, error: "reconnected" });
  render(<DisconnectButton />);

  fireEvent.click(screen.getByRole("button", { name: "Desconectar" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      "A loja foi reconectada enquanto era desconectada. Confira a conexão e, se quiser, desconecte de novo.",
    ),
  );
  expect(toast.success).not.toHaveBeenCalled();
});
