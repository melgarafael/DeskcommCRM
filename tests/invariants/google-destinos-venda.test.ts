import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { GOV_ADMIN, GOV_LEAD, GOV_ORG, seedGov, sql } from "./gov-helpers";

beforeAll(seedGov);

const migration = readFileSync(
  "supabase/migrations/20261129025218_9518_destinos_venda_google.sql",
  "utf8",
);
const outraOrg = "99999999-9999-4999-8999-999999999997";
const inicio = `begin;
  delete from public.google_ads_purchase_destinations where organization_id='${GOV_ORG}';`;
const destino = `insert into public.google_ads_purchase_destinations
  (organization_id, google_customer_id, google_action_id, configured_at)
  values ('${GOV_ORG}', '1111111111', '41', '2020-01-01');`;

describe("destinos de venda Google", () => {
  it("somente o servidor pode ler ou escrever a configuração", () => {
    expect(
      sql(`select
        has_table_privilege('anon', 'public.google_ads_purchase_destinations', 'select'),
        has_table_privilege('authenticated', 'public.google_ads_purchase_destinations', 'select'),
        has_table_privilege('authenticated', 'public.google_ads_purchase_destinations', 'insert'),
        has_table_privilege('authenticated', 'public.google_ads_purchase_destinations', 'update'),
        has_table_privilege('authenticated', 'public.google_ads_purchase_destinations', 'delete'),
        has_table_privilege('service_role', 'public.google_ads_purchase_destinations', 'select'),
        has_table_privilege('service_role', 'public.google_ads_purchase_destinations', 'insert'),
        has_function_privilege('anon', 'public.fn_marcar_configuracao_destino_venda_google()', 'execute');`),
    ).toBe("f|f|f|f|f|t|t|f");
  });

  it("a RLS não expõe nenhum dos dois tenants mesmo se o grant de leitura voltar", () => {
    const out = sql(`${inicio}
      insert into public.organizations(id, slug, legal_name, display_name)
        values ('${outraOrg}', 'google-purchase-other', 'Outra', 'Outra');
      ${destino}
      insert into public.google_ads_purchase_destinations
        (organization_id, google_customer_id, google_action_id)
        values ('${outraOrg}', '1111111111', '99');
      grant select on public.google_ads_purchase_destinations to authenticated;
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}"}', true);
      select 'visiveis:' || count(*) from public.google_ads_purchase_destinations;
      reset role;
      select 'servidor:' || count(*) from public.google_ads_purchase_destinations
        where organization_id in ('${GOV_ORG}', '${outraOrg}');
      rollback;`);
    expect(out).toContain("visiveis:0");
    expect(out).toContain("servidor:2");
  });

  it("não duplica uma conta na mesma organização, mesmo pausada", () => {
    expect(() =>
      sql(`${inicio}${destino}
      insert into public.google_ads_purchase_destinations
        (organization_id, google_customer_id, google_action_id, enabled)
        values ('${GOV_ORG}', '1111111111', '99', false);
      rollback;`),
    ).toThrow(/google_ads_purchase_destinations_org_customer_uk/);
  });

  it.each([
    ["google_customer_id", "123", "customer_check"],
    ["google_login_customer_id", "abc", "login_customer_check"],
    ["google_action_id", "x", "action_check"],
  ])("recusa %s inválido", (campo, valor, constraint) => {
    expect(() =>
      sql(`${inicio}${destino}
      update public.google_ads_purchase_destinations set ${campo}='${valor}'
        where organization_id='${GOV_ORG}'; rollback;`),
    ).toThrow(new RegExp(`google_ads_purchase_destinations_${constraint}`));
  });

  it.each([
    "google_customer_id='2222222222'",
    "google_login_customer_id='9999999999'",
    "google_action_id='99'",
  ])("reinicia a trava de retroatividade ao mudar %s", (mudanca) => {
    const out = sql(`${inicio}${destino}
      update public.google_ads_purchase_destinations set ${mudanca}
        where organization_id='${GOV_ORG}';
      select 'carimbo:' || (configured_at>'2020-01-01')::text
        from public.google_ads_purchase_destinations where organization_id='${GOV_ORG}';
      rollback;`);
    expect(out).toContain("carimbo:true");
  });

  it("pausar conserva o carimbo; reativar começa uma nova janela", () => {
    const out = sql(`${inicio}${destino}
      update public.google_ads_purchase_destinations
        set enabled=false, configured_at='1999-01-01' where organization_id='${GOV_ORG}';
      select 'pausa:' || (configured_at='2020-01-01')::text
        from public.google_ads_purchase_destinations where organization_id='${GOV_ORG}';
      update public.google_ads_purchase_destinations set enabled=true where organization_id='${GOV_ORG}';
      select 'retomada:' || (configured_at>'2020-01-01')::text
        from public.google_ads_purchase_destinations where organization_id='${GOV_ORG}';
      rollback;`);
    expect(out).toContain("pausa:true");
    expect(out).toContain("retomada:true");
  });

  it("reaplicar a migração conserva o destino pausado e sua configuração", () => {
    const out = sql(`${inicio}${destino}
      update public.google_ads_purchase_destinations set enabled=false where organization_id='${GOV_ORG}';
      ${migration}
      ${migration}
      select google_customer_id, google_action_id, enabled, configured_at='2020-01-01', count(*) over()
        from public.google_ads_purchase_destinations where organization_id='${GOV_ORG}';
      rollback;`);
    expect(out).toContain("1111111111|41|f|t|1");
  });

  it("Purchase reutiliza a proteção imutável do primeiro envio, sem criar outro recibo por conta", () => {
    const out = sql(`begin;
      delete from public.ad_conversion_dispatches where organization_id='${GOV_ORG}' and lead_id='${GOV_LEAD}';
      insert into public.ad_conversion_dispatches
        (organization_id, lead_id, platform, event_name, status, event_occurred_at,
         google_action_id, google_customer_id, google_login_customer_id, google_api, google_destination_explicit)
        values ('${GOV_ORG}', '${GOV_LEAD}', 'google_ads', 'Purchase', 'failed', '2020-01-01',
          '41', '1111111111', null, 'data_manager', true);
      update public.ad_conversion_dispatches
        set google_customer_id='2222222222', google_login_customer_id='9999999999',
          google_action_id='99', google_api='google_ads', google_destination_explicit=false,
          event_occurred_at='2021-01-01'
        where organization_id='${GOV_ORG}' and lead_id='${GOV_LEAD}' and event_name='Purchase';
      select google_customer_id, google_login_customer_id is null, google_action_id,
        google_api, google_destination_explicit, event_occurred_at='2020-01-01', count(*) over()
        from public.ad_conversion_dispatches where organization_id='${GOV_ORG}' and lead_id='${GOV_LEAD}';
      rollback;`);
    expect(out).toContain("1111111111|t|41|data_manager|t|t|1");
  });

  it("pré-envio atrasado não troca o valor do protocolo recebido por outra execução", () => {
    const out = sql(`begin;
      delete from public.ad_conversion_dispatches where organization_id='${GOV_ORG}' and lead_id='${GOV_LEAD}';
      insert into public.ad_conversion_dispatches
        (organization_id, lead_id, platform, event_name, status, value_cents, currency,
         google_customer_id, google_action_id, google_destination_explicit, remote_request_id)
        values ('${GOV_ORG}', '${GOV_LEAD}', 'google_ads', 'Purchase', 'skipped', 65000, 'BRL',
          '1111111111', '41', true, 'protocolo-primeiro');
      insert into public.ad_conversion_dispatches
        (organization_id, lead_id, platform, event_name, status, value_cents, currency,
         google_customer_id, google_action_id, google_destination_explicit)
        values ('${GOV_ORG}', '${GOV_LEAD}', 'google_ads', 'Purchase', 'skipped', 99000, 'USD',
          '2222222222', '99', true)
        on conflict (organization_id, lead_id, event_name) do update set
          value_cents=excluded.value_cents, currency=excluded.currency,
          google_customer_id=excluded.google_customer_id, google_action_id=excluded.google_action_id;
      select remote_request_id, value_cents, currency, google_customer_id, google_action_id
        from public.ad_conversion_dispatches where organization_id='${GOV_ORG}' and lead_id='${GOV_LEAD}';
      rollback;`);
    expect(out).toContain("protocolo-primeiro|65000|BRL|1111111111|41");
  });
});
