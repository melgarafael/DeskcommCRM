import { describe, expect, it } from "vitest";

import {
  CHAVE_DO_PRAZO_DA_RESTRICAO,
  prazoDaRestricao,
  restricaoQuePedeConfirmacao,
} from "@/lib/channels/restricao-na-reconexao";

/**
 * A régua que as TRÊS portas de religar a sessão consultam (#5892).
 *
 * Só o defeito de envio restrito (`envio_restrito_463` / `envio_restrito_475`)
 * pede confirmação; o resto — motivo de outro dono, `null`, número que não
 * recebe — segue sem perguntar nada. E `confirmou` é a única saída.
 */
describe("restricaoQuePedeConfirmacao", () => {
  it("⭐ timelock 463 sem confirmação pede confirmação, sem prazo conhecido", () => {
    expect(restricaoQuePedeConfirmacao("envio_restrito_463", { status: "WORKING", confirmou: false })).toEqual({
      codigo: "463",
      ate: null,
    });
  });

  it("capping 475 também pede — é a mesma família", () => {
    expect(restricaoQuePedeConfirmacao("envio_restrito_475", { status: "WORKING", confirmou: false })).toEqual({
      codigo: "475",
      ate: null,
    });
  });

  it("⭐ quem confirmou passa: confirmar_restrito é a única saída", () => {
    expect(restricaoQuePedeConfirmacao("envio_restrito_463", { status: "WORKING", confirmou: true })).toBeNull();
  });

  it("número limpo não pergunta nada", () => {
    expect(restricaoQuePedeConfirmacao(null, { status: "WORKING", confirmou: false })).toBeNull();
    expect(restricaoQuePedeConfirmacao(undefined, { status: "WORKING", confirmou: false })).toBeNull();
  });

  it("motivo de OUTRO dono não é desta régua", () => {
    expect(restricaoQuePedeConfirmacao("numero_nao_recebe_mensagens", { status: "WORKING", confirmou: false })).toBeNull();
    expect(
      restricaoQuePedeConfirmacao("connection_repair_required", { status: "WORKING", confirmou: false }),
    ).toBeNull();
  });

  it("código fora da forma vira `desconhecido` — nunca vaza texto do transporte para a tela", () => {
    expect(
      restricaoQuePedeConfirmacao("envio_restrito_463<script>", { status: "WORKING", confirmou: false })?.codigo,
    ).toBe("desconhecido");
  });

  it("⭐ sessão fora de WORKING não pergunta: o motivo velho não trava o novo pareamento", () => {
    // Ninguém limpa `envio_restrito_*` quando a sessão cai: o número restrito
    // desvinculado chega aqui como SCAN_QR_CODE/FAILED com o motivo antigo, e
    // parear de novo é a única saída dele. Mesma régua do selo da tela.
    for (const status of ["SCAN_QR_CODE", "FAILED", "STOPPED", "STARTING", null, undefined]) {
      expect(
        restricaoQuePedeConfirmacao("envio_restrito_463", { status, confirmou: false }),
      ).toBeNull();
    }
  });

  it("leva o prazo quando a linha o conhece", () => {
    const quando = "2026-12-20T18:00:00.000Z";
    expect(
      restricaoQuePedeConfirmacao("envio_restrito_463", {
        status: "WORKING",
        confirmou: false,
        metadata: { [CHAVE_DO_PRAZO_DA_RESTRICAO]: quando },
      }),
    ).toEqual({ codigo: "463", ate: quando });
  });
});

describe("prazoDaRestricao", () => {
  it("só aceita data em ISO: o valor vai para uma frase de tela", () => {
    expect(prazoDaRestricao({ [CHAVE_DO_PRAZO_DA_RESTRICAO]: "2026-12-20T18:00:00.000Z" })).toBe(
      "2026-12-20T18:00:00.000Z",
    );
    expect(prazoDaRestricao({ [CHAVE_DO_PRAZO_DA_RESTRICAO]: "semana que vem" })).toBeNull();
    expect(prazoDaRestricao({ [CHAVE_DO_PRAZO_DA_RESTRICAO]: 1734800000000 })).toBeNull();
    expect(prazoDaRestricao({ [CHAVE_DO_PRAZO_DA_RESTRICAO]: null })).toBeNull();
  });

  it("metadata ausente ou de outra forma é `null`, nunca `Invalid Date`", () => {
    expect(prazoDaRestricao(null)).toBeNull();
    expect(prazoDaRestricao(undefined)).toBeNull();
    expect(prazoDaRestricao([])).toBeNull();
    expect(prazoDaRestricao("2026-12-20")).toBeNull();
    expect(prazoDaRestricao({})).toBeNull();
  });
});
