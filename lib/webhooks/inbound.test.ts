import { describe, it, expect } from "vitest";
import {
  mapInboundPayload,
  normalizePhoneBR,
  respostaDeConsentimentoNoEnvio,
  verifyInboundSignature,
} from "@/lib/webhooks/inbound";
import { createHmac } from "node:crypto";

describe("normalizePhoneBR", () => {
  it("já em E.164 com o nono passa direto", () => expect(normalizePhoneBR("+5511998765432")).toBe("+5511998765432"));
  it("DDD+numero BR ganha +55", () => expect(normalizePhoneBR("11 99876-5432")).toBe("+5511998765432"));
  it("com 55 na frente sem +", () => expect(normalizePhoneBR("5511998765432")).toBe("+5511998765432"));
  it("celular antigo sem o nono ganha o 9", () => {
    expect(normalizePhoneBR("+553284793302")).toBe("+5532984793302");
    expect(normalizePhoneBR("3284793302")).toBe("+5532984793302");
  });
  it("fixo BR 10 dígitos", () => expect(normalizePhoneBR("1133334444")).toBe("+551133334444"));
  it("lixo → null", () => expect(normalizePhoneBR("abc")).toBeNull());
  it("vazio/não-string → null", () => {
    expect(normalizePhoneBR("")).toBeNull();
    expect(normalizePhoneBR(42 as unknown)).toBeNull();
  });
});

describe("mapInboundPayload", () => {
  it("aliases default: nome/telefone/email", () => {
    const m = mapInboundPayload({ nome: "Ana", telefone: "11998765432", email: "a@b.com" });
    expect(m).toMatchObject({ name: "Ana", phone: "+5511998765432", email: "a@b.com" });
  });
  it("whatsapp como alias de phone; extras viram custom_fields; utm_* vira source_metadata", () => {
    const m = mapInboundPayload({ name: "Bo", whatsapp: "+5511998765432", empresa: "ACME", utm_source: "instagram" });
    expect(m.phone).toBe("+5511998765432");
    expect(m.custom_fields).toEqual({ empresa: "ACME" });
    expect(m.source_metadata).toEqual({ utm_source: "instagram" });
  });
  it("field_map custom tem precedência sobre defaults", () => {
    const m = mapInboundPayload({ contato: "Zé" }, { name: ["contato"] });
    expect(m.name).toBe("Zé");
  });
  it("payload sem nada mapeável → tudo null e extras preservados", () => {
    const m = mapInboundPayload({ foo: "bar" });
    expect(m.name).toBeNull();
    expect(m.phone).toBeNull();
    expect(m.custom_fields).toEqual({ foo: "bar" });
  });
  it("valores não-string são stringificados em custom_fields; objetos aninhados descartados", () => {
    const m = mapInboundPayload({ nome: "Ana", idade: 30, nested: { a: 1 } });
    expect(m.custom_fields).toEqual({ idade: "30" });
  });
});

describe("ruído da plataforma do formulário", () => {
  // Envio real do JetFormBuilder (2026-09-30), só as chaves — nome/telefone/e-mail
  // chegam por chave de topo e já eram reconhecidos; o lixo interno é que entrava
  // no card do lead.
  const jetFormBuilder = {
    name: "Maria Teste",
    phone: "11988887777",
    email: "maria.teste@example.com",
    message: "teste",
    __refer: "https://site.example/testes/",
    __form_id: "26981",
    __is_ajax: "1",
  };
  it("não vira campo do lead", () => {
    const m = mapInboundPayload(jetFormBuilder);
    expect(m).toMatchObject({ name: "Maria Teste", phone: "+5511988887777", email: "maria.teste@example.com" });
    expect(m.custom_fields).toEqual({ message: "teste" });
  });
  it("campo próprio que começa com _ NÃO é descartado", () => {
    const m = mapInboundPayload({ nome: "Ana", _origem: "instagram", __meu_campo: "x" });
    expect(m.custom_fields).toEqual({ _origem: "instagram", __meu_campo: "x" });
  });
});

describe("verifyInboundSignature", () => {
  const body = '{"nome":"Ana"}';
  const secret = "s3cr3t";
  const sig = createHmac("sha256", secret).update(body).digest("hex");
  it("assinatura válida", () => expect(verifyInboundSignature(body, sig, secret)).toBe(true));
  it("assinatura errada", () => expect(verifyInboundSignature(body, "deadbeef", secret)).toBe(false));
  it("header ausente", () => expect(verifyInboundSignature(body, null, secret)).toBe(false));
  it("header com tamanho diferente não lança (timingSafeEqual exige mesmo length)", () =>
    expect(verifyInboundSignature(body, "abc", secret)).toBe(false));
});

describe("respostaDeConsentimentoNoEnvio (#6607)", () => {
  const MAPA = { consent: ["Autorizacao"] };
  it.each([
    [true, "concedido"],
    ["sim", "concedido"],
    [" Aceito receber ", "concedido"],
    ["on", "concedido"],
    [false, "recusado"],
    ["Não aceito", "recusado"],
    ["nao", "recusado"],
    ["0", "recusado"],
    ["talvez", null],
    ["", null],
    [1, null],
  ])("%j → %s", (valor, esperado) => {
    expect(respostaDeConsentimentoNoEnvio({ autorizacao: valor }, MAPA)).toBe(esperado);
  });
  it("sem field_map.consent não afirma nada, nem com o campo presente", () => {
    expect(respostaDeConsentimentoNoEnvio({ autorizacao: true })).toBeNull();
  });
  it("campo declarado ausente do envio não afirma nada", () => {
    expect(respostaDeConsentimentoNoEnvio({ nome: "Joana" }, MAPA)).toBeNull();
  });
});
