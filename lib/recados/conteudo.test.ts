// @vitest-environment node
/**
 * O formato de um recado e os limites do leitor (desenho: C3 e D).
 */
import { describe, expect, it } from "vitest";

import { lerRecado, lerRecados, type Recado } from "./conteudo";
import { TELA_DE_ATUALIZACAO } from "./destinos";
import { recadosVisiveis } from "./exibicao";

const base = {
  id: "um-recado",
  tipo: "aviso",
  gravidade: "normal",
  titulo: "Título",
  resumo: "Resumo",
  corpo: "Primeira linha.\nSegunda linha.",
  publicado_em: "2027-01-12T13:00:00Z",
  expira_em: "2027-02-12T13:00:00Z",
};

describe("um recado", () => {
  it("o aviso bem formado passa, e a ação ganha o destino", () => {
    const r = lerRecado({ ...base, acao: { rotulo: "Atualizar", url: TELA_DE_ATUALIZACAO } });
    expect(r?.acao).toEqual({ rotulo: "Atualizar", url: TELA_DE_ATUALIZACAO, destino: TELA_DE_ATUALIZACAO });
  });

  it("tipo desconhecido é descartado", () => {
    expect(lerRecado({ ...base, tipo: "marca_de_terceiro" })).toBeNull();
  });

  it("aviso sem gravidade, e oportunidade COM gravidade, são descartados", () => {
    const { gravidade: _g, ...semGravidade } = base;
    expect(lerRecado(semGravidade)).toBeNull();
    expect(lerRecado({ ...base, tipo: "oportunidade" })).toBeNull();
    expect(lerRecado({ ...semGravidade, tipo: "oportunidade" })?.tipo).toBe("oportunidade");
  });

  it("validade: obrigatória, depois da publicação e no máximo 90 dias", () => {
    const { expira_em: _e, ...semValidade } = base;
    expect(lerRecado(semValidade)).toBeNull();
    expect(lerRecado({ ...base, expira_em: base.publicado_em })).toBeNull();
    expect(lerRecado({ ...base, expira_em: "2027-04-12T13:00:00Z" })).not.toBeNull(); // 90 dias
    expect(lerRecado({ ...base, expira_em: "2027-04-12T13:00:01Z" })).toBeNull();
  });

  it("o campo `video` descarta o recado", () => {
    expect(lerRecado({ ...base, video: "https://www.youtube.com/watch?v=x" })).toBeNull();
  });

  it("texto puro: controle (exceto \\n), bidi e invisíveis são recusados; HTML continua texto", () => {
    expect(lerRecado({ ...base, titulo: "a\tb" })).toBeNull();
    expect(lerRecado({ ...base, resumo: "a\u202Eb" })).toBeNull();
    expect(lerRecado({ ...base, corpo: "a\u200Bb" })).toBeNull();
    expect(lerRecado({ ...base, corpo: "<script>alert(1)</script>" })?.corpo).toBe("<script>alert(1)</script>");
  });

  it("limites de tamanho", () => {
    expect(lerRecado({ ...base, titulo: "x".repeat(91) })).toBeNull();
    expect(lerRecado({ ...base, resumo: "x".repeat(201) })).toBeNull();
    expect(lerRecado({ ...base, corpo: "x".repeat(3001) })).toBeNull();
    expect(lerRecado({ ...base, acao: { rotulo: "x".repeat(41), url: TELA_DE_ATUALIZACAO } })).toBeNull();
  });

  it("ação fora da lista derruba o recado inteiro; oportunidade sem ação é aceita", () => {
    expect(lerRecado({ ...base, acao: { rotulo: "Ver", url: "https://exemplo.com.br/" } })).toBeNull();
    const { gravidade: _g, ...oportunidade } = { ...base, tipo: "oportunidade" };
    expect(lerRecado(oportunidade)).not.toBeNull();
    expect(lerRecado({ ...oportunidade, acao: { rotulo: "Ver", url: "https://www.parceiro.com.br/programa" } })).toBeNull();
  });

  it("um item ruim não derruba os outros", () => {
    const { recados, descartados } = lerRecados([base, { ...base, id: "x" }, { ...base, id: "outro-recado" }]);
    expect(recados.map((r) => r.id)).toEqual(["um-recado", "outro-recado"]);
    expect(descartados).toBe(1);
  });
});

function recado(id: string, tipo: "aviso" | "oportunidade", dia: number): Recado {
  const publicado_em = `2027-01-${String(dia).padStart(2, "0")}T12:00:00Z`;
  const campos = { id, titulo: "t", resumo: "r", corpo: "c", publicado_em, expira_em: "2027-03-01T00:00:00Z" };
  return tipo === "aviso" ? { ...campos, tipo, gravidade: "normal" } : { ...campos, tipo };
}

const AGORA = Date.parse("2027-01-20T00:00:00Z");
const tudo = { agora: AGORA, aviso: true, oportunidade: true, marcas: {} };

describe("limites do leitor", () => {
  it("4 oportunidades → as 3 mais recentes; 11 avisos → os 10 mais recentes", () => {
    const oportunidades = [1, 2, 3, 4].map((d) => recado(`op-${d}`, "oportunidade", d));
    const avisos = Array.from({ length: 11 }, (_, i) => recado(`av-${i + 1}`, "aviso", i + 1));
    const visiveis = recadosVisiveis([...oportunidades, ...avisos], tudo);
    expect(visiveis.filter((r) => r.tipo === "oportunidade").map((r) => r.id)).toEqual(["op-4", "op-3", "op-2"]);
    const ids = visiveis.filter((r) => r.tipo === "aviso").map((r) => r.id);
    expect(ids).toHaveLength(10);
    expect(ids).not.toContain("av-1");
  });

  it("agendado (publicado no futuro) e vencido não aparecem", () => {
    const futuro = { ...recado("futuro", "aviso", 1), publicado_em: "2027-01-21T00:00:00Z" };
    const vencido = { ...recado("vencido", "aviso", 1), expira_em: "2027-01-19T00:00:00Z" };
    expect(recadosVisiveis([futuro, vencido, recado("ok-ok", "aviso", 2)], tudo).map((r) => r.id)).toEqual(["ok-ok"]);
  });

  it("tipo desligado e recado dispensado não aparecem", () => {
    const lista = [recado("av-1", "aviso", 1), recado("op-1", "oportunidade", 2)];
    expect(recadosVisiveis(lista, { ...tudo, oportunidade: false }).map((r) => r.id)).toEqual(["av-1"]);
    expect(recadosVisiveis(lista, { ...tudo, marcas: { "av-1": "dispensado" } }).map((r) => r.id)).toEqual(["op-1"]);
  });
});
