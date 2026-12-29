import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const nav = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: nav.replace }),
  useSearchParams: () => nav.params,
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/components/connections/RedesSociaisClient", () => ({ RedesSociaisClient: () => null }));
vi.mock("@/components/connections/CanalBotClient", () => ({ CanalBotClient: () => null }));
vi.mock("@/components/connections/CanalChatClient", () => ({ CanalChatClient: () => null }));
vi.mock("@/components/connections/CanalGraphParceiroClient", () => ({ CanalGraphParceiroClient: () => null }));
vi.mock("@/components/connections/CanalSmsClient", () => ({ CanalSmsClient: () => null }));
vi.mock("@/components/connections/CanalOficialClient", () => ({ CanalOficialClient: () => null }));
vi.mock("@/components/connections/CanalParceiroClient", () => ({ CanalParceiroClient: () => null }));
vi.mock("@/components/connections/CanalVozClient", () => ({ CanalVozClient: () => null }));
vi.mock("@/components/connections/ConnectionsClient", () => ({ ConnectionsClient: () => null }));
vi.mock("@/components/connections/TemplatesClient", () => ({ TemplatesClient: () => null }));
vi.mock("@/components/connections/TemplatesParceiroClient", () => ({ TemplatesParceiroClient: () => null }));
vi.mock("@/components/connections/TelefoniaClient", () => ({ TelefoniaClient: () => null }));
vi.mock("@/components/connections/CanalWhatsappQrClient", () => ({
  CanalWhatsappQrClient: () => <div data-testid="whatsapp-qr-montado" />,
}));

import { ConexoesShell } from "@/components/connections/ConexoesShell";

function montar(whatsappQr: { label: string } | null) {
  render(
    <ConexoesShell
      wahaConfigured={false}
      wacallsConfigured={false}
      podeCriarAgenteDeVoz={false}
      whatsappQr={whatsappQr}
    />,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  nav.params = new URLSearchParams();
});

describe("aba de conexão de WhatsApp por QR no shell de Conexões", () => {
  it("mostra a aba com o rótulo vindo do servidor quando a prop existe", () => {
    montar({ label: "Rótulo do servidor" });
    const aba = screen.getByRole("tab", { name: "Rótulo do servidor" });
    expect(aba).toBeTruthy();
    expect(screen.queryByTestId("whatsapp-qr-montado")).toBeNull();
  });

  it("sem a prop, a aba não é montada", () => {
    montar(null);
    expect(screen.queryByRole("tab", { name: "Rótulo do servidor" })).toBeNull();
  });

  it("?aba=whatsapp-qr monta o componente quando a prop existe", () => {
    nav.params = new URLSearchParams("aba=whatsapp-qr");
    montar({ label: "Rótulo do servidor" });
    expect(screen.getByTestId("whatsapp-qr-montado")).toBeTruthy();
  });

  it("?aba=whatsapp-qr sem a prop cai na aba padrão e não monta o componente", () => {
    nav.params = new URLSearchParams("aba=whatsapp-qr");
    montar(null);
    expect(screen.queryByTestId("whatsapp-qr-montado")).toBeNull();
  });

  it("clicar na aba pede a rota com ?aba=whatsapp-qr", async () => {
    const { fireEvent } = await import("@testing-library/react");
    montar({ label: "Rótulo do servidor" });
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Rótulo do servidor" }), { button: 0 });
    expect(nav.replace).toHaveBeenCalledWith("/app/connections?aba=whatsapp-qr", { scroll: false });
  });
});
