import { describe, expect, it } from "vitest";

import { configSchema } from "./config";
import { agregarDisparos, marcadorNoNome, SEM_ONDA } from "./disparos";
import {
  agregarFunil,
  agregarOrigem,
  categoriaDaOrigem,
  GRUPO_SAFIRA,
  numerosDoTopo,
  rankingDeCorretores,
  recortar,
  SEM_CORRETOR,
  visitasDoPeriodo,
  type Base,
  type LeadDoPainel,
} from "./funil";

const F1 = "f1";
// As listas da Macro vêm da configuração (o padrão do schema é vazio).
const config = configSchema.parse({
  origem: { repescagem: ["cv-lista-3c-arielle", "cv-ataque-0912", "safira-base-antiga"], teste: ["webchat"] },
});
const janela = { inicio: new Date("2026-12-01T03:00:00Z"), fim: new Date("2026-12-15T03:00:00Z") };
const agora = new Date("2026-12-14T12:00:00Z");

function lead(over: Partial<LeadDoPainel> & { id: string }): LeadDoPainel {
  return {
    pipeline_id: F1,
    stage_id: "e1",
    status: "open",
    tags: [],
    source: "meta-ads",
    lost_reason: null,
    lost_from_stage_id: null,
    created_at: "2026-12-05T12:00:00Z",
    closed_at: null,
    stage_changed_at: "2026-12-14T00:00:00Z",
    campos: {},
    ...over,
  };
}

const base: Base = {
  funis: [{ id: F1, nome: "Tabatinga", posicao: 0 }],
  etapas: [
    { id: "e1", pipeline_id: F1, nome: "Novo", posicao: 0, is_won: false, is_lost: false },
    { id: "e2", pipeline_id: F1, nome: "Visita Agendada", posicao: 1, is_won: false, is_lost: false },
    { id: "e3", pipeline_id: F1, nome: "Visita Realizada", posicao: 2, is_won: false, is_lost: false },
    { id: "ep", pipeline_id: F1, nome: "Perdido", posicao: 3, is_won: false, is_lost: true },
  ],
  leads: [
    lead({ id: "a", stage_id: "e2", stage_changed_at: "2026-12-14T06:00:00Z", campos: { cluster_origem: "investidor", corretor_nome: "Corretor 1" } }),
    lead({ id: "b", stage_id: "e3", stage_changed_at: "2026-12-12T00:00:00Z" }),
    lead({ id: "c", stage_id: "e1", stage_changed_at: "2026-12-01T00:00:00Z", source: "cv-lista-3c-arielle-2" }),
    lead({ id: "d", stage_id: "ep", status: "lost", lost_reason: "Sem interesse", lost_from_stage_id: "e2", closed_at: "2026-12-10T00:00:00Z" }),
    lead({ id: "m", stage_id: "ep", status: "lost", lost_reason: "moved_to_another_pipeline", closed_at: "2026-12-10T00:00:00Z" }),
    lead({ id: "s", stage_id: "e1", tags: ["safira-base-antiga"], source: null, created_at: "2026-11-01T00:00:00Z" }),
    lead({ id: "w", source: "webchat" }),
  ],
  entradas: [
    { lead_id: "a", stage_id: "e1", em: "2026-12-05T12:00:00Z", por: "u1" },
    { lead_id: "b", stage_id: "e1", em: "2026-12-05T12:00:00Z", por: "u1" },
    { lead_id: "d", stage_id: "e1", em: "2026-12-05T12:00:00Z", por: "u1" },
    { lead_id: "a", stage_id: "e2", em: "2026-12-14T06:00:00Z", por: "u1" },
    { lead_id: "b", stage_id: "e2", em: "2026-12-08T00:00:00Z", por: "u2" },
    { lead_id: "b", stage_id: "e3", em: "2026-12-12T00:00:00Z", por: "u2" },
    { lead_id: "w", stage_id: "e2", em: "2026-12-06T00:00:00Z", por: "u1" },
    // fora do período: não conta
    { lead_id: "c", stage_id: "e2", em: "2026-11-20T00:00:00Z", por: "u1" },
    // o lead que saiu por troca de funil não conta em nada
    { lead_id: "m", stage_id: "e1", em: "2026-12-05T12:00:00Z", por: "u1" },
    { lead_id: "m", stage_id: "e2", em: "2026-12-06T12:00:00Z", por: "u1" },
  ],
  atribuicoes: [
    { lead_id: "a", em: "2026-12-13T00:00:00Z", corretor: "Corretor 1" },
    // depois da visita: não leva a visita antiga
    { lead_id: "a", em: "2026-12-14T07:00:00Z", corretor: "Corretor 2" },
    { lead_id: "b", em: "2026-12-13T00:00:00Z", corretor: "Corretor 2" },
  ],
};

const todos = { empreendimento: "todos", fonte: "todas" as const };

describe("origem do lead", () => {
  it("teste > etiqueta Safira > lista de repescagem (igual ou prefixo) > tráfego", () => {
    expect(categoriaDaOrigem({ source: "WebChat", tags: ["safira-base-antiga"] }, config.origem)).toBe("teste");
    expect(categoriaDaOrigem({ source: null, tags: ["safira-base-antiga"] }, config.origem)).toBe("repescagem");
    expect(categoriaDaOrigem({ source: "cv-ataque-0912", tags: [] }, config.origem)).toBe("repescagem");
    expect(categoriaDaOrigem({ source: "meta-ads", tags: [] }, config.origem)).toBe("trafego");
  });

  it("o recorte tira os leads de teste e os que saíram por troca de funil, e aplica os filtros", () => {
    expect(recortar(base, config, todos, janela).leads.map((l) => l.id)).not.toContain("w");
    expect(recortar(base, config, todos, janela).leads.map((l) => l.id)).not.toContain("m");
    expect(recortar(base, config, todos, janela).entradas.map((e) => e.lead_id)).not.toContain("m");
    expect(recortar(base, config, { empreendimento: "todos", fonte: "repescagem" }, janela).leads.map((l) => l.id).sort()).toEqual(["c", "s"]);
    expect(recortar(base, config, { empreendimento: GRUPO_SAFIRA, fonte: "todas" }, janela).leads.map((l) => l.id)).toEqual(["s"]);
  });
});

describe("funil por empreendimento", () => {
  const recorte = recortar(base, config, todos, janela);
  const [safira, tabatinga] = agregarFunil(base, recorte, janela, agora);

  it("a Safira (etiqueta) vira um empreendimento à parte", () => {
    expect(safira!.id).toBe(GRUPO_SAFIRA);
    expect(safira!.abertos).toBe(1);
    expect(tabatinga!.id).toBe(F1);
  });

  it("atuais, entradas no período e conversão entre etapas vizinhas", () => {
    const [novo, agendada, realizada, perdido] = tabatinga!.etapas;
    expect(novo).toMatchObject({ atuais: 1, entradas: 3, conversao: null });
    expect(agendada).toMatchObject({ atuais: 1, entradas: 2, conversao: 2 / 3 });
    expect(realizada).toMatchObject({ atuais: 1, entradas: 1, conversao: 1 / 2 });
    // a migração de funil não conta como perdido nem fica na etapa
    expect(perdido).toMatchObject({ atuais: 1, conversao: null });
  });

  it("tempo parado: mediana e faixas dos abertos", () => {
    // abertos: a (0,25d), b (2,5d), c (13,5d)
    expect(tabatinga!.parado.mediana_dias).toBeCloseTo(2.5);
    expect(tabatinga!.parado.faixas.map((f) => f.total)).toEqual([1, 1, 0, 1]);
  });

  it("perdidos por motivo, sem a migração entre funis", () => {
    expect(tabatinga!.perdidos).toEqual([{ motivo: "Sem interesse", total: 1 }]);
    expect(tabatinga!.perdidos_por_etapa).toEqual([{ etapa: "Visita Agendada", total: 1 }]);
  });
});

describe("visitas, origem e ranking", () => {
  const recorte = recortar(base, config, todos, janela);
  const visitas = visitasDoPeriodo(recorte, config);

  it("visitas do período pelas etapas configuradas (lead de teste fora)", () => {
    expect(visitas.map((v) => `${v.papel}:${v.lead.id}`).sort()).toEqual([
      "visita_agendada:a",
      "visita_agendada:b",
      "visita_realizada:b",
    ]);
    expect(numerosDoTopo(recorte, visitas, janela)).toEqual({
      leads_trafego: 3,
      leads_repescagem: 1,
      visitas_agendadas: 2,
      visitas_realizadas: 1,
    });
  });

  it("campo sem nenhum dado = aguardando dado", () => {
    const origem = agregarOrigem(recorte, visitas, janela);
    const campo = (c: string) => origem.campos.find((q) => q.campo === c)!;
    expect(campo("utm_campaign").com_dado).toBe(false);
    expect(campo("cluster_origem").com_dado).toBe(true);
    expect(campo("cluster_origem").linhas[0]).toEqual({ valor: "investidor", leads_novos: 1, visitas_agendadas: 1, visitas_realizadas: 0 });
  });

  it("ranking de corretores pelo log da roleta vigente na data da visita", () => {
    expect(rankingDeCorretores(visitas, base.atribuicoes)).toEqual([
      { nome: SEM_CORRETOR, visitas_agendadas: 1, visitas_realizadas: 1 },
      { nome: "Corretor 1", visitas_agendadas: 1, visitas_realizadas: 0 },
    ]);
  });
});

describe("disparos", () => {
  it("régua e onda saem do nome da campanha pelo prefixo configurado", () => {
    expect(marcadorNoNome("Macro regua-reativacao onda-2", "regua-")).toBe("reativacao");
    expect(marcadorNoNome("Macro sem marcador", "onda-")).toBeNull();
  });

  it("soma por régua/onda e taxa de resposta; vazio sem divisão por zero", () => {
    const r = agregarDisparos(
      [
        { campanha_id: "1", nome: "regua-reativacao onda-1", enviados: 10, entregues: 9, lidos: 5, respondidos: 2 },
        { campanha_id: "2", nome: "regua-reativacao", enviados: 10, entregues: 10, lidos: 4, respondidos: 3 },
      ],
      config.disparos,
    );
    expect(r).toMatchObject({ enviados: 20, entregues: 19, lidos: 9, respondidos: 5, taxa_de_resposta: 0.25 });
    expect(r.por_regua).toHaveLength(1);
    expect(r.por_onda.map((o) => o.valor).sort()).toEqual(["1", SEM_ONDA].sort());
    expect(agregarDisparos([], config.disparos).taxa_de_resposta).toBeNull();
  });
});
