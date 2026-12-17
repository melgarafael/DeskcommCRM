import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * A TAG DE CONTATO NOVO É DA ORGANIZAÇÃO, E SÓ A FICHA QUE NASCE A RECEBE
 * (doc 436, opção B; migration 9611; ideia de @robsonrobnet no #5441).
 *
 * `fn_upsert_wa_contact` lê `organizations.settings.crm.tag_de_contato_novo`
 * no ramo de INSERT. O que este arquivo prova, pela função de verdade:
 *   - sem a chave, a ficha nasce sem tag (o comportamento de antes);
 *   - com a chave, a ficha nasce com a tag normalizada, uma vez só;
 *   - ficha que já existia não é tocada (nem a com tag à mão, nem a vazia);
 *   - o resto do INSERT da 9043 segue igual (`phone_whatsapp = 'sim'`).
 *
 * Sabotagem: trocar o `case` do INSERT de volta para `'{}'::text[]` reprova
 * os casos com a opção ligada.
 */

const ORG_SEM = "d9611000-0000-4000-8000-000000000001";
const ORG_COM = "d9611000-0000-4000-8000-000000000002";

function chegou(org: string, telefone: string): string {
  return lastLine(
    sql(`
      set role service_role;
      select public.fn_upsert_wa_contact(
        '${org}'::uuid, 'phone', '${telefone}', null, '${telefone.replace(/\D/g, "")}@c.us', 'Cliente');
    `),
  );
}

function tagsDa(id: string): string {
  return lastLine(sql(`select tags::text from public.contacts where id = '${id}';`));
}

function criarFichaAntiga(org: string, telefone: string, tags: string): string {
  return lastLine(
    sql(`
      with nova as (insert into public.contacts
        (organization_id, phone_number, phone_whatsapp, source, consent, tags)
      values ('${org}', '${telefone}', 'sim', 'whatsapp', '{}'::jsonb, '${tags}'::text[])
      returning id)
      select id from nova;
    `),
  );
}

function ligar(org: string, valor: string): void {
  sql(`
    update public.organizations
       set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{crm}',
         coalesce(settings->'crm', '{}'::jsonb) || jsonb_build_object('tag_de_contato_novo', ${valor}::jsonb))
     where id = '${org}';
  `);
}

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG_SEM}', 'tag-novo-9611-sem', 'Tag novo sem', 'Tag novo sem'),
             ('${ORG_COM}', 'tag-novo-9611-com', 'Tag novo com', 'Tag novo com')
      on conflict do nothing;
  `);
});

describe("tag de contato novo por organização (migration 9611)", () => {
  it("organização sem a chave: a ficha nova nasce sem tag", () => {
    const id = chegou(ORG_SEM, "+5531900961101");
    expect(tagsDa(id)).toBe("{}");
  });

  it("⭐ com a opção ligada, a ficha nova nasce com a tag normalizada, uma vez só, e o resto do INSERT segue igual", () => {
    // Ficha que já existia ANTES de ligar, sem tag: tem de continuar sem.
    const antigaVazia = criarFichaAntiga(ORG_COM, "+5531900961102", "{}");
    // Ficha que já existia com tag posta à mão.
    const antigaVip = criarFichaAntiga(ORG_COM, "+5531900961103", "{vip}");

    ligar(ORG_COM, `'" Novo Contato "'`);

    const nova = chegou(ORG_COM, "+5531900961104");
    expect(tagsDa(nova)).toBe('{"novo contato"}');
    expect(lastLine(sql(`select phone_whatsapp from public.contacts where id = '${nova}';`))).toBe("sim");

    // Reprocessar a mesma entrada não duplica a tag nem cria outra ficha.
    expect(chegou(ORG_COM, "+5531900961104")).toBe(nova);
    expect(chegou(ORG_COM, "+5531900961104")).toBe(nova);
    expect(lastLine(sql(`select cardinality(tags) from public.contacts where id = '${nova}';`))).toBe("1");

    // Quem já existia e escreve de novo não é tocado.
    expect(chegou(ORG_COM, "+5531900961103")).toBe(antigaVip);
    expect(tagsDa(antigaVip)).toBe("{vip}");
    expect(chegou(ORG_COM, "+5531900961102")).toBe(antigaVazia);
    expect(tagsDa(antigaVazia)).toBe("{}");

    // A outra organização não herda a opção.
    expect(tagsDa(chegou(ORG_SEM, "+5531900961105"))).toBe("{}");
  });

  it("valor vazio ou que não é texto conta como desligado", () => {
    ligar(ORG_COM, `'"   "'`);
    expect(tagsDa(chegou(ORG_COM, "+5531900961106"))).toBe("{}");
    ligar(ORG_COM, `'["novocontato"]'`);
    expect(tagsDa(chegou(ORG_COM, "+5531900961107"))).toBe("{}");
  });
});
