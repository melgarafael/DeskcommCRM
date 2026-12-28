import { describe, expect, it } from "vitest";

import { confirmedRuntime } from "@/tests/helpers/runtime-confirmation";

import {
  MENSAGEM_IDENTIDADE_NAO_CONFIRMADA,
  MENSAGEM_JA_NA_MAIS_RECENTE,
  MENSAGEM_PERSONALIZADA,
  MENSAGEM_SEM_VERSAO_NOVA,
  avaliarElegibilidade,
  codigoRegistradoNaEspera,
  motivoDaRecusa,
  type VersaoDoServidor,
} from "./pedido-de-atualizacao";

const AGORA = new Date("2026-12-20T06:00:00.000Z");
const visto = AGORA.toISOString();

const legado = (parcial: Partial<VersaoDoServidor> = {}): VersaoDoServidor => ({
  current_version: "1.0.0",
  latest_version: "1.1.0",
  runtime_confirmation: null,
  agent_last_seen_at: visto,
  compare_failed: false,
  ...parcial,
});

function recusaDe(v: VersaoDoServidor, exige = true, alvo?: string) {
  const r = avaliarElegibilidade(v, { exigeVersaoNova: exige, alvo, now: AGORA });
  if (r.elegivel) throw new Error("devia recusar");
  return r.recusa;
}

describe("avaliarElegibilidade — as regras da rota manual, em um lugar só", () => {
  it("servidor legado com versão nova: elegível, com current e latest", () => {
    const r = avaliarElegibilidade(legado(), { exigeVersaoNova: true, now: AGORA });
    expect(r).toMatchObject({ elegivel: true, current: "1.0.0", latest: "1.1.0" });
  });

  it("identidade confirmada com versão posterior: elegível, current vem da identidade", () => {
    const r = avaliarElegibilidade(
      legado({ runtime_confirmation: confirmedRuntime("1.0.0", visto), current_version: "x" }),
      { exigeVersaoNova: true, now: AGORA },
    );
    expect(r).toMatchObject({ elegivel: true, current: "1.0.0" });
  });

  it("instalação personalizada: permanente, com a frase da rota manual", () => {
    expect(
      recusaDe(legado({ runtime_confirmation: confirmedRuntime("1.0.0", visto, true) })),
    ).toEqual({
      codigo: "personalizada",
      natureza: "permanente",
      mensagem: MENSAGEM_PERSONALIZADA,
    });
  });

  it("personalizada recusa MESMO na volta/força (exigeVersaoNova=false)", () => {
    expect(
      recusaDe(legado({ runtime_confirmation: confirmedRuntime("1.0.0", visto, true) }), false)
        .codigo,
    ).toBe("personalizada");
  });

  it("identidade não confirmada: transitória", () => {
    expect(recusaDe(legado({ runtime_confirmation: { schema: 1, services: [] } }))).toEqual({
      codigo: "identidade_nao_confirmada",
      natureza: "transitoria",
      mensagem: MENSAGEM_IDENTIDADE_NAO_CONFIRMADA,
    });
  });

  it("a comparação falhou: transitória, mesma frase de 'sem versão nova'", () => {
    expect(recusaDe(legado({ compare_failed: true }))).toEqual({
      codigo: "comparacao_falhou",
      natureza: "transitoria",
      mensagem: MENSAGEM_SEM_VERSAO_NOVA,
    });
  });

  it("identidade confirmada sem release posterior: permanente", () => {
    expect(
      recusaDe(
        legado({
          runtime_confirmation: confirmedRuntime("1.1.0", visto),
          latest_version: "1.1.0",
        }),
      ),
    ).toEqual({
      codigo: "sem_versao_nova",
      natureza: "permanente",
      mensagem: MENSAGEM_SEM_VERSAO_NOVA,
    });
  });

  it("legado com latest igual ao instalado, ou vazio: 'já está na mais recente'", () => {
    for (const parcial of [{ latest_version: "1.0.0" }, { latest_version: "" }]) {
      expect(recusaDe(legado(parcial))).toEqual({
        codigo: "ja_instalada",
        natureza: "permanente",
        mensagem: MENSAGEM_JA_NA_MAIS_RECENTE,
      });
    }
  });

  it("a volta e a força (exigeVersaoNova=false) atravessam 'sem versão nova' e 'já instalada'", () => {
    const r = avaliarElegibilidade(legado({ latest_version: "1.0.0", compare_failed: true }), {
      exigeVersaoNova: false,
      now: AGORA,
    });
    expect(r.elegivel).toBe(true);
  });

  it("`alvo` explícito substitui o latest do servidor (a versão TRAVADA do agendamento)", () => {
    // Última release 1.2.0, agendamento travado em 1.0.0 = o que já está instalado.
    expect(recusaDe(legado({ latest_version: "1.2.0" }), true, "1.0.0").codigo).toBe(
      "ja_instalada",
    );
    expect(
      avaliarElegibilidade(legado({ latest_version: "1.2.0" }), {
        exigeVersaoNova: true,
        alvo: "1.1.0",
        now: AGORA,
      }).elegivel,
    ).toBe(true);
  });

  it("a ordem das recusas é a da rota manual: personalizada antes de identidade e de versão", () => {
    const r = legado({
      runtime_confirmation: confirmedRuntime("1.0.0", visto, true),
      latest_version: "1.0.0",
      compare_failed: true,
    });
    expect(recusaDe(r).codigo).toBe("personalizada");
  });
});

describe("motivoDaRecusa", () => {
  it.each([
    ["personalizada", "customized"],
    ["identidade_nao_confirmada", "identity_unconfirmed"],
    ["comparacao_falhou", "compare_failed"],
    ["sem_versao_nova", "already_installed"],
    ["ja_instalada", "already_installed"],
  ] as const)("%s → %s", (codigo, motivo) => {
    expect(motivoDaRecusa({ codigo, natureza: "permanente", mensagem: "" })).toBe(motivo);
  });
});

describe("codigoRegistradoNaEspera", () => {
  it("lê o código depois do prefixo do agente", () => {
    expect(codigoRegistradoNaEspera("Aguardando: fora_da_janela")).toBe("fora_da_janela");
    expect(codigoRegistradoNaEspera("Aguardando:  atividade_recente ")).toBe("atividade_recente");
  });
  it("vazio para qualquer outra coisa", () => {
    expect(codigoRegistradoNaEspera("")).toBe("");
    expect(codigoRegistradoNaEspera(null)).toBe("");
    expect(codigoRegistradoNaEspera("backup ok")).toBe("");
  });
});
