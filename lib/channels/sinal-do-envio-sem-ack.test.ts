import { describe, expect, it } from "vitest";

import {
  JANELA_DO_SINAL_MS,
  PRAZO_DO_ACK_MS,
  envioConfirmado,
  envioSemAck,
  inicioDoEpisodio,
  medirEnvioSemAck,
  type EnvioNoSinal,
} from "./sinal-do-envio-sem-ack";

/**
 * O SINAL COMPARTILHADO (#5557 × #5358 × #5405).
 *
 * Aqui ficam as três regras que os dois detectores herdam, e cada uma já custou
 * um alarme errado em algum lugar:
 *
 *   - `ack 1` é confirmação do SERVIDOR, não do aparelho: contar "sent sem
 *     delivered" acusaria todo número com o celular do cliente desligado;
 *   - `sending` e `failed`/`send_timeout` continuam valendo (é o que o
 *     `recover-stuck-messages` marca) — trocar a régua não pode perder esses;
 *   - o episódio começa na última confirmação (ou na reconexão), então o
 *     passado não mantém o número "mudo" para sempre.
 */
const AGORA = new Date("2026-12-04T15:20:00-03:00").getTime();
const minutos = (n: number) => n * 60_000;
const em = (min: number) => new Date(AGORA - minutos(min)).toISOString();

function envio(parcial: Partial<EnvioNoSinal> = {}): EnvioNoSinal {
  return {
    status: "sent",
    ack: 0,
    created_at: em(30),
    error_code: null,
    ...parcial,
  };
}

describe("envioSemAck — o que conta como silêncio do transporte", () => {
  it("⭐ `sent` com ack 0 depois do prazo: é o caso da #5557", () => {
    expect(envioSemAck(envio(), { agoraMs: AGORA })).toBe(true);
  });

  it("`sent` com ack nulo é o mesmo silêncio", () => {
    expect(envioSemAck(envio({ ack: null }), { agoraMs: AGORA })).toBe(true);
  });

  it("⭐ ack 1 NÃO conta: o servidor confirmou, o aparelho pode estar desligado", () => {
    expect(envioConfirmado(envio({ ack: 1 }))).toBe(true);
    expect(envioSemAck(envio({ ack: 1 }), { agoraMs: AGORA })).toBe(false);
  });

  it("dentro do prazo ainda não é evidência — o ack pode chegar atrasado", () => {
    expect(envioSemAck(envio({ created_at: em(2) }), { agoraMs: AGORA })).toBe(false);
  });

  it("`sending` velho e `failed`/send_timeout contam; `failed` por outro motivo não", () => {
    expect(envioSemAck(envio({ status: "sending" }), { agoraMs: AGORA })).toBe(true);
    expect(
      envioSemAck(envio({ status: "failed", error_code: "send_timeout" }), { agoraMs: AGORA }),
    ).toBe(true);
    expect(
      envioSemAck(envio({ status: "failed", error_code: "invalid_number" }), { agoraMs: AGORA }),
    ).toBe(false);
  });
});

describe("medirEnvioSemAck — episódio limitado", () => {
  it("sem confirmação no período, conta todos os presos e devolve o mais antigo", () => {
    const sinal = medirEnvioSemAck(
      [envio({ created_at: em(20) }), envio({ created_at: em(40) }), envio({ created_at: em(10) })],
      { agoraMs: AGORA },
    );
    expect(sinal.enviosSemAck).toBe(3);
    expect(sinal.desdeEm).toBe(AGORA - minutos(40));
    expect(sinal.ultimaConfirmacaoEm).toBeNull();
  });

  it("⭐ confirmação no meio do período zera o que veio ANTES dela", () => {
    const sinal = medirEnvioSemAck(
      [
        envio({ created_at: em(50) }),
        envio({ created_at: em(40) }),
        envio({ ack: 2, created_at: em(15) }),
        envio({ created_at: em(10) }),
      ],
      { agoraMs: AGORA },
    );
    expect(sinal.ultimaConfirmacaoEm).toBe(AGORA - minutos(15));
    expect(sinal.enviosSemAck).toBe(1);
    expect(sinal.desdeEm).toBe(AGORA - minutos(10));
  });

  it("reconexão abre episódio novo, mesmo sem confirmação de entrega", () => {
    const sinal = medirEnvioSemAck([envio({ created_at: em(40) }), envio({ created_at: em(10) })], {
      agoraMs: AGORA,
      mudancaDeStatusEm: AGORA - minutos(20),
    });
    expect(sinal.enviosSemAck).toBe(1);
  });

  it("nada mais velho que a janela conta — a janela é o piso do episódio", () => {
    expect(
      inicioDoEpisodio({ agoraMs: AGORA, ultimaConfirmacaoEm: AGORA - JANELA_DO_SINAL_MS - minutos(5) }),
    ).toBe(AGORA - JANELA_DO_SINAL_MS);
    expect(
      medirEnvioSemAck([envio({ created_at: em(JANELA_DO_SINAL_MS / 60_000 + 5) })], {
        agoraMs: AGORA,
      }).enviosSemAck,
    ).toBe(0);
  });

  it("o prazo é o mesmo do `recover-stuck-messages`", () => {
    expect(PRAZO_DO_ACK_MS).toBe(5 * 60_000);
  });
});
