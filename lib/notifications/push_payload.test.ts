import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { NOTIFY_KINDS } from "./kinds";
import { corpoDoAvisoDeMensagem, marcaDaOrganizacaoNoPush, montarPayloadDeInbound, truncar } from "./push_payload";

describe("push_payload", () => {
  it("trunca corpo longo", () => {
    expect(truncar("a".repeat(141)).endsWith("…")).toBe(true);
    expect(truncar("oi").length).toBe(2);
  });

  /**
   * #5886 — o defeito era o `void input.brand`: quem atende duas organizações no
   * mesmo aparelho recebia dois pushs idênticos e não sabia de qual empresa era
   * o chamado. O título passa a dizer a empresa QUANDO ela tem marca própria.
   */
  it("com a marca da organização o título diz de qual empresa veio", () => {
    const p = montarPayloadDeInbound({
      brand: "Clínica",
      conversationId: "c1",
      preview: "olá",
    });
    expect(p.title).toBe("Clínica · Nova mensagem");
    expect(p.href).toBe("/app/inbox?id=c1");
    expect(p.tag).toBe(`${NOTIFY_KINDS.message_inbound.tagPrefix}:c1`);
    expect(p.body).toBe("olá");
  });

  it("sem marca da organização o título é o de sempre — nada de empresa inventada", () => {
    const p = montarPayloadDeInbound({
      brand: null,
      conversationId: "c1",
      preview: "olá",
    });
    expect(p.title).toBe("Nova mensagem");
    expect(p.title).not.toContain("·");
  });

  it("a empresa vem antes do contato, e o título longo ainda passa pelo truncar", () => {
    const p = montarPayloadDeInbound({
      brand: "  Clínica  ",
      conversationId: "c1",
      preview: "olá",
      contactName: "Maria",
    });
    expect(p.title).toBe("Clínica · Maria");
    const longo = montarPayloadDeInbound({
      brand: "Clínica",
      conversationId: "c1",
      preview: "olá",
      contactName: "a".repeat(200),
    });
    expect(longo.title.endsWith("…")).toBe(true);
    expect(longo.title.length).toBeLessThanOrEqual(140);
  });

  it("usa o nome do contato no título quando informado", () => {
    const p = montarPayloadDeInbound({
      brand: null,
      conversationId: "c1",
      preview: "olá",
      contactName: "Maria",
    });
    expect(p.title).toBe("Maria");
  });

  /**
   * O aviso da página e o push do servidor só se substituem na bandeja quando a
   * tag é a MESMA. As duas pontas montam a tag do mesmo prefixo de
   * `kinds.ts`; um literal aqui voltaria a poder divergir em silêncio.
   */
  it("as tags do push saem do prefixo de kinds.ts, nunca de literal", () => {
    for (const arquivo of ["push_payload.ts", "push.handler.ts"]) {
      const fonte = readFileSync(`lib/notifications/${arquivo}`, "utf8");
      expect(fonte, arquivo).not.toMatch(/tag:\s*`(msg|mention|lead-(assigned|won|lost)):/);
      expect(fonte, arquivo).not.toMatch(/`msg:\$\{/);
    }
  });

  it("repassa o corpo sem prévia declarado pelo produtor", () => {
    const p = montarPayloadDeInbound({ brand: "x", conversationId: "c1", preview: "olá", corpoSemPrevia: "Nova mensagem" });
    expect(p.corpoSemPrevia).toBe("Nova mensagem");
  });
});

/**
 * A marca que o push pode dizer é a DA ORGANIZAÇÃO, e nada mais. `marcaDaSaida`
 * nunca devolve vazio: sem marca configurada ela cai para a instalação, o
 * `.env` ou o nome do produto — e esse nome não distingue duas empresas, que é
 * o único trabalho do prefixo (#5886). Por isso a camada que venceu o nome
 * (`origens.nome`) é a informação que autoriza ou veta o prefixo.
 */
describe("marcaDaOrganizacaoNoPush", () => {
  it("marca da organização entra", () => {
    expect(marcaDaOrganizacaoNoPush({ nome: "Clínica A", origens: { nome: "organizacao" } })).toBe("Clínica A");
  });

  it.each(["instalacao", "env", "padrao"] as const)(
    "marca que veio da camada %s não entra — as duas organizações diriam o mesmo",
    (origem) => {
      expect(marcaDaOrganizacaoNoPush({ nome: "Marca da instalação", origens: { nome: origem } })).toBeNull();
    },
  );

  it("organização com nome em branco é organização sem marca", () => {
    expect(marcaDaOrganizacaoNoPush({ nome: "   ", origens: { nome: "organizacao" } })).toBeNull();
  });

  it("marca ausente (leitura que não deu) não vira prefixo", () => {
    expect(marcaDaOrganizacaoNoPush(null)).toBeNull();
    expect(marcaDaOrganizacaoNoPush(undefined)).toBeNull();
  });
});

describe("corpoDoAvisoDeMensagem", () => {
  it("texto: a prévia truncada no corpo e 'Nova mensagem' sem prévia", () => {
    expect(corpoDoAvisoDeMensagem("text", "  olá  ")).toEqual({ body: "olá", corpoSemPrevia: "Nova mensagem" });
    expect(corpoDoAvisoDeMensagem("text", "a".repeat(200)).body.endsWith("…")).toBe(true);
  });

  it("texto vazio vira 'Nova mensagem'", () => {
    expect(corpoDoAvisoDeMensagem("text", "   ")).toEqual({ body: "Nova mensagem", corpoSemPrevia: "Nova mensagem" });
    expect(corpoDoAvisoDeMensagem("text", null).body).toBe("Nova mensagem");
  });

  it.each([
    ["audio", "Áudio"],
    ["image", "Imagem"],
    ["video", "Vídeo"],
    ["document", "Documento"],
    ["sticker", "Figurinha"],
    ["location", "Localização compartilhada"],
    ["contact", "Contato"],
  ])("%s diz o tipo nos dois campos, nunca 'Mídia' nem a legenda", (tipo, rotulo) => {
    expect(corpoDoAvisoDeMensagem(tipo, "legenda da foto")).toEqual({ body: rotulo, corpoSemPrevia: rotulo });
  });

  it.each(["template", "desconhecido"])("%s vira 'Nova mensagem'", (tipo) => {
    expect(corpoDoAvisoDeMensagem(tipo, "x")).toEqual({ body: "Nova mensagem", corpoSemPrevia: "Nova mensagem" });
  });
});
