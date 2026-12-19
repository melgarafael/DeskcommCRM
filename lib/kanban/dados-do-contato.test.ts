import { describe, expect, it } from "vitest";

import type { Lead } from "@/lib/types/leads";

import { anexarDadosDoContato, type LinhaDoContatoNoQuadro } from "./dados-do-contato";

const lead = (id: string, contact_id: string | null): Lead => ({ id, contact_id }) as Lead;

const contato = (
  id: string,
  resto: Partial<LinhaDoContatoNoQuadro> = {},
): LinhaDoContatoNoQuadro => ({
  id,
  phone_number: null,
  email: null,
  custom_fields: null,
  is_anonymized: false,
  ...resto,
});

describe("anexarDadosDoContato — o que o card do funil recebe do contato", () => {
  it("⭐ anexa telefone, e-mail e só os links válidos", () => {
    const leads = anexarDadosDoContato(
      [lead("l1", "c1")],
      [
        contato("c1", {
          phone_number: "+5511999998888",
          email: "ana@exemplo.com",
          custom_fields: {
            link_instagram: "instagram.com/loja",
            link_site: "exemplo.com.br",
            link_facebook: "javascript:alert(1)",
            cor_favorita: "azul",
          },
        }),
      ],
    );

    expect(leads[0]).toMatchObject({
      id: "l1",
      contact_phone: "+5511999998888",
      contact_email: "ana@exemplo.com",
      contact_links: [
        { tipo: "instagram", href: "https://instagram.com/loja" },
        { tipo: "site", href: "https://exemplo.com.br/" },
      ],
    });
    // o link perigoso e o campo que não é link não vazam para o card
    const json = JSON.stringify(leads[0]);
    expect(json).not.toContain("javascript");
    expect(json).not.toContain("cor_favorita");
  });

  it("⭐ contato anonimizado (LGPD) não devolve nada, mesmo com a linha ainda preenchida", () => {
    const leads = anexarDadosDoContato(
      [lead("l1", "c1")],
      [contato("c1", { phone_number: "+5511999998888", email: "ana@exemplo.com", is_anonymized: true })],
    );

    expect(leads[0]).not.toHaveProperty("contact_phone");
    expect(leads[0]).not.toHaveProperty("contact_email");
    expect(leads[0]).not.toHaveProperty("contact_links");
  });

  it("vazio não vira campo — o payload do quadro não engorda", () => {
    const leads = anexarDadosDoContato([lead("l1", "c1")], [contato("c1", { email: "ana@exemplo.com" })]);

    expect(Object.keys(leads[0]!).sort()).toEqual(["contact_email", "contact_id", "id"]);
  });

  it("negócio sem contato passa intacto (o mesmo objeto), ao lado de um que recebe dados", () => {
    const semContato = lead("l1", null);
    const comContato = lead("l2", "c1");

    const leads = anexarDadosDoContato(
      [semContato, comContato],
      [contato("c1", { email: "ana@exemplo.com" })],
    );

    expect(leads[0]).toBe(semContato);
    expect(leads[1]).toMatchObject({ id: "l2", contact_email: "ana@exemplo.com" });
  });

  it("contato que ninguém tem dado a mostrar não altera a lista", () => {
    const original = [lead("l1", "c1")];

    expect(anexarDadosDoContato(original, [contato("c1")])).toBe(original);
  });

  it("cada negócio recebe o dado do SEU contato, e dois negócios do mesmo contato recebem o mesmo", () => {
    const leads = anexarDadosDoContato(
      [lead("l1", "c1"), lead("l2", "c2"), lead("l3", "c1")],
      [
        contato("c1", { email: "um@exemplo.com" }),
        contato("c2", { email: "dois@exemplo.com" }),
      ],
    );

    expect(leads.map((l) => l.contact_email)).toEqual([
      "um@exemplo.com",
      "dois@exemplo.com",
      "um@exemplo.com",
    ]);
  });

  it("FOTO: marca que há foto, sem levar o caminho do arquivo ao payload", () => {
    const [comFoto] = anexarDadosDoContato(
      [lead("l1", "c1")],
      [contato("c1", { avatar_storage_path: "org/c1/avatar.jpg" })],
    );

    expect(comFoto).toMatchObject({ contact_has_avatar: true });
    expect(JSON.stringify(comFoto)).not.toContain("avatar.jpg");
  });

  it("FOTO: contato anonimizado não ganha foto no card, mesmo com arquivo na linha", () => {
    const original = [lead("l1", "c1")];
    const leads = anexarDadosDoContato(original, [
      contato("c1", { avatar_storage_path: "org/c1/avatar.jpg", is_anonymized: true }),
    ]);

    expect(leads[0]?.contact_has_avatar).toBeUndefined();
  });
});

describe("anexarDadosDoContato — o nome do contato no card (`contact_label`)", () => {
  it("⭐ o rótulo vem de `name`, depois de `display_name`", () => {
    const comNome = anexarDadosDoContato([lead("l1", "c1")], [contato("c1", { name: "Ana Souza", display_name: "ana_s" })]);
    expect(comNome[0]!.contact_label).toBe("Ana Souza");
    const soDisplay = anexarDadosDoContato([lead("l1", "c1")], [contato("c1", { name: null, display_name: "Ana (Loja)" })]);
    expect(soDisplay[0]!.contact_label).toBe("Ana (Loja)");
  });

  it("identificador técnico não vira rótulo", () => {
    const r = anexarDadosDoContato([lead("l1", "c1")], [contato("c1", { name: "Contato 5431", display_name: "x@lid" })]);
    expect(r[0]!.contact_label).toBeUndefined();
  });

  it("contato anonimizado não tem rótulo", () => {
    const r = anexarDadosDoContato([lead("l1", "c1")], [contato("c1", { name: "Ana", is_anonymized: true })]);
    expect(r[0]!.contact_label).toBeUndefined();
  });

  it("o nome da agenda do celular nunca vaza para o card", () => {
    const linha = { ...contato("c1", { name: null, display_name: null }), address_book_name: "Ana da Agenda" };
    const r = anexarDadosDoContato([lead("l1", "c1")], [linha]);
    expect(JSON.stringify(r)).not.toContain("Ana da Agenda");
  });
});

