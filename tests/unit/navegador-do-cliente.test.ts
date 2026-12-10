/**
 * Validação do cabeçalho `user-agent` capturado no clique (#5391, fatia 4b).
 *
 * Régua do contrato:
 *  - só ASCII imprimível (`0x20` a `0x7E`);
 *  - de 1 a 512 caracteres depois do `trim`;
 *  - fora disso devolve `null` (descarta, nunca corta).
 */
import { describe, expect, it } from "vitest";

import {
  TAMANHO_MAXIMO_DO_NAVEGADOR,
  navegadorDoCliente,
  normalizarNavegadorDoCliente,
} from "@/lib/http/navegador-do-cliente";

describe("normalizarNavegadorDoCliente", () => {
  it("aceita User-Agent ASCII imprimível válido e apara espaços nas pontas", () => {
    const ua = "NavegadorSintetico/1.0 (Teste; Linux x86_64) Engine/537.36";
    expect(normalizarNavegadorDoCliente(ua)).toBe(ua);
    expect(normalizarNavegadorDoCliente(`   ${ua}   `)).toBe(ua);
  });

  it("aceita 1, 511 e 512 caracteres (com e sem espaços nas pontas) e os limites 0x20..0x7E", () => {
    expect(normalizarNavegadorDoCliente("A")).toBe("A");
    expect(normalizarNavegadorDoCliente("! ~")).toBe("! ~");
    const tam511 = "a".repeat(TAMANHO_MAXIMO_DO_NAVEGADOR - 1);
    expect(normalizarNavegadorDoCliente(tam511)).toBe(tam511);
    expect(normalizarNavegadorDoCliente(`  ${tam511}  `)).toBe(tam511);
    const tam512 = "a".repeat(TAMANHO_MAXIMO_DO_NAVEGADOR);
    expect(normalizarNavegadorDoCliente(tam512)).toBe(tam512);
    expect(normalizarNavegadorDoCliente(`  ${tam512}  `)).toBe(tam512);
  });

  it("com 513 caracteres (com e sem espaços nas pontas) devolve null — nunca corta", () => {
    const acima = "a".repeat(TAMANHO_MAXIMO_DO_NAVEGADOR + 1);
    expect(normalizarNavegadorDoCliente(acima)).toBeNull();
    expect(normalizarNavegadorDoCliente(`  ${acima}  `)).toBeNull();
  });

  it("vazio, só espaços ou não-string devolve null", () => {
    expect(normalizarNavegadorDoCliente("")).toBeNull();
    expect(normalizarNavegadorDoCliente("     ")).toBeNull();
    expect(normalizarNavegadorDoCliente(null)).toBeNull();
    expect(normalizarNavegadorDoCliente(undefined)).toBeNull();
    expect(normalizarNavegadorDoCliente(123)).toBeNull();
  });

  it("rejeita caracteres de controle (0x00..0x1F e 0x7F) no meio ou nas pontas", () => {
    expect(normalizarNavegadorDoCliente("Nav/1.0\x00extra")).toBeNull();
    expect(normalizarNavegadorDoCliente("Nav/1.0\nX-Injected: 1")).toBeNull();
    expect(normalizarNavegadorDoCliente("\r\nNav/1.0")).toBeNull();
    expect(normalizarNavegadorDoCliente("Nav/1.0\r\n")).toBeNull();
    expect(normalizarNavegadorDoCliente("Nav/1.0\tMobile")).toBeNull();
    expect(normalizarNavegadorDoCliente("\tNav/1.0")).toBeNull();
    expect(normalizarNavegadorDoCliente("Nav/1.0\x1F")).toBeNull();
    expect(normalizarNavegadorDoCliente("Nav/1.0\x7F")).toBeNull();
  });

  it("rejeita caracteres fora do ASCII (acentos, NBSP, UTF-8 lido como latin1 'CafÃ©', emoji)", () => {
    expect(normalizarNavegadorDoCliente("Nav/1.0 (São Paulo)")).toBeNull();
    expect(normalizarNavegadorDoCliente("\u00A0Nav/1.0")).toBeNull();
    expect(normalizarNavegadorDoCliente("Nav/1.0 \u00A0")).toBeNull();
    expect(normalizarNavegadorDoCliente("Nav/1.0 CafÃ©")).toBeNull();
    expect(normalizarNavegadorDoCliente("Nav/1.0 🚀")).toBeNull();
  });
});

describe("navegadorDoCliente", () => {
  it("lê o cabeçalho user-agent de Headers e aplica a mesma validação", () => {
    expect(
      navegadorDoCliente(new Headers({ "user-agent": "  NavegadorSintetico/2.0 (Teste)  " })),
    ).toBe("NavegadorSintetico/2.0 (Teste)");
    expect(navegadorDoCliente(new Headers())).toBeNull();
    expect(
      navegadorDoCliente(
        new Headers({ "user-agent": "x".repeat(TAMANHO_MAXIMO_DO_NAVEGADOR + 1) }),
      ),
    ).toBeNull();
  });
});
