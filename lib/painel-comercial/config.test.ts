import { describe, expect, it } from "vitest";

import {
  configDoSettings,
  configParaGravar,
  configPadrao,
  configSchema,
  problemasDaConfig,
  type ConfigDoPainel,
} from "./config";
import { empreendimentoDoLead, filaDoLead } from "./empreendimento";

const P_TABATINGA = "11111111-1111-4111-8111-111111111111";
const P_ALTUS = "22222222-2222-4222-8222-222222222222";

function config(filas: unknown[]): ConfigDoPainel {
  return configSchema.parse({ filas });
}

describe("configuração do painel comercial", () => {
  it("padrão VAZIO: sem campanhas, sem listas de origem, papel manager, sem filas", () => {
    const c = configPadrao();
    expect(c.campanhas_3c).toEqual([]);
    expect(c.origem).toEqual({ repescagem: [], teste: [] });
    expect(c.papel_minimo).toBe("manager");
    expect(c.filas).toEqual([]);
    expect(c.etapas.visita_agendada).toEqual(["Visita Agendada"]);
  });

  it("settings malformado não lança: vira o padrão; `enabled` não entra na configuração", () => {
    expect(configDoSettings(null)).toEqual(configPadrao());
    expect(configDoSettings({ painel_comercial: { filas: "x" } })).toEqual(configPadrao());
    expect(configDoSettings({ painel_comercial: { enabled: true, papel_minimo: "agent" } }).papel_minimo).toBe("agent");
  });

  it("acusa funil em duas filas, membro repetido e Safira em duas filas", () => {
    const c = config([
      { id: "a", nome: "A", empreendimentos: [{ pipeline_id: P_TABATINGA }], incluir_tag_safira: true,
        membros: [{ id: "p1", nome: "X", ordem: 0 }, { id: "p1", nome: "Y", ordem: 1 }] },
      { id: "b", nome: "B", empreendimentos: [{ pipeline_id: P_TABATINGA }], incluir_tag_safira: true },
    ]);
    const codigos = problemasDaConfig(c).map((p) => p.codigo);
    expect(codigos).toContain("funil_em_duas_filas");
    expect(codigos).toContain("membro_repetido");
    expect(codigos).toContain("safira_em_duas_filas");
  });

  it("o servidor decide peso (travado em 1), início do ciclo e o marco de retorno", () => {
    const agora = new Date("2026-12-14T12:00:00Z");
    const gravada = config([
      { id: "a", nome: "A", ciclo_desde: "2026-12-01T00:00:00.000Z",
        membros: [{ id: "p1", nome: "X", ordem: 0, ausente_ate: "2026-12-20T00:00:00.000Z" }] },
    ]);
    const enviada = config([
      { id: "a", nome: "A", ciclo_desde: null,
        membros: [{ id: "p1", nome: "X", ordem: 0, peso: 3, ausente_ate: null }] },
      { id: "nova", nome: "Nova" },
    ]);
    const final = configParaGravar(enviada, gravada, agora);
    expect(final.filas[0]!.ciclo_desde).toBe("2026-12-01T00:00:00.000Z");
    expect(final.filas[0]!.membros[0]!.peso).toBe(1);
    // A ausência ainda valia e a tela a apagou: o retorno é agora.
    expect(final.filas[0]!.membros[0]!.voltou_em).toBe(agora.toISOString());
    expect(final.filas[1]!.ciclo_desde).toBe(agora.toISOString());
  });

  it("pessoa nova numa fila que já existe entra igualada (marco de retorno = agora); numa fila nova, não", () => {
    const agora = new Date("2026-12-14T12:00:00Z");
    const gravada = config([
      { id: "a", nome: "A", ciclo_desde: "2026-12-01T00:00:00.000Z", membros: [{ id: "p1", nome: "X", ordem: 0 }] },
    ]);
    const enviada = config([
      { id: "a", nome: "A", membros: [{ id: "p1", nome: "X", ordem: 0 }, { id: "p2", nome: "Y", ordem: 1 }] },
      { id: "b", nome: "B", membros: [{ id: "p3", nome: "Z", ordem: 0 }] },
    ]);
    const final = configParaGravar(enviada, gravada, agora);
    expect(final.filas[0]!.membros.map((m) => m.voltou_em)).toEqual([null, agora.toISOString()]);
    expect(final.filas[1]!.membros[0]!.voltou_em).toBeNull();
  });
});

describe("empreendimento do lead", () => {
  const filas = config([
    { id: "tab", nome: "Tabatinga + Safira", empreendimentos: [{ pipeline_id: P_TABATINGA }], incluir_tag_safira: true },
    { id: "alt", nome: "Altus", empreendimentos: [{ pipeline_id: P_ALTUS }] },
  ]).filas;

  it("é o funil do lead", () => {
    expect(empreendimentoDoLead({ pipeline_id: P_ALTUS, tags: [] })).toEqual({ tipo: "funil", pipeline_id: P_ALTUS });
    expect(filaDoLead({ pipeline_id: P_ALTUS, tags: null }, filas)?.id).toBe("alt");
  });

  it("a etiqueta safira-base-antiga conta como Safira, onde quer que o lead esteja", () => {
    expect(empreendimentoDoLead({ pipeline_id: P_TABATINGA, tags: ["Safira-Base-Antiga"] })).toEqual({ tipo: "safira_base_antiga" });
    expect(filaDoLead({ pipeline_id: P_ALTUS, tags: ["safira-base-antiga"] }, filas)?.id).toBe("tab");
  });

  it("sem fila para o empreendimento = null", () => {
    expect(filaDoLead({ pipeline_id: "33333333-3333-4333-8333-333333333333", tags: [] }, filas)).toBeNull();
    expect(filaDoLead({ pipeline_id: P_ALTUS, tags: ["safira-base-antiga"] }, filas.slice(1))).toBeNull();
  });
});
