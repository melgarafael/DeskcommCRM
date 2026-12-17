/**
 * A ROTA `/app/ferramenta/[ferramenta]` (#6197).
 *
 * Prova: a ferramenta vem de `interface_settings` da EMPRESA da sessão, o papel
 * mínimo é conferido de novo na rota (quem não alcança recebe 404, não a tela),
 * só o modo `iframe` abre a moldura e o título é o nome da ferramenta.
 */
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireRole, quadro } = vi.hoisted(() => ({
  requireRole: vi.fn(),
  quadro: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole }));
vi.mock("@/components/modulo/QuadroDoModulo", () => ({
  QuadroDoModulo: (props: { ferramenta: { nome: string } }) => {
    quadro(props);
    return <div data-testid="quadro">{props.ferramenta.nome}</div>;
  },
}));

import FerramentaExternaPage from "./page";

const CONFIG = {
  preset: "completa" as const,
  ferramentas_externas: [
    {
      nome: "Planilha de custos",
      url: "https://planilhas.exemplo.test/painel",
      modo: "iframe" as const,
      papelMinimo: "manager" as const,
    },
    {
      nome: "Portal do fornecedor",
      url: "https://portal.exemplo.test/",
      modo: "link" as const,
      papelMinimo: "viewer" as const,
    },
  ],
};

function sessao(role: "viewer" | "manager" | "admin") {
  requireRole.mockResolvedValue({
    ok: true,
    user: { id: "u1", idioma: "pt-BR", is_platform_admin: false, support: null },
    org: { orgId: "org-1", role, interface_settings: CONFIG },
  });
}

beforeEach(() => {
  requireRole.mockReset();
  quadro.mockReset();
});

describe("/app/ferramenta/[ferramenta]", () => {
  it("abre o iframe configurado para quem alcança o papel mínimo", async () => {
    sessao("manager");
    const vista = render(
      await FerramentaExternaPage({
        params: Promise.resolve({ ferramenta: "planilha-de-custos" }),
      }),
    );
    expect(requireRole).toHaveBeenCalledWith("viewer", expect.anything());
    expect(quadro).toHaveBeenCalledWith({ ferramenta: CONFIG.ferramentas_externas[0] });
    expect(vista.getByTestId("quadro").textContent).toBe("Planilha de custos");
    expect(document.querySelector("title")?.textContent ?? "").toContain("Planilha de custos");
  });

  it("papel abaixo do mínimo recebe 404", async () => {
    sessao("viewer");
    await expect(
      FerramentaExternaPage({ params: Promise.resolve({ ferramenta: "planilha-de-custos" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(quadro).not.toHaveBeenCalled();
  });

  it("item de modo link não abre por esta rota; slug inexistente também dá 404", async () => {
    sessao("admin");
    for (const slug of ["portal-do-fornecedor", "nao-existe", "../planilha-de-custos"]) {
      await expect(
        FerramentaExternaPage({ params: Promise.resolve({ ferramenta: slug }) }),
      ).rejects.toThrow("NEXT_NOT_FOUND");
    }
  });

  it("sessão recusada dá 404", async () => {
    requireRole.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    await expect(
      FerramentaExternaPage({ params: Promise.resolve({ ferramenta: "planilha-de-custos" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
