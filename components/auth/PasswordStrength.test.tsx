import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MINIMO_DA_SENHA, senhaForteSchema } from "@/lib/auth/schemas";

import { PasswordStrength } from "./PasswordStrength";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));

const senhaCom = (tamanho: number) => "Vk7#qzRw2!mXp9@dLt".slice(0, tamanho);

describe("PasswordStrength", () => {
  it("mostra o mesmo mínimo que a validação exige", () => {
    render(<PasswordStrength password="" />);
    expect(screen.getByText(`${MINIMO_DA_SENHA} ou mais caracteres`)).toBeInTheDocument();
  });

  it("não chama de forte a senha que o formulário recusa por tamanho", () => {
    const curta = senhaCom(MINIMO_DA_SENHA - 1);
    expect(senhaForteSchema.safeParse(curta).success).toBe(false);
    render(<PasswordStrength password={curta} />);
    expect(screen.getByTestId("password-strength-label")).toHaveTextContent("Boa");
  });

  it("chama de forte a senha que atinge o mínimo e tem letra, número e símbolo", () => {
    const suficiente = senhaCom(MINIMO_DA_SENHA);
    expect(senhaForteSchema.safeParse(suficiente).success).toBe(true);
    render(<PasswordStrength password={suficiente} />);
    expect(screen.getByTestId("password-strength-label")).toHaveTextContent("Forte");
  });
});
