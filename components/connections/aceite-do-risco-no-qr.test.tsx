import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { PairingOptions } from "./PairingOptions";

const h = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: h.post } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));

const TEXTO = "A Meta pode restringir o número ligado por QR Code. Leio e aceito o risco.";
const HASH = "a".repeat(64);
const ACEITE = { exigir: true, texto: TEXTO, textoHash: HASH };

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.post.mockResolvedValue({ data: { registrado: true } });
});

it("sem a opção ligada, mostra o QR e o código como hoje, sem caixa de aceite", () => {
  render(
    <PairingOptions
      sessionId="sessao-1"
      qr={<div data-testid="qr-code">QR existente</div>}
      aceiteDoRiscoNoQr={{ ...ACEITE, exigir: false }}
    />,
  );
  expect(screen.getByTestId("qr-code")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Conectar por código" })).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(h.post).not.toHaveBeenCalled();
});

it("com a opção ligada, exige marcar 'Li e aceito' e registrar antes de mostrar QR ou código", async () => {
  const onCancelar = vi.fn();
  render(
    <PairingOptions
      sessionId="sessao-1"
      qr={<div data-testid="qr-code">QR existente</div>}
      aceiteDoRiscoNoQr={ACEITE}
      onCancelar={onCancelar}
    />,
  );
  expect(screen.getByText(TEXTO)).toBeTruthy();
  expect(screen.queryByTestId("qr-code")).toBeNull();
  expect(screen.queryByRole("button", { name: "QR Code" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Conectar por código" })).toBeNull();

  const caixa = screen.getByRole("checkbox", {
    name: "Li e aceito o aviso de risco acima",
  }) as HTMLInputElement;
  expect(caixa.checked).toBe(false);
  const confirmar = () =>
    screen.getByRole("button", { name: "Aceitar e continuar" }) as HTMLButtonElement;
  expect(confirmar().disabled).toBe(true);

  fireEvent.click(caixa);
  expect(confirmar().disabled).toBe(false);
  fireEvent.click(caixa);
  expect(confirmar().disabled).toBe(true);
  expect(screen.queryByTestId("qr-code")).toBeNull();
  expect(h.post).not.toHaveBeenCalled();

  fireEvent.click(caixa);
  fireEvent.click(confirmar());
  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith(
      "/api/v1/channel-sessions/sessao-1/qr-risk-acceptance",
      { texto_hash: HASH },
      expect.anything(),
    ),
  );
  await screen.findByTestId("qr-code");
  expect(screen.getByRole("button", { name: "Conectar por código" })).toBeTruthy();
  expect(onCancelar).not.toHaveBeenCalled();
});

it("Cancelar não mostra o QR e avisa o pai para fechar o diálogo", () => {
  const onCancelar = vi.fn();
  render(
    <PairingOptions
      sessionId="sessao-1"
      qr={<div data-testid="qr-code">QR existente</div>}
      aceiteDoRiscoNoQr={ACEITE}
      onCancelar={onCancelar}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(onCancelar).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("qr-code")).toBeNull();
  expect(screen.queryByRole("button", { name: "Conectar por código" })).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("Pareamento cancelado");
  expect(h.post).not.toHaveBeenCalled();
});

it("desmarcar depois de aceitar esconde o QR de novo e não mostra o código sem novo aceite", async () => {
  render(
    <PairingOptions
      sessionId="sessao-1"
      qr={<div data-testid="qr-code">QR existente</div>}
      aceiteDoRiscoNoQr={ACEITE}
    />,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Li e aceito o aviso de risco acima" }));
  fireEvent.click(screen.getByRole("button", { name: "Aceitar e continuar" }));
  await screen.findByTestId("qr-code");

  fireEvent.click(screen.getByRole("checkbox", { name: "Li e aceito o aviso de risco acima" }));
  expect(screen.queryByTestId("qr-code")).toBeNull();
  expect(screen.queryByRole("button", { name: "Conectar por código" })).toBeNull();
  expect(
    (screen.getByRole("button", { name: "Aceitar e continuar" }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

it("falha ao registrar o aceite mostra erro e mantém o QR escondido", async () => {
  h.post.mockRejectedValue(new Error("sem rede"));
  render(
    <PairingOptions
      sessionId="sessao-1"
      qr={<div data-testid="qr-code">QR existente</div>}
      aceiteDoRiscoNoQr={ACEITE}
    />,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Li e aceito o aviso de risco acima" }));
  fireEvent.click(screen.getByRole("button", { name: "Aceitar e continuar" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível registrar o aceite"),
  );
  expect(screen.queryByTestId("qr-code")).toBeNull();
  expect(screen.queryByRole("button", { name: "Conectar por código" })).toBeNull();
});
