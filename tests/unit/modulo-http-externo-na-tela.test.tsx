/**
 * #2486 — o módulo opcional `http_externo` aparece na tela de módulos
 * (/admin/sistema → "Módulos por empresa"), em português e em espanhol, para
 * ligar por empresa. O interruptor da instalação continua sendo o teto.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({ idioma: "pt-BR" as "pt-BR" | "es" }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => (estado.idioma === "pt-BR" ? texto : (DICIONARIO[texto]?.es ?? texto)),
}));
vi.mock("@/app/actions/settings/updateModuloDaEmpresa", () => ({
  updateModuloDaEmpresa: vi.fn(),
}));

import { FormularioDeModulosPorEmpresa } from "@/app/admin/(protected)/sistema/_modulos-por-empresa";
import { MODULOS_NA_TELA } from "@/app/admin/(protected)/sistema/_form";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import { MODULOS_POR_EMPRESA } from "@/lib/instalacao/modulos";
import { resolverModulosDaEmpresa } from "@/lib/instalacao/modulos-por-empresa";

const ORG = "11111111-1111-4111-8111-111111111111";
const EMPRESAS = [{ id: ORG, nome: "Empresa teste", ativa: true }];

afterEach(cleanup);

function abrirNaEmpresa(idioma: "pt-BR" | "es") {
  estado.idioma = idioma;
  render(
    <FormularioDeModulosPorEmpresa
      empresas={EMPRESAS}
      empresaId={ORG}
      modulos={resolverModulosDaEmpresa(["http_externo"], [])}
    />,
  );
  return screen.getByTestId("modulo-da-empresa-http_externo");
}

describe("tela de módulos — http_externo por empresa (#2486)", () => {
  it("está na camada por empresa e tem interruptor em português", () => {
    expect(MODULOS_POR_EMPRESA).toContain("http_externo");

    const linha = abrirNaEmpresa("pt-BR");
    expect(within(linha).getByText("Ferramentas externas HTTP")).toBeTruthy();
    expect(within(linha).getByRole("combobox")).toBeTruthy();
  });

  it("em espanhol mostra o rótulo traduzido, e o dicionário cobre os textos da linha", () => {
    const linha = abrirNaEmpresa("es");
    expect(within(linha).getByText("Herramientas externas HTTP")).toBeTruthy();

    const tela = MODULOS_NA_TELA.find((m) => m.modulo === "http_externo");
    expect(tela).toBeDefined();
    expect(DICIONARIO[tela!.rotulo]?.es).toBeTruthy();
    expect(DICIONARIO[tela!.descricao]?.es).toBeTruthy();
    expect(tela!.foraDoMenu && DICIONARIO[tela!.foraDoMenu]?.es).toBeTruthy();
  });
});
