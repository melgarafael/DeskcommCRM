// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { configuracaoPadrao } from "@/lib/cadencias/exemplos";
import { AbaConfiguracoes } from "./AbaConfiguracoes";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
afterEach(cleanup);

const tela = (fuso: string) => {
  const onMudar = vi.fn();
  render(
    <AbaConfiguracoes
      configuracao={{ ...configuracaoPadrao(), fuso }}
      somenteLeitura={false}
      onMudar={onMudar}
    />,
  );
  return { onMudar, campo: screen.getByLabelText("Fuso horário") as HTMLSelectElement };
};

it("o fuso é escolhido numa lista", () => {
  const { onMudar, campo } = tela("America/Sao_Paulo");
  expect(campo.tagName).toBe("SELECT");
  fireEvent.change(campo, { target: { value: "Europe/Kyiv" } });
  expect(onMudar).toHaveBeenCalledWith(expect.objectContaining({ fuso: "Europe/Kyiv" }));
});

it("fuso já gravado fora da lista continua escolhido, e não vira outro em silêncio", () => {
  expect(tela("Asia/Tokyo").campo.value).toBe("Asia/Tokyo");
});
