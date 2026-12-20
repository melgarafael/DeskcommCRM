/**
 * Como uma CAMPANHA fala por cada canal (migration 0710). A pergunta é se o
 * canal manda texto livre FORA da janela de 24 horas — campanha fala com quem
 * não escreveu —, não se ele "aceita texto".
 */
import { describe, expect, it } from "vitest";

import {
  CANAL_DE_CAMPANHA_EMAIL,
  CHANNEL_PROVIDER_TWILIO,
  canalTemRiscoDeBanimento,
  modoDeCampanhaDoCanal,
} from "./capabilities";

describe("modoDeCampanhaDoCanal", () => {
  it("QR manda texto livre; oficial direto e parceiro mandam modelo aprovado", () => {
    expect(modoDeCampanhaDoCanal("waha")).toBe("text");
    expect(modoDeCampanhaDoCanal("meta_cloud")).toBe("template");
    expect(modoDeCampanhaDoCanal("zernio")).toBe("template");
  });

  it("o chat da OLX não faz campanha: só existe na thread que o comprador abriu", () => {
    expect(modoDeCampanhaDoCanal("olx")).toBeNull();
  });

  it("e-mail é MODO de campanha: assunto + corpo, sem número (#3441)", () => {
    // O canal de e-mail não é `channel_sessions`: quem o nomeia é a constante,
    // porque o modo continua saindo da capability do canal.
    expect(modoDeCampanhaDoCanal(CANAL_DE_CAMPANHA_EMAIL)).toBe("email");
  });

  it("rede social não faz campanha; provider desconhecido não derruba a tela", () => {
    expect(modoDeCampanhaDoCanal("zernio_social")).toBeNull();
    expect(modoDeCampanhaDoCanal("um_provider_do_futuro")).toBeNull();
    expect(modoDeCampanhaDoCanal(null)).toBeNull();
  });

  it("o bot (#3440) escreve livre na conversa e mesmo assim não faz campanha", () => {
    expect(modoDeCampanhaDoCanal("telegram")).toBeNull();
  });

  it("o SMS (#4415) também escreve livre e não faz campanha: decisão do dono no doc 366", () => {
    expect(modoDeCampanhaDoCanal(CHANNEL_PROVIDER_TWILIO)).toBeNull();
  });
});

describe("canalTemRiscoDeBanimento", () => {
  it("só o QR liga aquecimento e teto anti-ban; desconhecido erra para o lado lento", () => {
    expect(canalTemRiscoDeBanimento("waha")).toBe(true);
    expect(canalTemRiscoDeBanimento("meta_cloud")).toBe(false);
    expect(canalTemRiscoDeBanimento("zernio")).toBe(false);
    expect(canalTemRiscoDeBanimento("um_provider_do_futuro")).toBe(true);
  });
});
