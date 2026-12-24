import { beforeAll, describe, expect, it } from "vitest";

import { countAs, lastLine, sql } from "./gov-helpers";

/**
 * O PACOTE DA LGPD SAI PELA ROTA DE QUEM ADMINISTRA (migration 9789).
 *
 * O bucket `lgpd-exports` guarda o pacote do titular (`report.pdf`, `data.json`) e o
 * atestado. Os dois saem por rota com `requireRole("admin")`, que assina a URL com a
 * service role. O bucket não tem policy de leitura: a sessão de nenhum papel o
 * alcança, e a service role, de que a rota depende, ignora RLS.
 *
 * O stub de `storage.objects` do harness nasce sem RLS e sem SELECT para
 * `authenticated`; o Storage real tem os dois (medido no storage-api v1.74.0), então
 * o teste os liga. O controle é o bucket `ai-policy`, aberto à organização: a mesma
 * pessoa lê ali, na mesma tabela, e isso prova que o instrumento enxerga.
 */

const ORG_A = "9a7d9789-0000-4000-8000-00000000000a";
const ORG_B = "9a7d9789-0000-4000-8000-00000000000b";
const PEDIDO = "9a7d9789-1111-4000-8000-00000000000a";
const PESSOAS = {
  admin: "9a7d9789-2222-4000-8000-000000000001",
  manager: "9a7d9789-2222-4000-8000-000000000002",
  agent: "9a7d9789-2222-4000-8000-000000000003",
  viewer: "9a7d9789-2222-4000-8000-000000000004",
} as const;
const ADMIN_DE_FORA = "9a7d9789-2222-4000-8000-000000000005";

const doBucket = (bucket: string) =>
  `select count(*) from storage.objects where bucket_id = '${bucket}' and name like '${ORG_A}/%';`;

beforeAll(() => {
  const membros = Object.entries(PESSOAS);
  sql(`
    alter table storage.objects enable row level security;
    grant select on storage.objects to anon, authenticated, service_role;

    insert into auth.users (id, email) values
      ${membros.map(([papel, id]) => `('${id}', 'pacote-lgpd-${papel}@invariant.test')`).join(",\n      ")},
      ('${ADMIN_DE_FORA}', 'pacote-lgpd-de-fora@invariant.test');

    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'pacote-lgpd-a', 'Pacote LGPD A', 'Pacote A'),
      ('${ORG_B}', 'pacote-lgpd-b', 'Pacote LGPD B', 'Pacote B');

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ${membros.map(([papel, id]) => `('${id}', '${ORG_A}', '${papel}', now())`).join(",\n      ")},
      ('${ADMIN_DE_FORA}', '${ORG_B}', 'admin', now());

    insert into storage.objects (bucket_id, name) values
      ('lgpd-exports', '${ORG_A}/${PEDIDO}/report.pdf'),
      ('lgpd-exports', '${ORG_A}/${PEDIDO}/data.json'),
      ('ai-policy', '${ORG_A}/${PEDIDO}.pdf');
  `);
});

describe("bucket lgpd-exports — só a service role alcança o pacote", () => {
  it.each(Object.entries(PESSOAS))("%s da organização não lê o pacote direto no Storage", (_papel, id) => {
    expect(countAs(id, doBucket("lgpd-exports"))).toBe(0);
    // Controle: a mesma pessoa, na mesma tabela, lê o bucket que é aberto à organização.
    expect(countAs(id, doBucket("ai-policy"))).toBe(1);
  });

  it("admin de outra organização não lê nenhum dos dois", () => {
    expect(countAs(ADMIN_DE_FORA, doBucket("lgpd-exports"))).toBe(0);
    expect(countAs(ADMIN_DE_FORA, doBucket("ai-policy"))).toBe(0);
  });

  it("a service role, que assina a URL na rota, continua lendo os dois arquivos", () => {
    expect(lastLine(sql(`set role service_role; ${doBucket("lgpd-exports")}`))).toBe("2");
  });

  it("o bucket é privado", () => {
    expect(sql("select public from storage.buckets where id = 'lgpd-exports';")).toBe("f");
  });
});
