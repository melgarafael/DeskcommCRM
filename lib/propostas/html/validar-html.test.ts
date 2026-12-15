import { describe, expect, it } from "vitest";
import { validarHtmlDoModelo } from "./validar-html";

describe("HTML do modelo", () => {
  it("recusa aninhamento extremo sem estourar a pilha do servidor", () => {
    const html = "<div>".repeat(10_000) + "texto" + "</div>".repeat(10_000);
    expect(validarHtmlDoModelo(html).ok).toBe(false);
  });
  it("aceita CSS de impressão, imagens embutidas e variáveis", () => {
    const resultado = validarHtmlDoModelo('<style>@page { size: A4 } .capa { color: #123 }</style><img src="data:image/png;base64,YWJj"><p>{{client.name}}</p>');
    expect(resultado.ok).toBe(true);
    if (resultado.ok) expect(resultado.html).toContain("{{client.name}}");
  });

  it.each([
    '<script>alert(1)</script>', '<iframe src="data:text/html;base64,YQ=="></iframe>',
    '<img onerror="alert(1)" src="data:image/png;base64,YQ==">',
    '<img src="https://exemplo.com/a.png">', '<a href="javascript:alert(1)">x</a>',
    '<style>@import "https://exemplo.com/a.css";</style>',
    '<style>p{background:url(http://127.0.0.1/a)}</style>',
    '<style>p{background:image-set("http://127.0.0.1/a" 1x)}</style>',
    '<style>p{background:u\\72l(http://127.0.0.1/a)}</style>',
    '<div style="color:{{lead.valor}}">x</div>', '<meta http-equiv="refresh" content="0;url=http://localhost">',
    '<img srcset="https://exemplo.com/a.png 1x">',
    '<p>{{client.__proto__.constructor}}</p>', '<p>{{client.name</p>',
  ])("recusa conteúdo que pode executar código ou buscar rede: %s", (html) => {
    expect(validarHtmlDoModelo(html).ok).toBe(false);
  });

  it("recusa HTML acima de 2 MB", () => {
    expect(validarHtmlDoModelo("a".repeat(2 * 1024 * 1024 + 1)).ok).toBe(false);
  });
  it("aplica o teto também ao HTML normalizado, que pode expandir entidades", () => {
    expect(validarHtmlDoModelo(`<p>${"&".repeat(500_000)}</p>`).ok).toBe(false);
  });
});
