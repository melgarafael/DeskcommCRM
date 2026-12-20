/**
 * #6449: a conta que entrou SEM organização (o provisionamento de
 * `/auth/confirm` não rodou — tipicamente o template de e-mail padrão do
 * Supabase) via Configurações só com o título. O hub chama o NavHub com
 * `role=null`, e `hubSections` não devolve seção nenhuma: tela em branco, sem
 * caminho para `/get-started`. Só a Caixa de entrada oferecia a porta.
 *
 * Aqui cada hub roda com o NavHub de verdade e `resolveActiveOrg` → null — a
 * condição que confundiu. A lista de hubs vem do disco, para um hub novo não
 * escapar.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type * as ModulosReais from "@/lib/instalacao/modulos";
import { requireAuth } from "@/lib/auth/server";

const { orgMock } = vi.hoisted(() => ({ orgMock: vi.fn() }));

vi.mock("@/lib/auth/server", () => ({
  requireAuth: vi.fn().mockResolvedValue({ idioma: "pt-BR", is_platform_admin: false, support: false }),
  resolveActiveOrg: orgMock,
}));
vi.mock("@/lib/instalacao/modulos", async (original) => {
  const real = await original<typeof ModulosReais>();
  return { ...real, modulosLigados: vi.fn().mockResolvedValue([...real.MODULOS_OPCIONAIS]) };
});
vi.mock("@/lib/organizacao/capacidades", async (original) => ({
  ...(await original<object>()),
  capacidadesDaOrganizacao: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/extensions/service", () => ({ loadCrmExtensions: vi.fn().mockResolvedValue([]) }));

import AiHubPage from "@/app/app/ai/page";
import AnaliseHubPage from "@/app/app/analise/page";
import CrmHubPage from "@/app/app/crm/page";
import SettingsHubPage from "@/app/app/settings/page";

afterEach(cleanup);

const HUBS = {
  "app/app/ai/page.tsx": AiHubPage,
  "app/app/analise/page.tsx": AnaliseHubPage,
  "app/app/crm/page.tsx": CrmHubPage,
  "app/app/settings/page.tsx": SettingsHubPage,
};

const PORTA = /Configurar minha organização/i;

describe("hub aberto por conta sem organização mostra a porta para /get-started (#6449)", () => {
  it("a lista de hubs testados é a de páginas que renderizam o NavHub", () => {
    const paginas = readdirSync("app/app", { recursive: true })
      .map(String)
      .filter((f) => f.endsWith("page.tsx"))
      .map((f) => join("app/app", f))
      .filter((f) => /<NavHub\b/.test(readFileSync(f, "utf8")));
    expect(paginas.sort()).toEqual(Object.keys(HUBS).sort());
  });

  it.each(Object.entries(HUBS))("%s: sem organização, aviso + link para /get-started", async (_, Hub) => {
    orgMock.mockResolvedValue(null);
    render(await Hub());
    expect(
      screen.getByText(/Você não tem nenhuma organização ativa\. Configure sua organização/),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: PORTA }).getAttribute("href")).toBe("/get-started");
  });

  it.each(Object.entries(HUBS))("%s: administrador de plataforma sem organização não vê o convite de criar empresa (#6513)", async (_, Hub) => {
    vi.mocked(requireAuth).mockResolvedValue({ idioma: "pt-BR", is_platform_admin: true, support: false });
    orgMock.mockResolvedValue(null);
    render(await Hub());
    expect(screen.queryByRole("link", { name: PORTA })).toBeNull();
  });

  it.each(Object.entries(HUBS))("%s: CONTROLE — com organização, o aviso não aparece", async (_, Hub) => {
    orgMock.mockResolvedValue({
      orgId: "00000000-0000-4000-8000-000000000001",
      role: "admin",
      interface_settings: undefined,
    });
    render(await Hub());
    expect(screen.queryByRole("link", { name: PORTA })).toBeNull();
    expect(document.querySelectorAll("a[href]").length).toBeGreaterThan(0);
  });
});
