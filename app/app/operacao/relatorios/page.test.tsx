import { createClient } from "@supabase/supabase-js";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import RelatoriosPage from "./page";

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn<typeof globalThis.fetch>() }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "org-1", role: "manager" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => createClient("http://127.0.0.1:1", "test", { global: { fetch } }),
}));
vi.mock("@/lib/operacao/relatorio-diario", () => ({
  TABELA_DOS_RELATORIOS: "relatorios_operacao_diarios",
  contextoDaOrganizacao: async () => ({ fuso: "UTC", config: {} }),
}));
vi.mock("./_components/ConfiguracaoDaOperacao", () => ({ ConfiguracaoDaOperacao: () => null }));

const history = "/app/operacao/relatorios";
const reports = Array.from({ length: 122 }, (_, i) => {
  const day = new Date(Date.UTC(2026, 11, 26 - i)).toISOString().slice(0, 10);
  return { id: day, dia: day, gerado_em: `${day}T18:00:00Z`, gerado_por: "cron" };
});

beforeEach(() => {
  fetch.mockReset().mockImplementation(async (input) => {
    const url = new URL(String(input));
    expect(url.searchParams.get("organization_id")).toBe("eq.org-1");
    expect(url.searchParams.get("order")).toBe("dia.desc");
    const before = url.searchParams.get("dia")?.slice(3);
    const rows = before ? reports.filter((row) => row.dia < before) : reports;
    return Response.json(rows.slice(0, Number(url.searchParams.get("limit"))));
  });
});
afterEach(cleanup);

async function open(antes?: string | string[]) {
  const props = { searchParams: Promise.resolve({ antes }) };
  return render(await RelatoriosPage(props));
}

it("opens older saved reports without repeating the last report on the previous page", async () => {
  const first = await open();
  const table = () => within(screen.getByRole("table"));
  expect(table().getAllByRole("link")).toHaveLength(120);
  const boundary = reports[119]!.dia;
  expect(table().getByRole("link", { name: boundary })).toBeInTheDocument();
  const next = screen.getByRole("link", { name: "Próxima página" });
  expect(next).toHaveAttribute("href", `${history}?antes=${boundary}`);
  first.unmount();

  await open(boundary);
  expect(table().queryByRole("link", { name: boundary })).toBeNull();
  expect(table().getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(
    reports.slice(120).map((report) => `${history}/${report.dia}`),
  );
  expect(screen.queryByRole("link", { name: "Próxima página" })).toBeNull();
  expect(screen.getByRole("link", { name: "Mais recentes" })).toHaveAttribute("href", history);
});

it.each([
  { cursor: "2026-02-30" },
  { cursor: ["2026-09-01", "2026-10-01"] },
])("ignores an invalid cursor ($cursor)", async ({ cursor }) => {
  await open(cursor);
  expect(new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get("dia")).toBeNull();
});
