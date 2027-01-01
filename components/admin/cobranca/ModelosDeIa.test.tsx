/** As duas listas de modelos do dono da instalação: a de todos os planos e a de uma empresa. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";
import { ModelosDaEmpresa, ModelosDosPlanos } from "./ModelosDeIa";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/api/client", () => ({ apiClient: { patch: vi.fn() } }));

const MODELOS = [
  { id: "openai/gpt-5.6-luna", nome: "GPT-5.6 Luna", entrada: 20, saida: 120 },
  { id: "anthropic/claude-sonnet-5-5", nome: "Claude Sonnet 5.5", entrada: 200, saida: 1000 },
];
const caixa = (nome: RegExp) => screen.getByRole("checkbox", { name: nome });
const salvar = () => userEvent.click(screen.getByRole("button", { name: "Salvar modelos" }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.patch).mockResolvedValue({});
});

describe("modelos de todos os planos", () => {
  it("sem nenhum marcado, diz que não há limite; marcar e salvar manda a lista", async () => {
    render(<ModelosDosPlanos modelos={MODELOS} atuais={[]} guiaHref={null} />);
    expect(screen.getByText(/podem usar qualquer modelo/)).toBeInTheDocument();
    await userEvent.click(caixa(/Luna/));
    expect(screen.getByText("Modelos marcados: 1")).toBeInTheDocument();
    await salvar();
    expect(apiClient.patch).toHaveBeenCalledWith("/api/v1/admin/cobranca/modelos", { modelos: ["openai/gpt-5.6-luna"] });
  });

  it("⭐ o modelo liberado que saiu do catálogo aparece, e salvar não o apaga calado", async () => {
    render(<ModelosDosPlanos modelos={MODELOS} atuais={["openai/antigo"]} guiaHref={null} />);
    expect(caixa(/openai\/antigo/)).toBeChecked();
    await salvar();
    expect(apiClient.patch).toHaveBeenCalledWith(expect.any(String), { modelos: ["openai/antigo"] });
  });

  it("mostra link para a seção de modelos no guia de cobrança (#7517)", () => {
    const guia = "https://exemplo.test/docs/saas/cobranca.md#modelos-de-ia-nos-planos";
    render(<ModelosDosPlanos modelos={MODELOS} atuais={[]} guiaHref={guia} />);
    const link = screen.getByRole("link", { name: "Como funciona (guia)" });
    expect(link).toHaveAttribute("href", guia);
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("sem guia (marca própria), o quadro não mostra link nenhum", () => {
    render(<ModelosDosPlanos modelos={MODELOS} atuais={[]} guiaHref={null} />);
    expect(screen.queryByText("Como funciona (guia)")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("modelos só de uma empresa", () => {
  it("⭐ o que já vale em todos os planos vem marcado e travado, e não é gravado como extra", async () => {
    render(<ModelosDaEmpresa orgId="e1" modelos={MODELOS} incluidos={["openai/gpt-5.6-luna"]} atuais={[]} />);
    expect(caixa(/Luna/)).toBeChecked();
    expect(caixa(/Luna/)).toBeDisabled();
    await userEvent.click(caixa(/Sonnet/));
    await salvar();
    expect(apiClient.patch).toHaveBeenCalledWith("/api/v1/admin/tenants/e1/modelos", { modelos: ["anthropic/claude-sonnet-5-5"] });
  });
});
