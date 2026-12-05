import { describe, expect, it } from "vitest";

import { emailsNoHtml, linksDeContato } from "./redes";

describe("emailsNoHtml", () => {
  it("recusa exemplo de formulário e link codificado, e mantém o e-mail real", () => {
    const html = `meu@email.com.br exemplo@mail.com https%3a%2f%2fwww.tiktok.com%2f@hostel.trilhas contato@marmoraria.com.br`;
    expect(emailsNoHtml(html)).toEqual(["contato@marmoraria.com.br"]);
  });
});

const base = new URL("https://exemplo.com.br/");

describe("linksDeContato", () => {
  it("acha as páginas de contato do próprio site, sem repetir", () => {
    const html = `<a href="/fale-conosco">Fale</a><a href="https://exemplo.com.br/sobre">Sobre</a><a href="/fale-conosco#mapa">Mapa</a><a href="/produtos">Produtos</a>`;
    expect(linksDeContato(html, base)).toEqual(["/fale-conosco", "/sobre"]);
  });

  it("não sai do domínio nem segue arquivo", () => {
    const html = `<a href="https://outro.com/contato">x</a><link href="/contato.css"><a href="/sobre-nos.pdf">y</a>`;
    expect(linksDeContato(html, base)).toEqual([]);
  });
});
