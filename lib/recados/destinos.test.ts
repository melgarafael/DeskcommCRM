// @vitest-environment node
/**
 * A lista fechada de destinos (desenho: C3): por endereço inteiro, não por domínio.
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_APP_NAME, enderecoDoPedidoDeEstrela } from "@/lib/branding";

import { DESTINOS_DE_OPORTUNIDADE, TELA_DE_ATUALIZACAO, destinoPermitido, levaAoRepositorioDoProduto } from "./destinos";

// O endereço do repositório mora só em `lib/branding.ts`; o teste o pega da
// única saída que o entrega, em vez de repetir o endereço aqui.
const DO_PRODUTO = { name: DEFAULT_APP_NAME, logoUrl: null };
const GITHUB = enderecoDoPedidoDeEstrela({
  adminDaPlataforma: true,
  marcaDaInstalacao: DO_PRODUTO,
  marcaDaOrganizacao: DO_PRODUTO,
}) as string;
const PARCEIRO = [{ host: "www.parceiro.com.br", caminho: "/programa" }];

describe("aviso crítico", () => {
  it("só leva à tela interna de Atualização", () => {
    expect(destinoPermitido("aviso", "critico", TELA_DE_ATUALIZACAO)).toBe(TELA_DE_ATUALIZACAO);
    expect(destinoPermitido("aviso", "critico", `${GITHUB}/releases/tag/v1.170.0`)).toBeNull();
    expect(destinoPermitido("aviso", "critico", "/app/settings")).toBeNull();
  });
});

describe("aviso normal", () => {
  it("aceita a tela interna, a página de uma versão e a de um aviso de segurança", () => {
    expect(destinoPermitido("aviso", "normal", TELA_DE_ATUALIZACAO)).toBe(TELA_DE_ATUALIZACAO);
    expect(destinoPermitido("aviso", "normal", `${GITHUB}/releases/tag/v1.170.0`)).toBe("github.com");
    expect(destinoPermitido("aviso", "normal", `${GITHUB}/security/advisories/GHSA-abcd-1234-wxyz`)).toBe(
      "github.com",
    );
  });

  it("recusa a raiz do repositório (mostra link de parceiro), uma issue e outro repositório", () => {
    expect(destinoPermitido("aviso", "normal", GITHUB)).toBeNull();
    expect(destinoPermitido("aviso", "normal", `${GITHUB}/issues/1`)).toBeNull();
    expect(destinoPermitido("aviso", "normal", "https://github.com/outro/repo/releases/tag/v1.0.0")).toBeNull();
    expect(destinoPermitido("aviso", "normal", `${GITHUB}/releases/tag/v1.170.0/../../issues`)).toBeNull();
  });

  it("a UTM é a única query aceita", () => {
    expect(destinoPermitido("aviso", "normal", `${GITHUB}/releases/tag/v1.2.3?utm_source=recados`)).toBe(
      "github.com",
    );
    expect(destinoPermitido("aviso", "normal", `${GITHUB}/releases/tag/v1.2.3?ref=x`)).toBeNull();
  });
});

describe("oportunidade", () => {
  it("a lista compilada é VAZIA: nenhuma ação de oportunidade passa", () => {
    expect(DESTINOS_DE_OPORTUNIDADE).toEqual([]);
    expect(destinoPermitido("oportunidade", null, "https://www.parceiro.com.br/programa")).toBeNull();
  });

  it("host exato e começo de caminho por segmento", () => {
    const d = (url: string) => destinoPermitido("oportunidade", null, url, PARCEIRO);
    expect(d("https://www.parceiro.com.br/programa")).toBe("www.parceiro.com.br");
    expect(d("https://www.parceiro.com.br/programa/cadastro?utm_source=recados&utm_medium=produto")).toBe(
      "www.parceiro.com.br",
    );
    expect(d("https://www.parceiro.com.br/programas-falsos")).toBeNull();
    expect(d("https://www.parceiro.com.br/outra-coisa")).toBeNull();
  });

  it("barra formulário genérico, sufixo enganoso, homógrafo, %2e, porta, usuário, fragmento e query não-UTM", () => {
    const d = (url: string) => destinoPermitido("oportunidade", null, url, PARCEIRO);
    expect(d("https://docs.google.com/forms/d/abc/viewform")).toBeNull();
    expect(d("https://www.parceiro.com.br.exemplo.app/programa")).toBeNull();
    expect(d("https://www.parceíro.com.br/programa")).toBeNull();
    expect(d("https://www.parceiro.com.br/programa/%2e%2e/x")).toBeNull();
    expect(d("https://www.parceiro.com.br:8443/programa")).toBeNull();
    expect(d("https://ana@www.parceiro.com.br/programa")).toBeNull();
    expect(d("https://www.parceiro.com.br/programa#topo")).toBeNull();
    expect(d("https://www.parceiro.com.br/programa?next=https://outro")).toBeNull();
    expect(d("http://www.parceiro.com.br/programa")).toBeNull();
    expect(d("https://www.parceiro.com.br./programa")).toBeNull();
  });

  it("URL diferente da sua forma normalizada é recusada", () => {
    const d = (url: string) => destinoPermitido("oportunidade", null, url, PARCEIRO);
    expect(d("https://WWW.parceiro.com.br/programa")).toBeNull();
    expect(d("https://www.parceiro.com.br/programa/./cadastro")).toBeNull();
    expect(d(" https://www.parceiro.com.br/programa")).toBeNull();
  });
});

describe("link para o repositório do produto", () => {
  it("reconhece qualquer página do repositório, e só dele", () => {
    expect(levaAoRepositorioDoProduto(`${GITHUB}/releases/tag/v1.170.0`)).toBe(true);
    expect(levaAoRepositorioDoProduto(`${GITHUB}/issues/1`)).toBe(true);
    expect(levaAoRepositorioDoProduto(TELA_DE_ATUALIZACAO)).toBe(false);
    expect(levaAoRepositorioDoProduto(`${GITHUB}-outro/releases/tag/v1.170.0`)).toBe(false);
    expect(levaAoRepositorioDoProduto("https://www.parceiro.com.br/programa")).toBe(false);
  });
});
