import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { autenticarEntrega, HEADER_SEGREDO_DA_HOTELARIA } from "@/lib/hotelaria/autenticacao";
import { HEADER_ASSINATURA_DE_ENTRADA } from "@/lib/webhooks/assinatura";

const SEGREDO = "segredo-da-pousada-do-farol-0123456789";
const CORPO = JSON.stringify({ id: "R-1", status: "confirmed" });

function assinatura(corpo: string, segredo: string): string {
  return createHmac("sha256", segredo).update(corpo).digest("hex");
}

describe("autenticarEntrega", () => {
  it("assinatura HMAC certa → true", () => {
    const h = new Headers({ [HEADER_ASSINATURA_DE_ENTRADA]: assinatura(CORPO, SEGREDO) });
    expect(autenticarEntrega(CORPO, h, SEGREDO)).toBe(true);
  });

  it("assinatura de outro corpo → false", () => {
    const h = new Headers({ [HEADER_ASSINATURA_DE_ENTRADA]: assinatura(`${CORPO} `, SEGREDO) });
    expect(autenticarEntrega(CORPO, h, SEGREDO)).toBe(false);
  });

  it("segredo no cabeçalho certo → true", () => {
    const h = new Headers({ [HEADER_SEGREDO_DA_HOTELARIA]: SEGREDO });
    expect(autenticarEntrega(CORPO, h, SEGREDO)).toBe(true);
  });

  it("segredo com 1 caractere a menos → false, sem lançar por comprimento", () => {
    const h = new Headers({ [HEADER_SEGREDO_DA_HOTELARIA]: SEGREDO.slice(0, -1) });
    expect(() => autenticarEntrega(CORPO, h, SEGREDO)).not.toThrow();
    expect(autenticarEntrega(CORPO, h, SEGREDO)).toBe(false);
  });

  it("nenhum cabeçalho → false", () => {
    expect(autenticarEntrega(CORPO, new Headers(), SEGREDO)).toBe(false);
  });

  it("segredo da propriedade vazio nunca autentica (nem com cabeçalho vazio)", () => {
    const h = new Headers({ [HEADER_SEGREDO_DA_HOTELARIA]: "" });
    expect(autenticarEntrega(CORPO, h, "")).toBe(false);
  });
});
