import { describe, expect, it } from "vitest";

import {
  buildVcard,
  parseDialablePhone,
  parseVcard,
  resolveSharedContact,
  sharedContactFromMetadata,
} from "./contact-card";

describe("contact-card", () => {
  it("parseVcard extrai nome e telefone", () => {
    const vcard = buildVcard("Maria Silva", "+5511999887766");
    const parsed = parseVcard(vcard);
    expect(parsed?.name).toBe("Maria Silva");
    expect(parsed?.phone_number).toBe("+5511999887766");
  });

  it("buildVcard escapa `;` e `,` do nome e o parse desescapa na volta", () => {
    const vcard = buildVcard("Silva; Filhos, Ltda.", "+551****7766");
    expect(vcard).toContain(String.raw`FN:Silva\; Filhos\, Ltda.`);
    expect(vcard).toContain(String.raw`N:Silva\; Filhos\, Ltda.;;;;`);
    expect(parseVcard(vcard)?.name).toBe("Silva; Filhos, Ltda.");
  });

  it("parseVcard reconhece telefone agrupado do WhatsApp", () => {
    const vcard = "BEGIN:VCARD\nVERSION:3.0\nFN:Maria Sant Projetista\nitem1.TEL;waid=5511968914004:+55 11 96891-4004\nEND:VCARD";
    expect(parseVcard(vcard)).toEqual({ name: "Maria Sant Projetista", phone_number: "+55 11 96891-4004" });
    expect(resolveSharedContact({ type: "contact", body: "BEGIN:VCARD\nEND:VCARD", metadata: {} })).toBeNull();
  });

  it("keeps all digits when the shared number continues on another line", () => {
    const body = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Maria Silva",
      "item1.TEL;TYPE=CELL,VOICE:+551199988",
      "\t7766",
      "TEL;TYPE=WORK:+551133334444",
      "END:VCARD",
    ].join("\r\n");

    expect(resolveSharedContact({ type: "contact", body, metadata: {} })).toEqual({
      name: "Maria Silva",
      phone_number: "+5511999887766",
    });
  });

  it("removes only the folding space before unescaping a name", () => {
    const body = "BEGIN:VCARD\nFN:Silva\\\n , Maria\n  Oliveira\nTEL:+5511999887766\nEND:VCARD";
    expect(parseVcard(body)?.name).toBe("Silva, Maria Oliveira");
  });

  it("sharedContactFromMetadata lê objeto gravado", () => {
    const c = sharedContactFromMetadata({
      shared_contact: { contact_id: "abc", name: "João", phone_number: "+5511888777666" },
    });
    expect(c?.contact_id).toBe("abc");
    expect(c?.name).toBe("João");
  });

  it("resolveSharedContact prioriza metadata", () => {
    const c = resolveSharedContact({
      type: "contact",
      body: "BEGIN:VCARD...",
      metadata: { shared_contact: { name: "CRM", phone_number: "+5511000000000" } },
    });
    expect(c?.name).toBe("CRM");
  });

  
  
  
  it("parseDialablePhone aceita E.164 com +", () => {
    expect(parseDialablePhone("+5532984793302")).toBe("+5532984793302");
  });

  it("parseDialablePhone rejeita curto demais", () => {
    expect(parseDialablePhone("123")).toBeNull();
  });
});
