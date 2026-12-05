import { describe, expect, it } from "vitest";

import { buscarRedesDoSite, linksDaEmpresa, redeDoLink, redesNoHtml, somarLinksNaFicha , emailsNoHtml } from "./redes";

const MAPS = "https://www.google.com/maps/place/Pousada";

describe("a rede de um endereço", () => {
  it("reconhece a rede e deixa o site comum de fora", () => {
    expect(redeDoLink("https://www.instagram.com/pousada/")).toBe("instagram");
    expect(redeDoLink("http://www.facebook.com/Pousada-1/?fref=ts")).toBe("facebook");
    expect(redeDoLink("https://pousada.com.br/")).toBeNull();
  });

  it("nome de rede dentro de outro domínio não engana", () => {
    expect(redeDoLink("https://instagram.com.golpe.io/x")).toBeNull();
    expect(redeDoLink("https://meuinstagram.com/x")).toBeNull();
  });
});

describe("as redes citadas na página", () => {
  it("acha o perfil e ignora compartilhar, post e pixel", () => {
    const html = `
      <a href="https://www.facebook.com/sharer/sharer.php?u=x">compartilhar</a>
      <img src="https://www.facebook.com/tr?id=1">
      <a href="https://www.instagram.com/p/abc/">post</a>
      <a href='https://www.instagram.com/pousada.real/'>Instagram</a>
      <a href="https://facebook.com/pousadareal">Facebook</a>
      <a href="https://www.instagram.com/outra">segundo perfil</a>`;
    expect(redesNoHtml(html)).toEqual(["https://www.instagram.com/pousada.real/", "https://facebook.com/pousadareal"]);
  });

  it("endereço só da rede, sem perfil, não conta", () => {
    expect(redesNoHtml('<a href="https://www.instagram.com/">x</a>')).toEqual([]);
  });
});

describe("os links da ficha", () => {
  it("Maps e site comum", () => {
    expect(linksDaEmpresa({ link: MAPS, website: "https://pousada.com.br/", redes: [] })).toEqual({
      link_google_meu_negocio: MAPS,
      link_site: "https://pousada.com.br/",
    });
  });

  it("site que é rede social entra como a rede", () => {
    expect(linksDaEmpresa({ link: MAPS, website: "https://instagram.com/pousada", redes: [] })).toEqual({
      link_google_meu_negocio: MAPS,
      link_instagram: "https://instagram.com/pousada",
    });
  });

  it("sem site, fica só o Maps", () => {
    expect(linksDaEmpresa({ link: MAPS, website: "", redes: [] })).toEqual({ link_google_meu_negocio: MAPS });
  });

  it("não troca o que a equipe preencheu e preserva os outros campos", () => {
    const ficha = somarLinksNaFicha(
      { link_instagram: "https://instagram.com/certo", cnpj: "1" },
      { link_instagram: "https://instagram.com/achado", link_site: "https://a.com.br/" },
    );
    expect(ficha).toEqual({ link_instagram: "https://instagram.com/certo", cnpj: "1", link_site: "https://a.com.br/" });
  });
});

describe("a visita ao site", () => {
  it("não visita endereço da rede interna nem a própria rede social", async () => {
    await expect(buscarRedesDoSite("http://localhost:3000/")).resolves.toEqual([]);
    await expect(buscarRedesDoSite("http://192.168.0.1/")).resolves.toEqual([]);
    await expect(buscarRedesDoSite("https://instagram.com/pousada")).resolves.toEqual([]);
  });
});

describe("emailsNoHtml", () => {
  it("acha o e-mail de contato, com mailto primeiro, sem repetir", () => {
    const html = '<a href="mailto:Contato@Loja.com.br?subject=oi">fale</a> vendas@loja.com.br contato@loja.com.br';
    expect(emailsNoHtml(html)).toEqual(["contato@loja.com.br", "vendas@loja.com.br"]);
  });

  it("entende o arroba escondido em entidade", () => {
    expect(emailsNoHtml("contato&#64;loja.com.br")).toEqual(["contato@loja.com.br"]);
  });

  it("ignora imagem, serviço de terceiro e caixa de robô", () => {
    const html = "logo@2x.png abc123@sentry.io x@sentry-next.wixpress.com noreply@loja.com.br nome@exemplo.com.br";
    expect(emailsNoHtml(html)).toEqual([]);
  });

  it("traz no máximo três", () => {
    expect(emailsNoHtml("a@x.com.br b@x.com.br c@x.com.br d@x.com.br")).toHaveLength(3);
  });
});
