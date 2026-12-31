/**
 * Prova de tela do #5811: com Honorários desligado na empresa, o cartão seguia
 * no hub da Análise e o clique dava 404. A página não passava
 * `capacidadesLigadas` ao NavHub, e ausente queria dizer "não filtra" — o mesmo
 * defeito que o B1 do #1573 pagou com `modulosLigados`.
 *
 * Aqui cada hub roda com o NavHub de verdade, todos os módulos instalados e
 * NENHUMA capacidade ligada na empresa: porta de capacidade nenhuma pode sobrar.
 * E a lista de hubs vem do disco, para um hub novo não escapar do teste.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type * as ModulosReais from "@/lib/instalacao/modulos";
import { NAV_CATALOG, type NavMetadata } from "@/lib/navigation/catalogo";
import type * as CapacidadesReais from "@/lib/organizacao/capacidades";

const { capacidadesMock } = vi.hoisted(() => ({ capacidadesMock: vi.fn() }));

vi.mock("@/lib/auth/server", () => ({
  requireAuth: vi.fn().mockResolvedValue({ idioma: "pt-BR", is_platform_admin: false, support: false }),
  resolveActiveOrg: vi.fn().mockResolvedValue({
    orgId: "00000000-0000-4000-8000-000000000001",
    role: "admin",
    interface_settings: undefined,
  }),
}));
vi.mock("@/lib/instalacao/modulos", async (original) => {
  const real = await original<typeof ModulosReais>();
  return { ...real, modulosLigados: vi.fn().mockResolvedValue([...real.MODULOS_OPCIONAIS]) };
});
vi.mock("@/lib/organizacao/capacidades", async (original) => ({
  ...(await original<typeof CapacidadesReais>()),
  capacidadesDaOrganizacao: capacidadesMock,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/extensions/service", () => ({ loadCrmExtensions: vi.fn().mockResolvedValue([]) }));

import AiHubPage from "@/app/app/ai/page";
import AnaliseHubPage from "@/app/app/analise/page";
import CrmHubPage from "@/app/app/crm/page";
import SettingsHubPage from "@/app/app/settings/page";
import { CAPACIDADES_DA_ORGANIZACAO } from "@/lib/organizacao/capacidades";

afterEach(cleanup);

const HUBS = {
  "app/app/ai/page.tsx": AiHubPage,
  "app/app/analise/page.tsx": AnaliseHubPage,
  "app/app/crm/page.tsx": CrmHubPage,
  "app/app/settings/page.tsx": SettingsHubPage,
};

const PORTAS_DE_CAPACIDADE = (NAV_CATALOG as readonly NavMetadata[])
  .filter((d) => d.capacidade)
  .map((d) => d.href);

function hrefs(): string[] {
  return [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href") ?? "");
}

describe("todo hub filtra as portas pelas capacidades da empresa", () => {
  it("a lista de hubs testados é a de páginas que renderizam o NavHub", () => {
    const paginas = readdirSync("app/app", { recursive: true })
      .map(String)
      .filter((f) => f.endsWith("page.tsx"))
      .map((f) => join("app/app", f))
      .filter((f) => /<NavHub\b/.test(readFileSync(f, "utf8")));
    expect(paginas.sort()).toEqual(Object.keys(HUBS).sort());
  });

  it.each(Object.entries(HUBS))("%s: empresa sem capacidade ligada não vê porta de capacidade", async (_, Hub) => {
    capacidadesMock.mockResolvedValue([]);
    render(await Hub());
    expect(hrefs().length).toBeGreaterThan(0); // controle: o hub desenhou
    expect(hrefs().filter((h) => PORTAS_DE_CAPACIDADE.includes(h))).toEqual([]);
  });

  it("controle positivo: com a capacidade ligada, Honorários aparece na Análise", async () => {
    capacidadesMock.mockResolvedValue([...CAPACIDADES_DA_ORGANIZACAO]);
    render(await AnaliseHubPage());
    expect(hrefs()).toContain("/app/honorarios");
  });
});
