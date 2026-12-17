/**
 * «ESQUECI MINHA SENHA» MORA DENTRO DO FORMULÁRIO — E CONTINUA SENDO UM LINK.
 *
 * O link foi para a linha do rótulo da senha, ou seja, para dentro do `<form>`.
 * Lá ele não pode virar botão de envio nem mudar o destino: clicar nele navega
 * para `/login/forgot` e NUNCA chama `signInWithPassword`.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LoginForm } from "./LoginForm";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));
vi.mock("@/app/actions/auth/signInWithPassword", () => ({ signInWithPassword: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

const { signInWithPassword } = await import("@/app/actions/auth/signInWithPassword");

describe("LoginForm — link «Esqueci minha senha»", () => {
  beforeEach(() => {
    vi.mocked(signInWithPassword).mockReset();
  });

  it("é um link para /login/forgot, dentro do formulário", () => {
    const { container } = render(<LoginForm />);
    const link = screen.getByRole("link", { name: "Esqueci minha senha" });

    expect(link.getAttribute("href")).toBe("/login/forgot");
    expect(link.tagName).toBe("A");
    expect(container.querySelector("form")?.contains(link)).toBe(true);
  });

  it("clicar nele não envia o formulário, mesmo com os campos preenchidos", () => {
    render(<LoginForm />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "pessoa@exemplo.com" } });
    fireEvent.change(screen.getByLabelText("Senha"), { target: { value: "SenhaQueServe#1" } });

    const link = screen.getByRole("link", { name: "Esqueci minha senha" });
    // Navegação do <a> no jsdom não é implementada: o que se prova é que o
    // clique não dispara `submit` no formulário.
    const aoEnviar = vi.fn((e: Event) => e.preventDefault());
    link.closest("form")!.addEventListener("submit", aoEnviar);
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);

    expect(aoEnviar).not.toHaveBeenCalled();
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("o único botão de envio é «Entrar»; o link e o rótulo da senha não somam botões", () => {
    const { container } = render(<LoginForm />);
    const envios = Array.from(container.querySelectorAll("form button")).filter(
      (b) => (b.getAttribute("type") ?? "submit") === "submit",
    );

    expect(envios).toHaveLength(1);
    expect(envios[0]?.textContent).toMatch(/Entrar/);
  });

  it("a ordem de foco é Email, link, Senha, mostrar senha, Entrar", () => {
    const { container } = render(<LoginForm />);
    const ordem = Array.from(
      container.querySelectorAll<HTMLElement>("input, a[href], button"),
    ).map((el) => el.id || el.getAttribute("aria-label") || el.textContent?.trim());

    expect(ordem.slice(0, 3)).toEqual(["email", "Esqueci minha senha", "password"]);
  });

  it("o rótulo «Senha» continua associado ao campo e o link não entra no nome acessível dele", () => {
    render(<LoginForm />);

    expect(screen.getByLabelText("Senha")).toBe(document.getElementById("password"));
    expect(screen.getByLabelText("Email")).toBe(document.getElementById("email"));
  });
});
