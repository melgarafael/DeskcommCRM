import { describe, expect, it } from "vitest";

import { lerEnderecoDaLoja, urlDaLoja } from "./loja-woocommerce";
import { criarConexaoSchema } from "./schemas";

describe("endereço da loja", () => {
  it.each([
    ["loja.exemplo", "https://loja.exemplo"],
    ["https://loja.exemplo/", "https://loja.exemplo"],
    [" https://loja.exemplo/shop/ ", "https://loja.exemplo/shop"],
    ["https://loja.exemplo:8443/a/b", "https://loja.exemplo:8443/a/b"],
  ])("%s", (digitado, esperado) => {
    expect(urlDaLoja(lerEnderecoDaLoja(digitado)!)).toBe(esperado);
  });

  it.each(["", "http://loja.exemplo", "https://u:p@loja.exemplo", "https://loja.exemplo/?a=1", "ftp://x"])(
    "recusa %s",
    (digitado) => expect(lerEnderecoDaLoja(digitado)).toBeNull(),
  );
});

describe("cadastro da loja pela chave", () => {
  const entrada = {
    db_type: "woocommerce_api",
    label: "Loja",
    host: "loja.exemplo",
    database_name: "/",
    username: "ck_0123456789abcdef",
    password: "cs_fedcba9876543210",
  };

  it("a chave inteira só existe na parte cifrada", () => {
    const v = criarConexaoSchema.parse(entrada);
    expect(v.username).toBe("…9abcdef");
    expect(v.password).toBe("ck_0123456789abcdef:cs_fedcba9876543210");
    expect(v.port).toBe(443);
  });

  it.each([
    [{ username: "leitor" }, "username"],
    [{ password: "senha" }, "password"],
    [{ database_name: "/../x" }, "host"],
    [{ host: "loja.exemplo/x" }, "host"],
  ])("recusa %o", (troca, campo) => {
    const r = criarConexaoSchema.safeParse({ ...entrada, ...troca });
    expect(r.success ? [] : r.error.issues.map((i) => i.path[0])).toContain(campo);
  });
});
