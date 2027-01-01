/** A permissão dos Trabalhadores só é oferecida com o módulo instalado e ligado na empresa. */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ ligados: vi.fn() }));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/team/useApiTokens", () => ({
  useApiTokens: () => ({ data: { data: [] }, isLoading: false }),
  useCreateApiToken: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRevokeApiToken: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "org-1", role: "admin" }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/mcp/oauth/config", () => ({ enderecosOAuth: () => ({ recurso: "https://crm.exemplo.com/api/mcp" }) }));
vi.mock("@/components/settings/CabecalhoDaSubTela", () => ({ CabecalhoDaSubTela: ({ children }: { children?: ReactNode }) => <>{children}</> }));
vi.mock("@/lib/trabalhadores/modulo", () => ({ trabalhadoresLigados: m.ligados }));

import ApiTokensPage from "@/app/app/settings/api-tokens/page";

afterEach(cleanup);

async function permissoes(ligados: boolean): Promise<string[]> {
  m.ligados.mockResolvedValue(ligados);
  render(await ApiTokensPage());
  await userEvent.click(screen.getAllByRole("button", { name: /criar|novo/i })[0]!);
  return screen.getAllByRole("button").flatMap((b) => /^(\S+) — /.exec(b.getAttribute("aria-label") ?? "")?.[1] ?? []);
}

describe("permissões ao criar um token", () => {
  it("desligado ou não instalado: as de sempre; ligado: as de sempre e a dos Trabalhadores", async () => {
    const semModulo = await permissoes(false);
    expect(semModulo).toContain("mcp:read");
    expect(semModulo).not.toContain("trabalhadores:missoes");
    cleanup();
    const comModulo = await permissoes(true);
    expect(comModulo.filter((p) => p !== "trabalhadores:missoes")).toEqual(semModulo);
    expect(comModulo).toContain("trabalhadores:missoes");
    expect(m.ligados).toHaveBeenCalledWith(expect.anything(), "org-1");
  });
});
