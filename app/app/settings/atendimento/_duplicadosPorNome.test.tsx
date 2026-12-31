import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DuplicadosPorNome } from "./_duplicadosPorNome";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/actions/settings/definirDuplicadosPorNome", () => ({
  definirDuplicadosPorNome: vi.fn(async () => ({ ok: true })),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

describe("DuplicadosPorNome — rótulo do documento por país (#7546)", () => {
  it("usa NIF em Portugal nos dois textos sem mencionar CPF", () => {
    render(<DuplicadosPorNome ligada={false} idioma="pt-BR" podeMudar pais="PT" />);
    expect(screen.getByText(/Nunca aparece o par com NIF diferente em cada ficha/)).toBeInTheDocument();
    expect(screen.getByText(/telefone, e-mail e NIF\./)).toBeInTheDocument();
    expect(screen.queryByText(/CPF/)).not.toBeInTheDocument();
  });

  it("usa РНОКПП na Ucrânia nos dois textos sem mencionar CPF", () => {
    render(<DuplicadosPorNome ligada={false} idioma="pt-BR" podeMudar pais="UA" />);
    expect(screen.getByText(/Nunca aparece o par com РНОКПП diferente em cada ficha/)).toBeInTheDocument();
    expect(screen.getByText(/telefone, e-mail e РНОКПП\./)).toBeInTheDocument();
    expect(screen.queryByText(/CPF/)).not.toBeInTheDocument();
  });

  it("mantém CPF no Brasil quando país é nulo", () => {
    render(<DuplicadosPorNome ligada={false} idioma="pt-BR" podeMudar pais={null} />);
    expect(screen.getByText(/Nunca aparece o par com CPF diferente em cada ficha/)).toBeInTheDocument();
    expect(screen.getByText(/telefone, e-mail e CPF\./)).toBeInTheDocument();
  });
});
