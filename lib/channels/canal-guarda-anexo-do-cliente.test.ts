import { describe, expect, it } from "vitest";

import { PROVIDERS_DE_MENSAGEM, canalGuardaAnexoDoCliente } from "./capabilities";

// Canal por canal. O datafy é o que reprova quem trocar a regra pela presença de
// `fetchInboundMedia`: é telefone e não implementa o método.
const ESPERADO: Record<(typeof PROVIDERS_DE_MENSAGEM)[number], boolean> = {
  waha: true,
  meta_cloud: true,
  zernio: true,
  datafy: true,
  twilio: true,
  zernio_social: true,
  telegram: false,
  webchat: false,
};

describe("canalGuardaAnexoDoCliente", () => {
  it.each(Object.entries(ESPERADO))("%s → %s", (provider, guarda) => {
    expect(canalGuardaAnexoDoCliente(provider)).toBe(guarda);
  });

  it("todo canal de mensagem está decidido na tabela", () => {
    expect(Object.keys(ESPERADO).sort()).toEqual([...PROVIDERS_DE_MENSAGEM].sort());
  });

  it("provider desconhecido ou ausente não guarda", () => {
    expect(canalGuardaAnexoDoCliente("voz_qualquer")).toBe(false);
    expect(canalGuardaAnexoDoCliente(null)).toBe(false);
  });
});
