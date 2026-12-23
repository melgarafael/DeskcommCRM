import { describe, expect, it } from "vitest";

import { tagDeContatoNovoDaOrg } from "@/lib/schemas/settings";

/**
 * A leitura da tag de contato novo (doc 436) nunca lança e diz "desligada"
 * para tudo que o banco também lê como desligado (migration 9611).
 */
describe("tagDeContatoNovoDaOrg", () => {
  it("devolve a tag normalizada quando a opção está ligada", () => {
    expect(tagDeContatoNovoDaOrg({ crm: { tag_de_contato_novo: " Novo Contato " } })).toBe("novo contato");
  });

  it.each([
    ["settings nulo", null],
    ["settings que não é objeto", "x"],
    ["sem crm", {}],
    ["crm sem a chave", { crm: { internal_contact_tags: ["interno"] } }],
    ["chave vazia", { crm: { tag_de_contato_novo: "   " } }],
    ["chave número", { crm: { tag_de_contato_novo: 7 } }],
    ["chave lista", { crm: { tag_de_contato_novo: ["novocontato"] } }],
    ["crm lista", { crm: ["x"] }],
  ])("%s: desligada, sem lançar", (_caso, settings) => {
    expect(tagDeContatoNovoDaOrg(settings)).toBeNull();
  });
});
