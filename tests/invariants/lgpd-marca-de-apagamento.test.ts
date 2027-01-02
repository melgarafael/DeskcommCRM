import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * QUEM FOI APAGADO A PEDIDO NÃO VOLTA PELA IMPORTAÇÃO DO HISTÓRICO (migration 0741, doc 186).
 *
 * A anonimização passa pelo caminho de produção (`fn_lgpd_cascade_redact_contact`),
 * não por um UPDATE à mão: é o gatilho dela que tem de deixar a marca. O que se
 * prova, nas duas direções:
 *   - a marca nasce, sem o número em claro, e responde "sim" para as duas grafias
 *     do nono dígito e para o lid;
 *   - ela NÃO responde "sim" para outro número nem para a mesma pessoa noutra
 *     empresa, e o navegador (authenticated, anon) não a lê nem chama a pergunta.
 */

const ORG_A = "0741a000-0000-4000-8000-00000000000a";
const ORG_B = "0741a000-0000-4000-8000-00000000000b";
const MEMBRO_A = "0741a000-1111-4000-8000-000000000001";
const APAGADO = "0741a000-2222-4000-8000-000000000001";
const SEM_TELEFONE = "0741a000-2222-4000-8000-000000000002";
const MESMO_NUMERO_EM_B = "0741a000-2222-4000-8000-000000000003";
const TELEFONE = "+5511987654321";

const ORG_C = "0741a000-0000-4000-8000-00000000000c";
const ORG_D = "0741a000-0000-4000-8000-00000000000d";
const COM_EXTRAS = "0741a000-2222-4000-8000-000000000004";
const SO_COM_EXTRA = "0741a000-2222-4000-8000-000000000005";
const MESMO_EXTRA_EM_D = "0741a000-2222-4000-8000-000000000006";
const EXTRA_REPETE_PRINCIPAL = "0741a000-2222-4000-8000-000000000007";
const EXTRA = "+5521987651234";
const EXTRA_FIXO = "+551133334444";
const EXTRA_SEM_PRINCIPAL = "+5531987650000";

function apagado(org: string, telefone: string | null, lid: string | null): string {
  const t = telefone === null ? "null" : `'${telefone}'`;
  const l = lid === null ? "null" : `'${lid}'`;
  return sql(`select public.fn_titular_apagado_a_pedido('${org}', ${t}, ${l});`);
}

function marcasDe(org: string): string {
  return sql(`select count(*) from public.lgpd_marcas_de_apagamento where organization_id = '${org}';`);
}

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${MEMBRO_A}', 'marca-apagamento@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'marca-apagamento-a', 'Marca A', 'Marca A'),
      ('${ORG_B}', 'marca-apagamento-b', 'Marca B', 'Marca B')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at)
      values ('${MEMBRO_A}', '${ORG_A}', 'admin', now()) on conflict do nothing;
    insert into public.contacts (id, organization_id, name, phone_number, source_metadata) values
      ('${APAGADO}', '${ORG_A}', 'Maria Apagada', '${TELEFONE}', '{"waha_lid":"998877@lid"}'),
      ('${SEM_TELEFONE}', '${ORG_A}', 'Sem Telefone', null, '{}'),
      ('${MESMO_NUMERO_EM_B}', '${ORG_B}', 'Maria em B', '${TELEFONE}', '{}')
      on conflict (id) do nothing;
  `);
  for (const contato of [APAGADO, SEM_TELEFONE]) {
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG_A}', '${contato}', gen_random_uuid());`);
  }
});

describe("marca de quem foi apagado a pedido", () => {
  it("a anonimização deixa UMA marca, e ela não guarda o número nem o lid em claro", () => {
    expect(sql(`select phone_number is null and is_anonymized from public.contacts where id = '${APAGADO}';`)).toBe("t");
    expect(marcasDe(ORG_A)).toBe("1");
    expect(
      sql(`
        select bool_and(
                 position(convert_to('11987654321', 'UTF8') in coalesce(marca_telefone, ''::bytea)) = 0
             and position(convert_to('998877', 'UTF8') in coalesce(marca_lid, ''::bytea)) = 0
             and marca_telefone is not null and marca_lid is not null)
          from public.lgpd_marcas_de_apagamento where organization_id = '${ORG_A}';
      `),
    ).toBe("t");
  });

  it("contato sem telefone e sem lid não deixa marca vazia", () => {
    expect(sql(`select is_anonymized from public.contacts where id = '${SEM_TELEFONE}';`)).toBe("t");
    expect(marcasDe(ORG_A)).toBe("1");
  });

  it("anonimizar de novo não duplica a marca", () => {
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG_A}', '${APAGADO}', gen_random_uuid());`);
    expect(marcasDe(ORG_A)).toBe("1");
  });

  it("responde sim para o número, para a grafia sem o nono dígito e para o lid", () => {
    expect(apagado(ORG_A, TELEFONE, null)).toBe("t");
    expect(apagado(ORG_A, "551187654321", null)).toBe("t");
    expect(apagado(ORG_A, "5511987654321@c.us", null)).toBe("t");
    expect(apagado(ORG_A, null, "998877@lid")).toBe("t");
    expect(apagado(ORG_A, null, "998877")).toBe("t");
  });

  it("responde não para outro número, outro lid, nada, e para a mesma pessoa noutra empresa", () => {
    expect(apagado(ORG_A, "+5511987654322", null)).toBe("f");
    expect(apagado(ORG_A, null, "998878@lid")).toBe("f");
    expect(apagado(ORG_A, null, null)).toBe("f");
    expect(apagado(ORG_A, "", "")).toBe("f");
    expect(apagado(ORG_B, TELEFONE, "998877@lid")).toBe("f");
    expect(marcasDe(ORG_B)).toBe("0");
  });

  it("só o servidor lê a marca e faz a pergunta", () => {
    expect(sql(`select relrowsecurity from pg_class where oid = 'public.lgpd_marcas_de_apagamento'::regclass;`)).toBe("t");
    expect(
      sql(`
        select bool_and(not has_table_privilege(r, 'public.lgpd_marcas_de_apagamento', o))
          from unnest(array['anon', 'authenticated']) r
         cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) o;
      `),
    ).toBe("t");
    expect(
      sql(`
        select not has_function_privilege('anon', 'public.fn_titular_apagado_a_pedido(uuid,text,text)', 'EXECUTE')
           and not has_function_privilege('authenticated', 'public.fn_titular_apagado_a_pedido(uuid,text,text)', 'EXECUTE')
           and has_function_privilege('service_role', 'public.fn_titular_apagado_a_pedido(uuid,text,text)', 'EXECUTE')
           and not has_function_privilege('authenticated', 'public.fn_lgpd_guardar_marca_de_apagamento()', 'EXECUTE');
      `),
    ).toBe("t");
    // Membro da PRÓPRIA organização, com JWT de verdade: recusado, não "zero linhas".
    expect(() =>
      sql(`
        set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${MEMBRO_A}"}', false);
        select count(*) from public.lgpd_marcas_de_apagamento;
      `),
    ).toThrow(/permission denied/);
  });
});

describe("a marca cobre todos os telefones da ficha (migration 9241)", () => {
  beforeAll(() => {
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name) values
        ('${ORG_C}', 'marca-apagamento-c', 'Marca C', 'Marca C'),
        ('${ORG_D}', 'marca-apagamento-d', 'Marca D', 'Marca D')
        on conflict (id) do nothing;
      insert into public.contacts (id, organization_id, name, phone_number, source_metadata) values
        ('${COM_EXTRAS}', '${ORG_C}', 'Ana Tres Numeros', '+5511976543210', '{"waha_lid":"112233@lid"}'),
        ('${SO_COM_EXTRA}', '${ORG_C}', 'Sem Principal', null, '{}'),
        ('${MESMO_EXTRA_EM_D}', '${ORG_D}', 'Ana em D', '+5511900001111', '{}')
        on conflict (id) do nothing;
      insert into public.contact_phones (organization_id, contact_id, phone_number, tipo, wa_lid) values
        ('${ORG_C}', '${COM_EXTRAS}', '${EXTRA}', 'celular', '445566@lid'),
        ('${ORG_C}', '${COM_EXTRAS}', '${EXTRA_FIXO}', 'fixo', null),
        ('${ORG_C}', '${SO_COM_EXTRA}', '${EXTRA_SEM_PRINCIPAL}', 'celular', null),
        ('${ORG_D}', '${MESMO_EXTRA_EM_D}', '${EXTRA}', 'celular', '445566@lid')
        on conflict do nothing;
    `);
    for (const contato of [COM_EXTRAS, SO_COM_EXTRA]) {
      sql(`select public.fn_lgpd_cascade_redact_contact('${ORG_C}', '${contato}', gen_random_uuid());`);
    }
  });

  it("uma marca por telefone, com sal próprio, e os extras saem da ficha", () => {
    expect(
      sql(`select count(*) from public.contact_phones where contact_id in ('${COM_EXTRAS}', '${SO_COM_EXTRA}');`),
    ).toBe("0");
    expect(marcasDe(ORG_C)).toBe("4");
    expect(
      sql(`
        select count(distinct sal) = 4
           and count(marca_telefone) = 4
           and count(marca_lid) = 2
          from public.lgpd_marcas_de_apagamento where organization_id = '${ORG_C}';
      `),
    ).toBe("t");
  });

  it("nenhuma marca guarda telefone ou lid do extra em claro", () => {
    expect(
      sql(`
        select bool_and(
                 position(convert_to('21987651234', 'UTF8') in marca_telefone) = 0
             and position(convert_to('445566', 'UTF8') in coalesce(marca_lid, ''::bytea)) = 0)
          from public.lgpd_marcas_de_apagamento where organization_id = '${ORG_C}';
      `),
    ).toBe("t");
  });

  it("o extra responde sim nas duas grafias do nono dígito, e o lid dele também", () => {
    expect(apagado(ORG_C, EXTRA, null)).toBe("t");
    expect(apagado(ORG_C, "552187651234", null)).toBe("t");
    expect(apagado(ORG_C, "5521987651234@c.us", null)).toBe("t");
    expect(apagado(ORG_C, null, "445566@lid")).toBe("t");
    expect(apagado(ORG_C, null, "445566")).toBe("t");
  });

  it("o principal continua respondendo, o fixo extra responde e a ficha sem principal também", () => {
    expect(apagado(ORG_C, "+5511976543210", null)).toBe("t");
    expect(apagado(ORG_C, "551176543210", null)).toBe("t");
    expect(apagado(ORG_C, null, "112233@lid")).toBe("t");
    expect(apagado(ORG_C, EXTRA_FIXO, null)).toBe("t");
    expect(apagado(ORG_C, EXTRA_SEM_PRINCIPAL, null)).toBe("t");
    expect(apagado(ORG_C, "553187650000", null)).toBe("t");
  });

  it("responde não para o vizinho do extra", () => {
    expect(apagado(ORG_C, "+5521987651235", null)).toBe("f");
    expect(apagado(ORG_C, null, "445567@lid")).toBe("f");
  });

  it("anonimizar de novo não duplica nenhuma marca", () => {
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG_C}', '${COM_EXTRAS}', gen_random_uuid());`);
    expect(marcasDe(ORG_C)).toBe("4");
  });

  it("a marca de uma organização não alcança a outra, nos dois sentidos", () => {
    expect(apagado(ORG_D, EXTRA, null)).toBe("f");
    expect(apagado(ORG_D, null, "445566@lid")).toBe("f");
    expect(marcasDe(ORG_D)).toBe("0");
    expect(sql(`select count(*) from public.contact_phones where contact_id = '${MESMO_EXTRA_EM_D}';`)).toBe("1");

    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG_D}', '${MESMO_EXTRA_EM_D}', gen_random_uuid());`);
    expect(marcasDe(ORG_D)).toBe("2");
    expect(apagado(ORG_D, EXTRA, null)).toBe("t");
    expect(marcasDe(ORG_C)).toBe("4");
    expect(apagado(ORG_C, "+5511900001111", null)).toBe("f");
  });

  it("extra com o mesmo número do principal gera uma marca só", () => {
    // A regra "um número, uma ficha" recusa este par na escrita; aqui ele entra por fora
    // dela para provar que a marca não depende dessa recusa.
    sql(`
      set session_replication_role = replica;
      insert into public.contacts (id, organization_id, name, phone_number, source_metadata)
        values ('${EXTRA_REPETE_PRINCIPAL}', '${ORG_C}', 'Repetido', '+5541987650000', '{}');
      insert into public.contact_phones (organization_id, contact_id, phone_number, tipo)
        values ('${ORG_C}', '${EXTRA_REPETE_PRINCIPAL}', '+5541987650000', 'celular');
      set session_replication_role = origin;
      select public.fn_lgpd_cascade_redact_contact('${ORG_C}', '${EXTRA_REPETE_PRINCIPAL}', gen_random_uuid());
    `);
    expect(marcasDe(ORG_C)).toBe("5");
  });
});

describe("a marca cobre o e-mail, o telefone sem DDI e responde desde quando (migration 9762)", () => {
  const ORG_E = "0741a000-0000-4000-8000-00000000000e";
  const ORG_F = "0741a000-0000-4000-8000-00000000000f";
  const COM_EMAIL = "0741a000-2222-4000-8000-000000000008";
  const MESMO_EMAIL_EM_F = "0741a000-2222-4000-8000-000000000009";

  function desde(org: string, referencia: string, telefone: string | null, email: string | null): string {
    const t = telefone === null ? "null" : `'${telefone}'`;
    const e = email === null ? "null" : `'${email}'`;
    return sql(`select public.fn_lgpd_titular_apagado_desde('${org}', ${referencia}, ${t}, ${e});`);
  }

  beforeAll(() => {
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name) values
        ('${ORG_E}', 'marca-apagamento-e', 'Marca E', 'Marca E'),
        ('${ORG_F}', 'marca-apagamento-f', 'Marca F', 'Marca F')
        on conflict (id) do nothing;
      insert into public.contacts (id, organization_id, name, phone_number, email) values
        ('${COM_EMAIL}', '${ORG_E}', 'Bia Email', '+5511955443322', 'Bia.Email@Exemplo.com'),
        ('${MESMO_EMAIL_EM_F}', '${ORG_F}', 'Bia em F', null, 'bia.email@exemplo.com')
        on conflict (id) do nothing;
    `);
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG_E}', '${COM_EMAIL}', gen_random_uuid());`);
  });

  it("uma marca pelo telefone e uma pelo e-mail, sem nenhum dos dois em claro", () => {
    expect(marcasDe(ORG_E)).toBe("2");
    expect(
      sql(`
        select count(marca_email) = 1 and count(marca_telefone) = 1
           and bool_and(position(convert_to('bia.email', 'UTF8') in coalesce(marca_email, ''::bytea)) = 0)
          from public.lgpd_marcas_de_apagamento where organization_id = '${ORG_E}';
      `),
    ).toBe("t");
  });

  it("o e-mail casa sem caixa e sem espaço; outro e-mail e outra empresa não", () => {
    expect(desde(ORG_E, "null", null, "  BIA.EMAIL@exemplo.com ")).toBe("t");
    expect(desde(ORG_E, "null", null, "bia.email2@exemplo.com")).toBe("f");
    expect(desde(ORG_F, "null", null, "bia.email@exemplo.com")).toBe("f");
  });

  it("o telefone sem DDI (o ddd+number da Yampi) casa, com ou sem máscara", () => {
    expect(desde(ORG_E, "null", "11955443322", null)).toBe("t");
    expect(desde(ORG_E, "null", "(11) 95544-3322", null)).toBe("t");
    expect(desde(ORG_E, "null", "+5511955443322", null)).toBe("t");
    expect(desde(ORG_E, "null", "11955443323", null)).toBe("f");
  });

  it("a data da marca é o fim do dia em UTC, e a pergunta compara com >=", () => {
    // Anonimizar e perguntar na MESMA transação: `now()` é o instante em que ela começou,
    // então a virada do dia não separa a marca da conferência. Os avisos são medidos a
    // partir do fim daquele dia, e não do relógio: às 23:59, "daqui a 1 minuto" já é amanhã.
    // A sessão acaba sem commit, e nada disto fica gravado.
    const org = "0741a000-0000-4000-8000-000000000012";
    const contato = "0741a000-2222-4000-8000-000000000012";
    const fimDoDia = "date_trunc('day', now(), 'UTC') + interval '1 day'";
    const pergunta = (referencia: string, telefone: string, email: string) =>
      `public.fn_lgpd_titular_apagado_desde('${org}', ${referencia}, ${telefone}, ${email})`;
    const telefone = "'11955440012'";
    const email = "'data@exemplo.com'";
    const saida = sql(`
      begin;
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${org}', 'marca-apagamento-data', 'Marca Data', 'Marca Data');
      insert into public.contacts (id, organization_id, name, phone_number, email)
        values ('${contato}', '${org}', 'Data', '+5511955440012', ${email});
      select public.fn_lgpd_cascade_redact_contact('${org}', '${contato}', gen_random_uuid());
      select json_build_object(
        'marcas', (select count(*) from public.lgpd_marcas_de_apagamento where organization_id = '${org}'),
        'data_no_fim_do_dia', (select bool_and(created_at = ${fimDoDia})
                                 from public.lgpd_marcas_de_apagamento where organization_id = '${org}'),
        'de_antes', ${pergunta("now() - interval '30 days'", telefone, "null")},
        'do_proprio_instante', ${pergunta("now()", telefone, "null")},
        'do_ultimo_segundo_do_dia', ${pergunta(`${fimDoDia} - interval '1 second'`, "null", email)},
        'do_fim_exato_do_dia', ${pergunta(fimDoDia, telefone, "null")},
        'do_dia_seguinte', ${pergunta(`${fimDoDia} + interval '1 second'`, telefone, "null")}
      );
    `);
    expect(JSON.parse(lastLine(saida))).toEqual({
      marcas: 2,
      data_no_fim_do_dia: true,
      // Aviso de antes, do próprio dia (falha fechada) e do fim exato do dia: anterior.
      de_antes: true,
      do_proprio_instante: true,
      do_ultimo_segundo_do_dia: true,
      do_fim_exato_do_dia: true,
      // Aviso do dia seguinte: compra nova.
      do_dia_seguinte: false,
    });
  });

  it("a anonimização trava a organização ANTES de alterar a ficha", () => {
    expect(
      sql(`
        select tgtype & 2 = 2 from pg_trigger
         where tgname = 'trg_lgpd_trava_marca_de_apagamento' and tgrelid = 'public.contacts'::regclass;
      `),
    ).toBe("t");
  });

  it("as funções novas são só do servidor: nem anon nem authenticated as executam", () => {
    const funcoes = [
      "public.fn_lgpd_titular_apagado_desde(uuid,timestamptz,text,text)",
      "public.fn_lgpd_criar_contato_fora_da_marca(uuid,timestamptz,text,text,text,text,jsonb)",
      "public.fn_yampi_gravar_pedido(uuid,text,timestamptz,text,text,uuid,jsonb,jsonb)",
      "public.fn_lgpd_telefone_da_marca(text)",
      "public.fn_lgpd_chave_da_marca(uuid)",
    ];
    for (const f of funcoes) {
      expect(
        sql(`
          select not has_function_privilege('anon', '${f}', 'EXECUTE')
             and not has_function_privilege('authenticated', '${f}', 'EXECUTE')
             and has_function_privilege('service_role', '${f}', 'EXECUTE');
        `),
      ).toBe("t");
    }
    for (const f of ["public.fn_lgpd_trava_marca_de_apagamento()", "public.fn_lgpd_guardar_marca_de_apagamento()"]) {
      expect(
        sql(`
          select not has_function_privilege('anon', '${f}', 'EXECUTE')
             and not has_function_privilege('authenticated', '${f}', 'EXECUTE');
        `),
      ).toBe("t");
    }
  });
});

describe("pedido de quem foi anonimizado não guarda rastreio (migration 9762)", () => {
  const ORG_G = "0741a000-0000-4000-8000-000000000010";
  const DONO_DO_PEDIDO = "0741a000-2222-4000-8000-000000000010";

  it("a cascata, sozinha, zera a coluna e tira tracking_code e tracking_url do payload", () => {
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${ORG_G}', 'marca-apagamento-g', 'Marca G', 'Marca G') on conflict (id) do nothing;
      insert into public.contacts (id, organization_id, name, phone_number)
        values ('${DONO_DO_PEDIDO}', '${ORG_G}', 'Dono do Pedido', '+5511955000010') on conflict (id) do nothing;
      insert into public.orders (organization_id, external_id, external_provider, contact_id, status, total_cents, ordered_at, tracking_code, payload)
        values ('${ORG_G}', 'rastreio-1', 'nuvemshop', '${DONO_DO_PEDIDO}', 'shipped', 1000, now(), 'BR0010SP',
                '{"number":"10","tracking_code":"BR0010SP","tracking_url":"https://rastreio.exemplo/BR0010SP"}');
    `);
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG_G}', '${DONO_DO_PEDIDO}', gen_random_uuid());`);
    expect(
      sql(`
        select is_anonymized and tracking_code is null
           and not (payload ? 'tracking_code') and not (payload ? 'tracking_url')
           and payload->>'number' = '10'
          from public.orders where organization_id = '${ORG_G}' and external_id = 'rastreio-1';
      `),
    ).toBe("t");
  });

  it("o gatilho do rastreio não é executável por ninguém de fora", () => {
    expect(
      sql(`
        select not has_function_privilege('anon', 'public.fn_lgpd_pedido_sem_rastreio()', 'EXECUTE')
           and not has_function_privilege('authenticated', 'public.fn_lgpd_pedido_sem_rastreio()', 'EXECUTE');
      `),
    ).toBe("t");
  });
});

describe("a limpeza do rastreio dos pedidos que já estavam anonimizados (migration 9762)", () => {
  const ORG_H = "0741a000-0000-4000-8000-000000000011";

  /** O `update` da limpeza como a migration o traz. */
  function limpeza(): string {
    const texto = readFileSync(
      join(process.cwd(), "supabase", "migrations", "20261218215800_9762_marca_de_apagamento_email_e_data.sql"),
      "utf8",
    );
    const inicio = texto.indexOf("update public.orders\n   set tracking_code");
    expect(inicio).toBeGreaterThan(-1);
    return texto.slice(inicio, texto.indexOf(";", inicio) + 1);
  }

  it("converge sozinha, sem o gatilho: coluna nula e payload sem as chaves de rastreio", () => {
    // O pedido que já existia antes da migration: gravado sem passar pelo gatilho.
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${ORG_H}', 'marca-apagamento-h', 'Marca H', 'Marca H') on conflict (id) do nothing;
      set session_replication_role = replica;
      insert into public.orders (organization_id, external_id, external_provider, status, total_cents, ordered_at, is_anonymized, tracking_code, payload)
        values ('${ORG_H}', 'antigo-1', 'nuvemshop', 'shipped', 1000, now(), true, 'BR0011SP',
                '{"number":"11","tracking_code":"BR0011SP","tracking_url":"https://rastreio.exemplo/BR0011SP"}');
      set session_replication_role = origin;
    `);
    sql(`set session_replication_role = replica; ${limpeza()} set session_replication_role = origin;`);
    expect(
      sql(`
        select tracking_code is null and not (payload ? 'tracking_code') and not (payload ? 'tracking_url')
               and payload->>'number' = '11'
          from public.orders where organization_id = '${ORG_H}' and external_id = 'antigo-1';
      `),
    ).toBe("t");
  });
});
