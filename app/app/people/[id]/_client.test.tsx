import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { PersonDetailClient } from "./_client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { is_platform_admin: false }, activeOrg: { orgId: "org", role: "viewer" } }),
}));

afterEach(() => vi.unstubAllGlobals());

const failure = "Não foi possível carregar a ficha da pessoa.";

function problem(status: number, code: string) {
  return Response.json({ error: { code, message: code } }, { status });
}

function person() {
  return Response.json({ data: { person: { full_name: "Example person" }, companies: [], contacts: [] } });
}

function open(get: typeof fetch) {
  vi.stubGlobal("fetch", get);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PersonDetailClient id="person-1" />
    </QueryClientProvider>,
  );
  return client;
}

it("reports a failed read and loads the same record on retry", async () => {
  const get = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(problem(500, "internal_error"))
    .mockResolvedValueOnce(person());
  open(get);

  expect(await screen.findByRole("alert")).toHaveTextContent(failure);
  expect(screen.queryByText("Carregando…")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  expect(await screen.findByRole("heading", { name: "Example person" })).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(get.mock.calls.map(([path]) => path)).toEqual(["/api/v1/people/person-1", "/api/v1/people/person-1"]);
});

it("shows a way back to the list for a missing record", async () => {
  open(vi.fn<typeof fetch>().mockResolvedValueOnce(problem(404, "not_found")));

  expect(await screen.findByRole("alert")).toHaveTextContent("Pessoa não encontrada.");
  expect(screen.getByRole("link", { name: /Pessoas/ })).toHaveAttribute("href", "/app/people");
  expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
});

it("keeps the loaded record visible when its refresh fails", async () => {
  const get = vi.fn<typeof fetch>().mockResolvedValueOnce(person()).mockResolvedValueOnce(problem(500, "internal_error"));
  const client = open(get);
  await screen.findByRole("heading", { name: "Example person" });
  await act(async () => client.refetchQueries());

  expect(await screen.findByRole("alert")).toHaveTextContent(failure);
  expect(screen.getByRole("heading", { name: "Example person" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeEnabled();
});
