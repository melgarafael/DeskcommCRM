// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SaldoDaIaBanner } from "@/components/app/SaldoDaIaBanner";
import { FaixaDaCobranca } from "@/components/cobranca/FaixaDaCobranca";

const estado = vi.hoisted(() => ({
  orgId: "org",
  avisos: [{ provider: "openai", atendimento: true }],
}));

vi.mock("@/lib/i18n/IdiomaProvider", () => ({
  useT: () => (texto: string) => texto,
  useIdioma: () => "pt-BR",
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { orgId: estado.orgId, role: "manager" } }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: { orgId: estado.orgId, avisos: estado.avisos },
    isError: false,
    isPaused: false,
  }),
}));

beforeEach(() => {
  window.sessionStorage.clear();
  estado.orgId = "org";
  estado.avisos = [{ provider: "openai", atendimento: true }];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("aviso fechável", () => {
  it("esconde a faixa ao clicar no X e guarda a versão na sessão", async () => {
    const pessoa = userEvent.setup();
    render(<SaldoDaIaBanner />);

    expect(screen.getByRole("alert")).toHaveTextContent("OpenAI");
    await pessoa.click(screen.getByRole("button", { name: "Fechar aviso" }));

    expect(screen.queryByRole("alert")).toBeNull();
    const chave = window.sessionStorage.key(0) ?? "";
    expect(chave).toContain("aviso-fechado:saldo-da-ia");
    expect(window.sessionStorage.getItem(chave)).toContain("openai");
  });

  it("continua escondida numa nova renderização com a mesma versão", async () => {
    const pessoa = userEvent.setup();
    const primeira = render(<SaldoDaIaBanner />);
    await pessoa.click(screen.getByRole("button", { name: "Fechar aviso" }));
    primeira.unmount();

    render(<SaldoDaIaBanner />);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("volta a aparecer quando a versão do aviso muda", async () => {
    const pessoa = userEvent.setup();
    const primeira = render(<SaldoDaIaBanner />);
    await pessoa.click(screen.getByRole("button", { name: "Fechar aviso" }));
    primeira.unmount();

    estado.avisos = [{ provider: "anthropic", atendimento: false }];
    render(<SaldoDaIaBanner />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Anthropic");
  });

  it("aparece sem quebrar quando o sessionStorage lança", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("sessionStorage bloqueado");
    });

    render(<SaldoDaIaBanner />);

    expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI");
  });

  it("mantém a cobrança urgente sem X e fecha a faixa informativa", async () => {
    const pessoa = userEvent.setup();
    const urgente = render(<FaixaDaCobranca faixa={{ tipo: "avise_o_admin" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("pagamento pendente");
    expect(screen.queryByRole("button", { name: "Fechar aviso" })).toBeNull();
    urgente.unmount();

    render(<FaixaDaCobranca faixa={{ tipo: "cancelada" }} />);
    expect(screen.getByRole("status")).toHaveTextContent("cancelada");
    await pessoa.click(screen.getByRole("button", { name: "Fechar aviso" }));
    expect(screen.queryByRole("status")).toBeNull();
  });
});
