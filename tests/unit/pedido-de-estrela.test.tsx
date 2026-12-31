// @vitest-environment jsdom
/**
 * O pedido de estrela no GitHub: QUEM vê (a regra pura em `lib/branding.ts`) e
 * se ele VOLTA depois de respondido (`components/branding/PedidoDeEstrela.tsx`).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PedidoDeEstrela } from "@/components/branding/PedidoDeEstrela";
import { DEFAULT_APP_NAME, enderecoDaDocumentacao, enderecoDoPedidoDeEstrela } from "@/lib/branding";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

const PRODUTO = { name: DEFAULT_APP_NAME, logoUrl: null };
const NOME_DO_REVENDEDOR = { name: "Acme CRM", logoUrl: null };
const LOGO_DO_REVENDEDOR = { name: DEFAULT_APP_NAME, logoUrl: "https://cdn.acme.test/logo.png" };

describe("quem vê o pedido de estrela", () => {
  it("o dono da instalação, com a marca do produto na instalação e na organização", () => {
    expect(
      enderecoDoPedidoDeEstrela({
        adminDaPlataforma: true,
        marcaDaInstalacao: PRODUTO,
        marcaDaOrganizacao: PRODUTO,
      }),
    ).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+$/);
  });

  it("quem não é dono da instalação nunca vê, mesmo com a marca do produto", () => {
    expect(
      enderecoDoPedidoDeEstrela({
        adminDaPlataforma: false,
        marcaDaInstalacao: PRODUTO,
        marcaDaOrganizacao: PRODUTO,
      }),
    ).toBeNull();
  });

  it.each([
    ["nome trocado na instalação", NOME_DO_REVENDEDOR, PRODUTO],
    ["logo trocado na instalação", LOGO_DO_REVENDEDOR, PRODUTO],
    ["nome trocado na organização", PRODUTO, NOME_DO_REVENDEDOR],
    ["logo trocado na organização", PRODUTO, LOGO_DO_REVENDEDOR],
  ])("%s → não aparece", (_caso, marcaDaInstalacao, marcaDaOrganizacao) => {
    expect(
      enderecoDoPedidoDeEstrela({ adminDaPlataforma: true, marcaDaInstalacao, marcaDaOrganizacao }),
    ).toBeNull();
  });
});

describe("o link de guia do painel segue a mesma regra de marca (#7519)", () => {
  const GUIA = "docs/saas/cobranca.md#modelos-de-ia-nos-planos";

  it("com a marca do produto, aponta para o guia no repositório", () => {
    expect(enderecoDaDocumentacao(GUIA, PRODUTO)).toMatch(
      /^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/main\/docs\/saas\/cobranca\.md#modelos-de-ia-nos-planos$/,
    );
  });

  it.each([
    ["nome trocado na instalação", NOME_DO_REVENDEDOR],
    ["logo trocado na instalação", LOGO_DO_REVENDEDOR],
  ])("%s → sem link", (_caso, marcaDaInstalacao) => {
    expect(enderecoDaDocumentacao(GUIA, marcaDaInstalacao)).toBeNull();
  });
});

describe("o pedido aparece uma vez e não volta", () => {
  const ENDERECO = "https://github.com/exemplo/projeto";

  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("aparece para quem ainda não respondeu, com o link numa aba nova", () => {
    render(<PedidoDeEstrela endereco={ENDERECO} />);
    const link = screen.getByRole("link", { name: "Abrir o projeto no GitHub" });
    expect(link.getAttribute("href")).toBe(ENDERECO);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByRole("button", { name: "Já dei / não mostrar de novo" })).toBeTruthy();
  });

  it("dispensado, some na hora e não volta num render novo", () => {
    render(<PedidoDeEstrela endereco={ENDERECO} />);
    fireEvent.click(screen.getByRole("button", { name: "Já dei / não mostrar de novo" }));
    expect(screen.queryByTestId("pedido-de-estrela")).toBeNull();

    cleanup();
    render(<PedidoDeEstrela endereco={ENDERECO} />);
    expect(screen.queryByTestId("pedido-de-estrela")).toBeNull();
  });

  it("clicar no link também conta como resposta", () => {
    render(<PedidoDeEstrela endereco={ENDERECO} />);
    fireEvent.click(screen.getByRole("link", { name: "Abrir o projeto no GitHub" }));
    expect(screen.queryByTestId("pedido-de-estrela")).toBeNull();
  });

  it("sem storage não há como guardar a resposta, então não aparece", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage bloqueado");
    });
    render(<PedidoDeEstrela endereco={ENDERECO} />);
    expect(screen.queryByTestId("pedido-de-estrela")).toBeNull();
  });
});
