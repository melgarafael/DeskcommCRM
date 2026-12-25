/**
 * O AVISO ANTES DE "INICIAR ENVIO" (#5386, saída 2) — a última ponta.
 *
 * A conta é provada em `lib/campanhas/modo-de-teste-do-canal.test.ts`; aqui se
 * prova que a tela MOSTRA a contagem certa, com o caminho para liberar, e que
 * sem contagem não aparece nada (aviso que sobra vira ruído em toda campanha).
 */
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ModuloDeAuth from "@/hooks/auth/AuthProvider";

import { AvisoDeModoDeTeste } from "./AvisoDeModoDeTeste";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
const papel = vi.hoisted(() => ({ atual: "admin" }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...(await original<typeof ModuloDeAuth>()),
  useAuth: () => ({ user: { is_platform_admin: false }, activeOrg: { role: papel.atual } }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

beforeEach(() => {
  papel.atual = "admin";
});

describe("aviso do modo de teste na tela da campanha", () => {
  it("diz o número, a contagem que vai falhar e onde liberar", () => {
    render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={37} />);

    const aviso = screen.getByTestId("aviso-modo-de-teste");
    expect(aviso).toHaveTextContent("Vendas SP");
    expect(aviso).toHaveTextContent("37 destinatários desta campanha vão falhar");
    expect(aviso).toHaveTextContent("Configurar acesso da IA");
    expect(screen.getByRole("link", { name: "Abrir Conexões" })).toHaveAttribute("href", "/app/connections");
  });

  it("o gerente lê o aviso com o pedido a quem administra, sem o link", () => {
    papel.atual = "manager";
    render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={37} />);

    const aviso = screen.getByTestId("aviso-modo-de-teste");
    expect(aviso).toHaveTextContent("37 destinatários desta campanha vão falhar");
    expect(aviso).toHaveTextContent("Peça a quem administra");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("um só destinatário fala no singular (a tela já cuida de plural no resto)", () => {
    render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={1} />);
    const aviso = screen.getByTestId("aviso-modo-de-teste");
    expect(aviso).toHaveTextContent("1 destinatário desta campanha vai falhar");
    expect(aviso).not.toHaveTextContent("{n}");
  });

  it("sem ninguém a perder, o aviso não existe", () => {
    render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={0} />);
    expect(screen.queryByTestId("aviso-modo-de-teste")).toBeNull();
  });
});
