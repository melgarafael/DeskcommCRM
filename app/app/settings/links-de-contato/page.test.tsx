import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { TIPOS_DE_LINK } from "@/lib/leads/links-de-contato";
import TiposDeLinkPage from "./page";

const read = vi.fn();
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (text: string) => text }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "org", role: "admin" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: read }) }) }),
  }),
}));

async function openEditor() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      {await TiposDeLinkPage()}
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("does not offer the full catalog for editing after a failed read", async () => {
  read.mockResolvedValueOnce({ data: null, error: { message: "offline" } });
  await openEditor();
  expect(screen.getByRole("alert")).toHaveTextContent("Não foi possível carregar os tipos de link.");
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Salvar tipos" })).not.toBeInTheDocument();
});

it("still defaults to all types when no preference was saved", async () => {
  read.mockResolvedValueOnce({ data: { settings: null }, error: null });
  await openEditor();
  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(TIPOS_DE_LINK.length);
});

it.each([200, 409])("locks the link selection only until the PATCH returns %i", async (status) => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  vi.stubGlobal("fetch", () => pending);
  const settings = { links_de_contato: { tipos: ["instagram", "site"] } };
  read.mockResolvedValueOnce({ data: { settings }, error: null });
  await openEditor();

  const site = screen.getByRole("checkbox", { name: "Site" });
  const linkedin = screen.getByRole("checkbox", { name: "LinkedIn" });
  fireEvent.click(site);
  fireEvent.click(screen.getByRole("button", { name: "Salvar tipos" }));
  expect(linkedin).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Instagram" })).toBeDisabled();

  const body = status === 200
    ? { data: { tipos: ["instagram"] } }
    : { error: { code: "conflict", message: "Conflict" } };
  finish(Response.json(body, { status }));
  await waitFor(() => expect(linkedin).toBeEnabled());
  if (status === 409) expect(screen.getByRole("alert")).toHaveTextContent("Conflict");
  expect(site).not.toBeChecked();
  fireEvent.click(linkedin);
  expect(linkedin).toBeChecked();
});
