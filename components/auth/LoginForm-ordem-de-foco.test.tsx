/**
 * A ORDEM DE FOCO DO LOGIN É CONTRATO DOS MANTENEDORES.
 *
 * `tests/e2e/auth.spec.ts` fixa o Tab: #email → #password → «Mostrar senha» →
 * botão de envio. Por isso «Esqueci minha senha» NÃO mora no formulário: ele
 * fica no rodapé da página (`app/(public)/login/page.tsx`), depois do «Entrar»,
 * e a presença dele lá é provada em `tests/unit/fachada-em-duas-colunas.test.tsx`.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LoginForm } from "./LoginForm";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));
vi.mock("@/app/actions/auth/signInWithPassword", () => ({ signInWithPassword: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

describe("LoginForm — ordem de foco", () => {
  it("a ordem de foco é Email, Senha, Mostrar senha, Entrar", () => {
    const { container } = render(<LoginForm />);
    const ordem = Array.from(container.querySelectorAll<HTMLElement>("input, a[href], button")).map(
      (el) => el.id || el.textContent?.trim(),
    );

    expect(ordem).toEqual(["email", "password", "Mostrar senha", "Entrar"]);
  });

  it("o formulário não tem link nenhum entre os campos: «Esqueci minha senha» fica fora dele", () => {
    const { container } = render(<LoginForm />);

    expect(container.querySelectorAll("a")).toHaveLength(0);
    expect(screen.queryByRole("link", { name: "Esqueci minha senha" })).toBeNull();
  });

  it("o único botão de envio é «Entrar»", () => {
    const { container } = render(<LoginForm />);
    const envios = Array.from(container.querySelectorAll("form button")).filter(
      (b) => (b.getAttribute("type") ?? "submit") === "submit",
    );

    expect(envios).toHaveLength(1);
    expect(envios[0]?.textContent).toMatch(/Entrar/);
  });

  it("os rótulos continuam associados aos campos", () => {
    render(<LoginForm />);

    expect(screen.getByLabelText("Senha")).toBe(document.getElementById("password"));
    expect(screen.getByLabelText("Email")).toBe(document.getElementById("email"));
  });
});
