import { expect, it } from "vitest";
import { planoMapaSchema } from "../mapa/edicao-ia";
import { bibliotecaStudio, blocoInicial, blocoStudioSchema } from "./blocos";

const legado = { tipo: "google_ads", periodo: 30 };

it("preserva o Google Ads de mapas antigos sem oferecê-lo nos menus ou nas propostas da IA", () => {
  expect(blocoStudioSchema.parse(legado)).toEqual(legado);
  expect(bibliotecaStudio.map((item) => item.tipo)).not.toContain("google_ads");
  for (const operacao of [
    { tipo: "criar", ref: "novo_a", label: "Campanha" },
    { tipo: "editar", id: "a" },
  ]) {
    expect(planoMapaSchema.safeParse({ operacoes: [{ ...operacao, bloco: legado }] }).success).toBe(
      false,
    );
  }
});

it("aceita os quatro blocos disponíveis no menu e na proposta de criação da IA", () => {
  expect(bibliotecaStudio.map((item) => item.tipo)).toEqual([
    "indicadores",
    "oportunidades",
    "meta_ads",
    "plano",
  ]);
  for (const item of bibliotecaStudio) {
    const bloco = blocoInicial(item.tipo);
    const criar = { tipo: "criar", ref: "novo_b", label: item.nome, bloco };
    expect(planoMapaSchema.parse({ operacoes: [criar] }).operacoes).toEqual([criar]);
  }
});
