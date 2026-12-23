import { describe, expect, it } from "vitest";
import { camposMapeaveisDoHtml, mapearCampoDoHtml } from "./mapear-campos";

describe("mapear campos de um HTML", () => {
  it("encontra marcadores do designer e variáveis, sem duplicar as que estão nos marcadores", () => {
    expect(camposMapeaveisDoHtml('<span data-field="cliente">{{client.name}}</span><b>{{lead.valor}}</b>')).toEqual([
      { chave: "cliente", tipo: "marcador", variavel: "client.name" },
      { chave: "lead.valor", tipo: "variavel", variavel: "lead.valor" },
    ]);
  });
  it("preenche todos os marcadores repetidos e permite reler o vínculo após salvar", () => {
    const html = '<span data-field="cliente"></span><p data-field="cliente"></p>';
    const campo = camposMapeaveisDoHtml(html)[0]!;
    const mapeado = mapearCampoDoHtml(html, campo, "client.company_or_name");
    expect(mapeado.match(/\{\{client.company_or_name\}\}/g)).toHaveLength(2);
    expect(camposMapeaveisDoHtml(mapeado)).toEqual([{ ...campo, variavel: "client.company_or_name" }]);
  });
  it("preserva estilo, classes, imagens e unidades em volta da variável", () => {
    const html = '<style>.valor{color:red}</style><img src="data:image/png;base64,YQ=="><span class="valor changed" data-field="consumo">{{consumo}} kWh</span>';
    const mapeado = mapearCampoDoHtml(html, camposMapeaveisDoHtml(html)[0]!, "lead.consumo_kwh");
    expect(mapeado).toContain("{{lead.consumo_kwh}} kWh");
    expect(mapeado).toContain('class="valor changed"');
    expect(mapeado).toContain("data:image/png;base64,YQ==");
  });
  it("também vincula um HTML que usa só placeholders, inclusive atributos", () => {
    const html = '<p title="{{nome}}">{{nome}}</p>';
    const campo = camposMapeaveisDoHtml(html)[0]!;
    expect(mapearCampoDoHtml(html, campo, "client.name")).toBe('<p title="{{client.name}}">{{client.name}}</p>');
  });
  it("recusa variável inválida e HTML profundamente aninhado", () => {
    const campo = { chave: "nome", tipo: "variavel", variavel: "nome" } as const;
    expect(() => mapearCampoDoHtml("{{nome}}", campo, 'x"><script>')).toThrow();
    expect(() => mapearCampoDoHtml("{{nome}}", campo, "x.__proto__")).toThrow();
    expect(() => camposMapeaveisDoHtml("<div>".repeat(150))).toThrow("aninhamento");
  });
});
