import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));

import { SincronizacaoDoOutlook } from "@/components/agenda/SincronizacaoDoOutlook";

afterEach(cleanup);

describe("o cartão do Outlook no compromisso", () => {
  it("não fala do Google e manda para as configurações", () => {
    render(<SincronizacaoDoOutlook sync={{ estado: "aguardando", synced_at: null, error: null }} />);
    expect(screen.getByRole("heading", { name: "Sincronização Outlook" })).toBeVisible();
    expect(screen.getByText("Aguardando publicação no Outlook.")).toBeVisible();
    expect(screen.queryByText(/Google/)).toBeNull();
    expect(screen.getByRole("link", { name: "Configurar suas agendas" })).toHaveAttribute("href", "/app/settings/tenant/agenda");
  });

  it("publicado mostra a última sincronização; erro aparece como alerta", () => {
    const { rerender } = render(
      <SincronizacaoDoOutlook sync={{ estado: "publicado", synced_at: "2026-12-02T10:00:00Z", error: null }} />,
    );
    expect(screen.getByText("Alterações sincronizadas.")).toBeVisible();
    expect(screen.getByText(/Última sincronização/)).toBeVisible();
    rerender(
      <SincronizacaoDoOutlook sync={{ estado: "erro", synced_at: null, error: "Reconecte o Outlook." }} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Reconecte o Outlook.");
  });
});
