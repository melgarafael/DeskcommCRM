import { describe, it, expect } from "vitest";
import {
  extrairAtribuicaoDoInbound,
  mapInboundPayload,
  normalizePhoneBR,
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

describe("ids do Google no webhook de entrada (#6334)", () => {
  // A integração manda os MESMOS ids que o sufixo da campanha põe no clique:
  // sem aceitá-los, a venda registrada por webhook tinha o `gclid` provado e
  // não entrava em "Ganhos no CRM" da campanha em Desempenho no Google.
  const payload = {
    nome: "Ana",
    telefone: "11998765432",
    gclid: "Cj0KCQjw-exemplo",
    google_campaign_id: "21456870912",
    google_adgroup_id: "147258369",
    google_ad_id: "6574839201",
    google_customer_id: "123-456-7890",
  };

  it("os ids do Google vão para source_metadata, não para custom_fields", () => {
    const m = mapInboundPayload(payload);
    expect(m.source_metadata).toMatchObject({
      gclid: "Cj0KCQjw-exemplo",
      google_campaign_id: "21456870912",
      google_adgroup_id: "147258369",
      google_ad_id: "6574839201",
      google_customer_id: "123-456-7890",
    });
    expect(m.custom_fields).toEqual({});
  });

  it("a atribuição google_ads leva os ids validados em metadadosDaCampanha", () => {
    const m = mapInboundPayload(payload);
    const atribuicao = extrairAtribuicaoDoInbound(m.source_metadata);
    expect(atribuicao?.plataforma).toBe("google_ads");
    expect(atribuicao?.metadadosDaCampanha).toMatchObject({
      google_campaign_id: "21456870912",
      google_adgroup_id: "147258369",
      google_ad_id: "6574839201",
      google_customer_id: "1234567890",
    });
  });

  it("o alias campaign_id do sufixo da campanha vira google_campaign_id", () => {
    const m = mapInboundPayload({ gclid: "g-do-clique", campaign_id: "999", google_customer_id: "1234567890" });
    const atribuicao = extrairAtribuicaoDoInbound(m.source_metadata);
    expect(atribuicao?.plataforma).toBe("google_ads");
    expect(atribuicao?.metadadosDaCampanha).toMatchObject({ google_campaign_id: "999" });
  });

  it("id inválido não contamina a atribuição; meta_ads não ganha metadados do Google", () => {
    const google = extrairAtribuicaoDoInbound(
      mapInboundPayload({ gclid: "g-do-clique", google_campaign_id: "não-numérico" }).source_metadata,
    );
    expect(google?.metadadosDaCampanha).toEqual({});
    const meta = extrairAtribuicaoDoInbound(
      mapInboundPayload({ fbclid: "fb-do-clique", google_campaign_id: "21456870912" }).source_metadata,
    );
    expect(meta?.plataforma).toBe("meta_ads");
    expect(meta?.metadadosDaCampanha).toBeUndefined();
  });
});
