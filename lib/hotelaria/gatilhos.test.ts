import { describe, expect, it } from "vitest";

import {
  DIAS_DA_ESTADIA_MAX,
  DIAS_DA_ESTADIA_MIN,
  GATILHO_DA_ESTADIA,
  GATILHOS_DA_HOTELARIA,
  GATILHOS_DE_STATUS,
  chaveDoAvisoDaEstadia,
  configDaEstadia,
  dataDaAncora,
  statusDaVarredura,
} from "@/lib/hotelaria/gatilhos";
import { EVENTO_DO_STATUS } from "@/lib/hotelaria/transicao";
import {
  ENTIDADE_ESPERADA_POR_GATILHO,
  createAutomationRuleSchema,
  updateAutomationRuleSchema,
} from "@/lib/schemas/webhooks";

const FRASE = "Escolha se conta da chegada ou da saída e quantos dias (de -30 a 30).";
const ACOES = [{ type: "add_tag", config: { tags: ["hospede"], destino: "contato" } }];

describe("configDaEstadia", () => {
  it("aceita âncora conhecida e dias inteiros na faixa, inclusive negativos", () => {
    expect(configDaEstadia({ ancora: "chegada", dias: -1 })).toEqual({ ancora: "chegada", dias: -1 });
    expect(configDaEstadia({ ancora: "saida", dias: 0 })).toEqual({ ancora: "saida", dias: 0 });
    expect(configDaEstadia({ ancora: "saida", dias: DIAS_DA_ESTADIA_MAX })).not.toBeNull();
    expect(configDaEstadia({ ancora: "chegada", dias: DIAS_DA_ESTADIA_MIN })).not.toBeNull();
  });

  it("recusa fora da faixa, fração, texto e âncora desconhecida", () => {
    expect(configDaEstadia({ ancora: "chegada", dias: 31 })).toBeNull();
    expect(configDaEstadia({ ancora: "chegada", dias: -31 })).toBeNull();
    expect(configDaEstadia({ ancora: "chegada", dias: 1.5 })).toBeNull();
    expect(configDaEstadia({ ancora: "chegada", dias: "1" })).toBeNull();
    expect(configDaEstadia({ ancora: "meio", dias: 1 })).toBeNull();
    expect(configDaEstadia({ dias: 1 })).toBeNull();
    expect(configDaEstadia(null)).toBeNull();
    expect(configDaEstadia([])).toBeNull();
  });
});

describe("o schema das regras", () => {
  it("recusa hotelaria.data_da_estadia sem configuração, com a frase exata", () => {
    const r = createAutomationRuleSchema.safeParse({
      name: "Véspera da chegada",
      trigger_event: GATILHO_DA_ESTADIA,
      actions: ACOES,
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain(FRASE);
  });

  it("recusa configuração torta e aceita a certa", () => {
    const torta = createAutomationRuleSchema.safeParse({
      name: "x",
      trigger_event: GATILHO_DA_ESTADIA,
      actions: ACOES,
      trigger_config: { ancora: "chegada", dias: 31 },
    });
    expect(torta.success).toBe(false);
    const certa = createAutomationRuleSchema.safeParse({
      name: "x",
      trigger_event: GATILHO_DA_ESTADIA,
      actions: ACOES,
      trigger_config: { ancora: "chegada", dias: -1 },
    });
    expect(certa.success).toBe(true);
  });

  it("o PATCH que troca para o gatilho da estadia sem configuração é recusado", () => {
    const r = updateAutomationRuleSchema.safeParse({ trigger_event: GATILHO_DA_ESTADIA });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain(FRASE);
    expect(updateAutomationRuleSchema.safeParse({ name: "só o nome" }).success).toBe(true);
  });

  it("os gatilhos por status não pedem configuração", () => {
    for (const gatilho of GATILHOS_DE_STATUS) {
      const r = createAutomationRuleSchema.safeParse({ name: "x", trigger_event: gatilho, actions: ACOES });
      expect(r.success, gatilho).toBe(true);
    }
  });

  it("os sete são gatilhos do motor com a entidade contato", () => {
    for (const gatilho of GATILHOS_DA_HOTELARIA) {
      expect(ENTIDADE_ESPERADA_POR_GATILHO[gatilho as keyof typeof ENTIDADE_ESPERADA_POR_GATILHO], gatilho).toBe(
        "contact",
      );
    }
  });

  it("todo evento que a ingestão emite é um gatilho de status (e vice-versa)", () => {
    const emitidos = new Set([...Object.values(EVENTO_DO_STATUS).filter(Boolean), "hotelaria.datas_alteradas"]);
    expect([...emitidos].sort()).toEqual([...GATILHOS_DE_STATUS].sort());
  });
});

describe("a conta do dia", () => {
  it("D-1 da chegada procura quem chega amanhã; D+1 da saída procura quem saiu ontem", () => {
    expect(dataDaAncora("2026-12-19", -1)).toBe("2026-12-20");
    expect(dataDaAncora("2026-12-24", 1)).toBe("2026-12-23");
    expect(dataDaAncora("2026-12-31", -1)).toBe("2027-01-01");
    expect(dataDaAncora("lixo", 1)).toBe("");
  });

  it("a finalizada só entra depois da saída", () => {
    expect(statusDaVarredura({ ancora: "chegada", dias: -1 })).toEqual(["confirmada", "hospedada"]);
    expect(statusDaVarredura({ ancora: "saida", dias: 0 })).toEqual(["confirmada", "hospedada"]);
    expect(statusDaVarredura({ ancora: "saida", dias: 1 })).toEqual(["confirmada", "hospedada", "finalizada"]);
  });

  it("a trava muda quando a data da âncora muda", () => {
    expect(chaveDoAvisoDaEstadia("r", "x", "2026-12-20")).not.toBe(chaveDoAvisoDaEstadia("r", "x", "2026-12-21"));
  });
});
