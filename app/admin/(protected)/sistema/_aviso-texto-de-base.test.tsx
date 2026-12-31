import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AvisoTextoDeBase } from "./_aviso-texto-de-base";

describe("AvisoTextoDeBase (#7034)", () => {
  it("avisa quando o texto de base é o padrão anterior à v1.22.0 e aponta o guia", () => {
    render(<AvisoTextoDeBase situacao="padrao_antigo" idioma="pt-BR" />);

    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.getByText("Texto de base anterior à v1.22.0 em uso")).toBeTruthy();
    expect(screen.getByText(/docs\/runbooks\/trocar-texto-de-base-antigo\.md/)).toBeTruthy();
  });

  it("avisa quando o texto de base difere da versão instalada e aponta o guia", () => {
    render(<AvisoTextoDeBase situacao="diferente" idioma="pt-BR" />);

    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.getByText("Texto de base diferente do padrão desta versão")).toBeTruthy();
    expect(screen.getByText(/docs\/runbooks\/trocar-texto-de-base-antigo\.md/)).toBeTruthy();
  });

  it("não renderiza ruído quando igual, ausente ou não lido (null)", () => {
    for (const situacao of ["igual", "ausente", null] as const) {
      const { container } = render(<AvisoTextoDeBase situacao={situacao} idioma="pt-BR" />);
      expect(container.firstChild).toBeNull();
    }
  });
});
