import { describe, expect, it } from "vitest";

import { ferramentasSugeridas, MODELOS_DE_AGENTE, modeloPorId } from "./modelos-de-agente";

const CHAVES_DE_PADRAO = [
  "handoff_tool_enabled",
  "proposal_ai_draft_enabled",
  "cases_enabled",
  "voz_enabled",
];

describe("modelos de agente", () => {
  it("têm id único, instruções e só interruptores conhecidos", () => {
    const ids = MODELOS_DE_AGENTE.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of MODELOS_DE_AGENTE) {
      expect(m.instrucoes.trim().length).toBeGreaterThan(50);
      expect(m.instrucoes.length).toBeLessThan(20_000);
      for (const chave of Object.keys(m.padroes)) expect(CHAVES_DE_PADRAO).toContain(chave);
    }
  });

  it("nenhum modelo menciona escrita nem liga voz", () => {
    for (const m of MODELOS_DE_AGENTE) {
      expect(m.padroes.voz_enabled).not.toBe(true);
      expect(JSON.stringify(m)).not.toMatch(/escrita/i);
    }
  });

  it("modeloPorId recusa id desconhecido", () => {
    expect(modeloPorId("responder-eventos")?.nome).toBe("Eventos");
    expect(modeloPorId("nao-existe")).toBeNull();
    expect(modeloPorId(undefined)).toBeNull();
  });

  it("pré-marca só ferramentas existentes que batem com a dica, sem acento", () => {
    const nomes = ["buscar_produtos", "Histórico_Pedidos", "cancelar_assinatura"];
    expect(ferramentasSugeridas(nomes, ["produto", "historico"])).toEqual([
      "buscar_produtos",
      "Histórico_Pedidos",
    ]);
    expect(ferramentasSugeridas(nomes, [])).toEqual([]);
  });
});
