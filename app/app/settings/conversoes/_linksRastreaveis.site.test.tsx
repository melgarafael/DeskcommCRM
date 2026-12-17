import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { LinkRastreavel } from "@/lib/plataformas-de-anuncio/rastreio/contrato";
import { LinksRastreaveis } from "./_linksRastreaveis";

vi.mock("@/app/actions/settings/linksRastreaveis", () => ({ salvarLinkRastreavel: vi.fn() }));
vi.mock("@/hooks/contacts/useTelefoneExemplo", () => ({ useTelefoneExemplo: () => "" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/random-id", () => ({ randomId: () => "check" }));

const link: LinkRastreavel = {
  id: "11223344-1111-4111-8111-112233445566",
  organization_id: "org",
  name: "Summer",
  whatsapp_e164: "+5511999999999",
  message_template: "More details",
  use_case: "site",
  utm: {},
  enabled: true,
};

afterEach(() => {
  vi.restoreAllMocks();
});

function startCheck() {
  vi.spyOn(window, "open").mockReturnValue(window);
  render(<LinksRastreaveis links={[link]} metricas={[]} idioma="pt-BR" />);
  fireEvent.click(screen.getByRole("button", { name: "Editar" }));
  const input = screen.getByLabelText("URL do site");
  fireEvent.change(input, { target: { value: "https://example.org/first" } });
  fireEvent.click(screen.getByRole("button", { name: "Verificar instalação" }));
  return input;
}

function confirmFirstPage() {
  fireEvent(
    window,
    new MessageEvent("message", {
      source: window,
      origin: "https://example.org",
      data: { type: "rastreio:v1:instalado", nonce: "check", linkId: link.id, buttons: 1 },
    }),
  );
}

it("clears the previous installation result when editing the site URL", () => {
  const input = startCheck();
  confirmFirstPage();
  expect(screen.getByRole("status")).toHaveTextContent("botão de WhatsApp reconhecido");
  fireEvent.change(input, { target: { value: "https://example.org/second" } });
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

it("ignores a late reply to a check for the previous URL", () => {
  const input = startCheck();
  fireEvent.change(input, { target: { value: "https://example.org/second" } });
  confirmFirstPage();
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});
