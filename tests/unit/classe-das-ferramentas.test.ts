import { describe, expect, it, vi } from "vitest";

/**
 * TODA FERRAMENTA TEM CLASSE. A classe diz o que a chamada provoca de verdade (mandar mensagem mais
 * tarde, disparar regra, mudar o atendimento da IA) e é dela que sai o que um trabalhador pode ter.
 * Ferramenta nova sem classe reprova aqui.
 */
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

import { saiSemAprovacao } from "@/lib/agent-engine/agent/entrega-de-capacidade";
import { crmGetGuide } from "@/lib/mcp/guia";
import { desklabsGetManifest, desklabsGetReceipt } from "@/lib/mcp/protocolo/ferramentas";
import { allTools } from "@/lib/mcp/tools";
import { catalogEntry } from "@/lib/mcp/tools/catalog";
import {
  CLASSE_DAS_FERRAMENTAS,
  LEITURAS_DO_CRM_PARA_TRABALHADOR,
  type ClasseDaFerramenta,
} from "@/lib/mcp/tools/classe-das-ferramentas";
import { FERRAMENTAS_DO_TRABALHADOR } from "@/lib/trabalhadores/ferramentas";
import { PERFIS } from "@/lib/trabalhadores/perfis";

const manifesto = desklabsGetManifest("teste", {} as Parameters<typeof desklabsGetManifest>[1], () => []);
const doServidor = [crmGetGuide, manifesto, desklabsGetReceipt].map(({ name, category }) => ({ name, category }));
const TODAS = [...allTools, ...FERRAMENTAS_DO_TRABALHADOR, ...doServidor].map(({ name, category }) => ({ name, category }));

const classes = (nome: string): readonly ClasseDaFerramenta[] => CLASSE_DAS_FERRAMENTAS[nome] ?? [];
const LEITURA: readonly ClasseDaFerramenta[] = ["consulta", "consulta_externa", "gasta_credito"];
/** O que alcança alguém de fora, agora ou depois. */
const ALCANCA_ALGUEM: readonly ClasseDaFerramenta[] = [
  "fala_com_cliente", "saida_futura", "dispara_automacao", "sistema_externo", "muda_atendimento_da_ia", "mexe_em_dinheiro",
];

describe("classe das ferramentas", () => {
  it("controle: o conjunto varrido é o do servidor inteiro", () => {
    expect(TODAS.length).toBeGreaterThan(160);
    expect(new Set(TODAS.map((t) => t.name)).size).toBe(TODAS.length);
  });

  it("toda ferramenta tem classe", () => {
    expect(TODAS.filter((t) => classes(t.name).length === 0).map((t) => t.name)).toEqual([]);
  });

  it("nenhuma classe sobra de ferramenta que não existe mais", () => {
    const nomes = new Set(TODAS.map((t) => t.name));
    expect(Object.keys(CLASSE_DAS_FERRAMENTAS).filter((n) => !nomes.has(n))).toEqual([]);
  });

  it("leitura é consulta e escrita não é", () => {
    const erradas = TODAS.filter(({ name, category }) =>
      category === "read" ? !classes(name).every((c) => LEITURA.includes(c)) : classes(name).some((c) => c.startsWith("consulta")),
    );
    expect(erradas.map((t) => t.name)).toEqual([]);
  });

  it("o que já não espera aprovação no atendimento alcança alguém também aqui", () => {
    const semAprovacao = allTools.filter((t) => t.category !== "read" && saiSemAprovacao(t.name));
    expect(semAprovacao.length).toBeGreaterThan(5);
    const falha = semAprovacao.filter(
      ({ name }) => catalogEntry(name)?.risco !== "critico" && !classes(name).some((c) => ALCANCA_ALGUEM.includes(c)),
    );
    expect(falha.map((t) => t.name)).toEqual([]);
  });

  it("a execução de um trabalhador só recebe leitura do CRM que existe, sem sistema de fora", () => {
    const doCrm = new Map(allTools.map((t) => [t.name, t]));
    for (const nome of LEITURAS_DO_CRM_PARA_TRABALHADOR) {
      expect(doCrm.get(nome)?.category, nome).toBe("read");
      expect(doCrm.get(nome)?.requiresScope, nome).toBe("mcp:read");
      expect(classes(nome), nome).toContain("consulta");
    }
  });

  it("cobrar o cliente fala com ele, mexe em dinheiro e nunca vai a um trabalhador", () => {
    expect(classes("crm_solicitar_pagamento")).toEqual(expect.arrayContaining(["fala_com_cliente", "mexe_em_dinheiro"]));
    const doTrabalhador = new Set<string>([...LEITURAS_DO_CRM_PARA_TRABALHADOR, ...Object.values(PERFIS).flat(), ...FERRAMENTAS_DO_TRABALHADOR.map((f) => f.name)]);
    expect([...doTrabalhador].filter((nome) => classes(nome).some((c) => ALCANCA_ALGUEM.includes(c)))).toEqual([]);
    expect(doTrabalhador.has("crm_solicitar_pagamento")).toBe(false);
  });

  it("nenhuma ferramenta do módulo alcança alguém de fora", () => {
    const falha = FERRAMENTAS_DO_TRABALHADOR.filter(({ name }) => classes(name).some((c) => ALCANCA_ALGUEM.includes(c)));
    expect(falha.map((t) => t.name)).toEqual([]);
  });
});
