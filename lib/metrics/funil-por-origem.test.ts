/**
 * Prova de `montarFunilPorOrigem` (gap G7): a conta que só sai certa quando
 * cada regra do cabeçalho está viva.
 *
 * Regra 1 (família): `meta_ads` → formulário; `whatsapp`/`whatsapp_agenda` →
 * conversa; qualquer outro valor do vocabulário aberto → `outro` (não some).
 * Regra 2 (não inventa estado): lead sem `classificacao_inicial_status` fica
 * FORA da taxa de qualificação, não no denominador — a taxa só existe quando
 * há quem foi classificado.
 * Regra 3 (agendamento é slug de etapa): quem está hoje em `agendado` ou
 * `agendamento-solicitado` conta; quem fechou conta no desfecho, não.
 * Regra 4 (taxa sem amostra não sai): família sem classificados devolve
 * `null`, nunca 0.
 */
import { describe, expect, it } from "vitest";

import {
  familiaDoLead,
  montarFunilPorOrigem,
  vereditoDeQualificacao,
  type LeadDoFunil,
} from "./funil-por-origem";

const lead = (partial: Partial<LeadDoFunil>): LeadDoFunil => ({
  source: "whatsapp",
  status: "open",
  classificacao: null,
  etapa_slug: "novo",
  ...partial,
});

describe("familiaDoLead", () => {
  it("formulário do anúncio é a família 'formulario'", () => {
    expect(familiaDoLead(lead({ source: "meta_ads" }))).toBe("formulario");
  });

  it("conversa de WhatsApp (inclusive a agenda do celular) é a família 'whatsapp'", () => {
    expect(familiaDoLead(lead({ source: "whatsapp" }))).toBe("whatsapp");
    expect(familiaDoLead(lead({ source: "whatsapp_agenda" }))).toBe("whatsapp");
  });

  it("qualquer outra origem do vocabulário aberto é 'outro' — nada some do relatório", () => {
    for (const source of ["site", "manual", "instagram", "google_ads"]) {
      expect(familiaDoLead(lead({ source }))).toBe("outro");
    }
  });
});

describe("vereditoDeQualificacao", () => {
  it("'desqualificado' é desqualificação; qualquer outro valor presente é qualificação", () => {
    expect(vereditoDeQualificacao("desqualificado")).toBe("desqualificado");
    expect(vereditoDeQualificacao("revisao_humana")).toBe("qualificado");
    expect(vereditoDeQualificacao("A")).toBe("qualificado");
    expect(vereditoDeQualificacao("nao_avaliado")).toBe("qualificado");
  });

  it("ausência é ausência — o lead nunca foi classificado", () => {
    expect(vereditoDeQualificacao(null)).toBe("nao_classificado");
  });
});

describe("montarFunilPorOrigem", () => {
  it("separa as famílias e mantém o total somando tudo", () => {
    const rel = montarFunilPorOrigem([
      lead({ source: "meta_ads" }),
      lead({ source: "meta_ads", status: "won" }),
      lead({ source: "whatsapp" }),
      lead({ source: "manual" }),
    ]);
    expect(rel.familias.map((f) => f.origem)).toEqual(["formulario", "whatsapp", "outro"]);
    expect(rel.familias[0]).toMatchObject({ total: 2, ganhos: 1 });
    expect(rel.familias[1]).toMatchObject({ total: 1 });
    expect(rel.familias[2]).toMatchObject({ total: 1 });
    expect(rel.total).toMatchObject({ total: 4, ganhos: 1 });
  });

  it("a taxa de qualificação só existe para quem passou pelo scoring", () => {
    // 3 formulários, 2 classificados, 1 desqualificado → taxa 2/3.
    const rel = montarFunilPorOrigem([
      lead({ source: "meta_ads", classificacao: "A" }),
      lead({ source: "meta_ads", classificacao: "desqualificado" }),
      lead({ source: "meta_ads", classificacao: "B" }),
      // WhatsApp não tem scoring: fora da taxa, mas dentro do próprio total.
      lead({ source: "whatsapp" }),
    ]);
    const form = rel.familias[0];
    expect(form.total).toBe(3);
    expect(form.qualificados).toBe(2);
    expect(form.desqualificados).toBe(1);
    expect(form.taxa_qualificada).toBeCloseTo(2 / 3, 5);
    const whats = rel.familias[1];
    expect(whats.total).toBe(1);
    expect(whats.qualificados).toBe(0);
    expect(whats.desqualificados).toBe(0);
    expect(whats.taxa_qualificada).toBeNull();
  });

  it("família sem nenhum classificado devolve taxa nula, nunca zero", () => {
    const rel = montarFunilPorOrigem([lead({ source: "whatsapp" })]);
    expect(rel.familias[1].taxa_qualificada).toBeNull();
    expect(rel.familias[1].total).toBe(1);
  });

  it("agendado é quem está HOJE numa etapa de agendamento, e fechou conta no desfecho", () => {
    const rel = montarFunilPorOrigem([
      lead({ source: "whatsapp", etapa_slug: "agendado" }),
      lead({ source: "whatsapp", etapa_slug: "agendamento-solicitado" }),
      lead({ source: "whatsapp", etapa_slug: "fechado-ganho", status: "won" }),
      lead({ source: "whatsapp", etapa_slug: "novo" }),
    ]);
    const whats = rel.familias[1];
    // Ganho fechado saiu da etapa de agendamento: conta no desfecho, não nela.
    expect(whats.agendados).toBe(2);
    expect(whats.ganhos).toBe(1);
    expect(whats.abertos).toBe(3);
  });

  it("o conjunto de slugs de agendamento é parametrizável (funil sem a etapa)", () => {
    const rel = montarFunilPorOrigem([lead({ source: "whatsapp", etapa_slug: "agendado" })], []);
    expect(rel.familias[1].agendados).toBe(0);
  });

  it("perdas e abertos saem do status, e 'total' casa com a soma das famílias", () => {
    const rel = montarFunilPorOrigem([
      lead({ source: "meta_ads", status: "lost" }),
      lead({ source: "meta_ads", status: "won" }),
      lead({ source: "whatsapp", status: "lost" }),
      lead({ source: "whatsapp" }),
    ]);
    expect(rel.total).toMatchObject({ ganhos: 1, perdidos: 2, abertos: 1, total: 4 });
    const soma = rel.familias.reduce((acc, f) => acc + f.total, 0);
    expect(soma).toBe(rel.total.total);
  });

  it("vazio: três famílias zeradas, taxa nula, sem amostra nenhuma", () => {
    const rel = montarFunilPorOrigem([]);
    expect(rel.total.total).toBe(0);
    expect(rel.total.taxa_qualificada).toBeNull();
    for (const f of rel.familias) {
      expect(f.total).toBe(0);
      expect(f.taxa_qualificada).toBeNull();
    }
  });
});
