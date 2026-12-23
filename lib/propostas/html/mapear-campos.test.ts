import { describe, expect, it } from "vitest";
import { camposMapeaveisDoHtml, mapearCampoDoHtml } from "./mapear-campos";

describe("mapear campos de um HTML", () => {
  it("encontra marcadores do designer e variáveis, sem duplicar as que estão nos marcadores", () => {
    expect(
      camposMapeaveisDoHtml(
        '<span data-field="cliente">{{client.name}}</span><b>{{lead.valor}}</b>',
      ),
    ).toEqual([
      { chave: "cliente", tipo: "marcador", variavel: "client.name" },
      { chave: "lead.valor", tipo: "variavel", variavel: "lead.valor" },
    ]);
  });
  it("preenche todos os marcadores repetidos e permite reler o vínculo após salvar", () => {
    const html = '<span data-field="cliente"></span><p data-field="cliente"></p>';
    const campo = camposMapeaveisDoHtml(html)[0]!;
    const mapeado = mapearCampoDoHtml(html, campo, "client.company_or_name");
    expect(mapeado.match(/\{\{client.company_or_name\}\}/g)).toHaveLength(2);
    expect(camposMapeaveisDoHtml(mapeado)).toEqual([
      { ...campo, variavel: "client.company_or_name" },
    ]);
  });
  it("preserva estilo, classes, imagens e unidades em volta da variável", () => {
    const html =
      '<style>.valor{color:red}</style><img src="data:image/png;base64,YQ=="><span class="valor changed" data-field="consumo">{{consumo}} kWh</span>';
    const mapeado = mapearCampoDoHtml(html, camposMapeaveisDoHtml(html)[0]!, "lead.consumo_kwh");
    expect(mapeado).toContain("{{lead.consumo_kwh}} kWh");
    expect(mapeado).toContain('class="valor changed"');
    expect(mapeado).toContain("data:image/png;base64,YQ==");
  });
  it("também vincula um HTML que usa só placeholders, inclusive atributos", () => {
    const html = '<p title="{{nome}}">{{nome}}</p>';
    const campo = camposMapeaveisDoHtml(html)[0]!;
    expect(mapearCampoDoHtml(html, campo, "client.name")).toBe(
      '<p title="{{client.name}}">{{client.name}}</p>',
    );
  });
  it("mantém independentes um marcador e um placeholder solto que usam a mesma variável", () => {
    const html =
      '<p data-field="cliente">{{client.name}}</p><p title="{{client.name}}">{{client.name}}</p>';
    const campos = camposMapeaveisDoHtml(html);
    expect(campos).toEqual([
      { chave: "cliente", tipo: "marcador", variavel: "client.name" },
      { chave: "client.name", tipo: "variavel", variavel: "client.name" },
    ]);
    const mapeado = mapearCampoDoHtml(html, campos[1]!, "lead.titulo");
    expect(mapeado).toContain('<p data-field="cliente">{{client.name}}</p>');
    expect(mapeado).toContain('<p title="{{lead.titulo}}">{{lead.titulo}}</p>');
  });
  it("mostra um marcador repetido com vínculos divergentes como pendente e unifica a escolha", () => {
    const html =
      '<p data-field="cliente">{{client.name}}</p><p data-field="cliente">{{lead.titulo}}</p>';
    const campo = camposMapeaveisDoHtml(html)[0]!;
    expect(campo.variavel).toBeNull();
    expect(camposMapeaveisDoHtml(mapearCampoDoHtml(html, campo, "client.name"))).toEqual([
      { ...campo, variavel: "client.name" },
    ]);
  });
  it("preserva markup de um marcador estático e não sobrescreve um marcador aninhado", () => {
    const html =
      '<div data-field="cliente">\n  <b>Cliente exemplo</b><span data-field="valor">{{lead.valor}}</span>\n</div>';
    const campo = camposMapeaveisDoHtml(html)[0]!;
    const mapeado = mapearCampoDoHtml(html, campo, "client.name");
    expect(mapeado).toContain("<b>{{client.name}}</b>");
    expect(mapeado).toContain('<span data-field="valor">{{lead.valor}}</span>');
  });
  it("recusa variável inválida e HTML profundamente aninhado", () => {
    const campo = { chave: "nome", tipo: "variavel", variavel: "nome" } as const;
    expect(() => mapearCampoDoHtml("{{nome}}", campo, 'x"><script>')).toThrow();
    expect(() => mapearCampoDoHtml("{{nome}}", campo, "x.__proto__")).toThrow();
    expect(() => camposMapeaveisDoHtml("<div>".repeat(150))).toThrow("aninhamento");
  });
});
