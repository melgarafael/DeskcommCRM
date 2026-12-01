import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

import { EscolherModelo } from "./EscolherModelo";
import { MODELOS_DE_AGENTE } from "@/lib/ai/agents/modelos-de-agente";

describe("EscolherModelo", () => {
  it("oferece cada modelo e o em branco, cada um com o seu link", () => {
    render(<EscolherModelo />);
    for (const m of MODELOS_DE_AGENTE) {
      expect(screen.getByTestId(`modelo-${m.id}`).getAttribute("href")).toBe(
        `/app/ai/agents/new?modelo=${m.id}`,
      );
    }
    expect(screen.getByTestId("modelo-em-branco")).toBeTruthy();
  });
});
