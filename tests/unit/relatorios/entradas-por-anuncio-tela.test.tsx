import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { consultarCliques } = vi.hoisted(() => ({ consultarCliques: vi.fn() }));

vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "org-1", role: "manager", timezone: "UTC", currency: "BRL" }),
}));

vi.mock("@/lib/db", () => ({
  query: vi.fn(async () => [{ totais: { meta: 1 }, leads: [] }]),
}));

vi.mock("@/lib/relatorios/cliques-de-anuncio", () => ({
  consultarCliquesDeAnuncioDoPeriodo: consultarCliques,
}));

import LeadsPorOrigem from "@/app/app/analise/leads/page";

const linhasDeClique = [
  {
    chave: "meta:d1",
    contato_id: "c-antigo",
    nome: "Maria Antiga",
    origem: "meta",
    clique_em: "2026-12-15T18:00:00Z",
    ja_era_contato: true,
    anuncio: "Anúncio de Dezembro",
    campanha: null,
    conjunto: null,
  },
  {
    chave: "meta:d2",
    contato_id: "c-novo",
    nome: "João Novo",
    origem: "meta",
    clique_em: "2026-12-05T10:00:00Z",
    ja_era_contato: false,
    anuncio: "Anúncio Novo",
    campanha: null,
    conjunto: null,
  },
  {
    chave: "google:g1",
    contato_id: "c-google",
    nome: "Ana Google",
    origem: "google",
    clique_em: "2026-12-03T12:00:00Z",
    ja_era_contato: true,
    anuncio: "555",
    campanha: "Campanha Google",
    conjunto: "Conjunto G",
  },
];
const totaisDeClique = { meta: 2, google: 1, outras: 0 };

async function abrir(origem = "todas") {
  render(await LeadsPorOrigem({
    searchParams: Promise.resolve({ de: "2026-12-01", ate: "2026-12-31", origem }),
  }));
}

beforeEach(() => {
  consultarCliques.mockReset().mockImplementation(
    async (_org: string, _janela: unknown, origem?: string) => ({
      linhas: linhasDeClique.filter((l) => !origem || origem === "todas" || l.origem === origem),
      totais: totaisDeClique,
    }),
  );
});

afterEach(cleanup);

describe("visão Entradas por anúncio", () => {
  it("mostra contato antigo com o selo já era contato e soma contato novo no total", async () => {
    await abrir();

    const secao = screen.getByRole("heading", { name: "Entradas por anúncio" }).closest("section")!;
    const linhaAntiga = within(secao).getByRole("link", { name: "Maria Antiga" }).closest("tr")!;
    expect(linhaAntiga).toHaveTextContent("já era contato");
    expect(linhaAntiga).toHaveTextContent("Anúncio de Dezembro");

    const linhaNova = within(secao).getByRole("link", { name: "João Novo" }).closest("tr")!;
    expect(linhaNova).not.toHaveTextContent("já era contato");
    expect(linhaNova).toHaveTextContent("Anúncio Novo");

    const linhaGoogle = within(secao).getByRole("link", { name: "Ana Google" }).closest("tr")!;
    expect(linhaGoogle).toHaveTextContent("já era contato");
    expect(linhaGoogle).toHaveTextContent("Campanha Google");

    expect(within(secao).getAllByText("já era contato")).toHaveLength(2);
    expect(secao).toHaveTextContent("A anonimização de um contato apaga os cliques dele");
  });

  it("usa a função neutra e não nomeia provider na tela", async () => {
    const tela = readFileSync(join(process.cwd(), "app/app/analise/leads/page.tsx"), "utf8");
    expect(tela).toContain("consultarCliquesDeAnuncioDoPeriodo");
    expect(tela).not.toMatch(/meta_ctwa_click_dispatches|google_ads_click_refs|\bwaha\b/i);

    await abrir();
    expect(screen.queryByText(/ctwa_clid|waha/i)).toBeNull();
  });

  it("o filtro de origem vale para as linhas, para a consulta e para o número do cabeçalho", async () => {
    await abrir("google");

    expect(consultarCliques).toHaveBeenCalledWith("org-1", expect.anything(), "google");
    const secao = screen.getByRole("heading", { name: "Entradas por anúncio" }).closest("section")!;
    expect(within(secao).getByRole("link", { name: "Ana Google" })).toBeTruthy();
    expect(within(secao).queryByRole("link", { name: "Maria Antiga" })).toBeNull();
    expect(secao).toHaveTextContent("1 no filtro");
  });

  it("avisa quando a tabela mostra só parte das entradas do filtro", async () => {
    consultarCliques.mockResolvedValue({ linhas: linhasDeClique.slice(0, 2), totais: totaisDeClique });

    await abrir();
    expect(screen.getByText("Mostrando 2 de 3 entradas por anúncio.")).toBeTruthy();
  });
});
