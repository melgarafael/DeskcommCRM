import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * MÓDULO OPCIONAL `hotelaria` (migration 9636, T1 do plano
 * docs/superpowers/plans/2026-12-03-hotelaria.md).
 *
 * Contra o banco real com o `baseline.sql` aplicado. Cada sonda reaplica a
 * migration (idempotência), instala as tabelas pela provisionadora e desfaz
 * tudo no `rollback`. Duas organizações, A e B, em todas as sondas: o
 * isolamento entre elas é o modo de falha R3 do plano (vazamento entre empresas).
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) throw new Error("TEST_DB_CONTAINER required");
const migrationPath = `supabase/migrations/${readdirSync("supabase/migrations").find((f) => f.endsWith("_9636_modulo_hotelaria.sql"))}`;
// A lista de colunas que a sessão lê é a da 9794, que redefine a provisionadora sem o endereço de recebimento.
const migration = readFileSync(migrationPath, "utf8").replace("adaptador, path_token, mapeamento", "adaptador, mapeamento");
const provisionadora = (sql: string) =>
  /create or replace function public\.fn_hotelaria_provisionar\(\)[\s\S]*?\n\$f\$;/.exec(sql)?.[0];
const a = "ab000000-0000-4000-8000-000000000001", b = "ab000000-0000-4000-8000-000000000002";
const userA = "ab000000-0000-4000-8000-000000000011";
const propA = "ab000000-0000-4000-8000-000000000021", propB = "ab000000-0000-4000-8000-000000000022";
const contactA = "ab000000-0000-4000-8000-000000000031", contactB = "ab000000-0000-4000-8000-000000000032";
const reservaA = "ab000000-0000-4000-8000-000000000041";
const token = (c: string) => c.repeat(40);

function sql(body: string, seed = true): string {
  return execFileSync("docker", ["exec", "-i", container!, "psql", "-U", "postgres", "-d", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1", "-f", "-"], {
    encoding: "utf8", input: `begin;\n${migration}\n${seed ? fixtures : ""}\n${body}\nrollback;`, stdio: ["pipe", "pipe", "pipe"],
  }).trim().split("\n").at(-1)!;
}
const fixtures = `
select public.fn_hotelaria_provisionar();
insert into public.modulos_instalados(modulo,estado) values ('hotelaria','ativo') on conflict (modulo) do update set estado='ativo';
insert into public.organizations(id,slug,legal_name,display_name) values ('${a}','hotelaria-probe-a','A','A'),('${b}','hotelaria-probe-b','B','B');
insert into auth.users(id,email) values ('${userA}','agente@hotelaria.invariant.test');
insert into public.user_organizations(user_id,organization_id,role,accepted_at) values ('${userA}','${a}','agent',now());
insert into public.hotelaria_propriedades(id,organization_id,nome,path_token,segredo_cifrado,credenciais_cifradas)
  values ('${propA}','${a}','Pousada A','${token("a")}','segredo-ficticio-a','credencial-ficticia-a'),
         ('${propB}','${b}','Pousada B','${token("b")}','segredo-ficticio-b',null);
insert into public.contacts(id,organization_id,name) values ('${contactA}','${a}','Hóspede Fictício A'),('${contactB}','${b}','Hóspede Fictício B');
insert into public.hotelaria_reservas(id,organization_id,propriedade_id,external_id,contact_id,status,chegada,saida,observacoes)
  values ('${reservaA}','${a}','${propA}','R-1','${contactA}','confirmada','2026-12-20','2026-12-23','berço no quarto');
`;
function denied(statement: string, code = "42501") {
  return `do $probe$ begin begin ${statement}; exception when sqlstate '${code}' then return; end; raise exception 'Expected SQLSTATE ${code}'; end $probe$; select 'ok';`;
}
function asUser(user: string, statement: string) {
  return `set local role authenticated; select set_config('request.jwt.claims','{"sub":"${user}"}',true); ${statement}`;
}
const reserva = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ external_id: "R-2", contact_id: contactA, status: "confirmada", chegada: "2026-12-24", saida: "2026-12-26", ...extra });
const eventos = JSON.stringify([
  { tipo: "hotelaria.reserva_confirmada", contact_id: contactA, payload: { external_id: "R-2" } },
  { tipo: "hotelaria.datas_alteradas", contact_id: contactA, payload: { external_id: "R-2" } },
]);
const gravar = (reservaJson: string, esperado: string, eventosJson = eventos) =>
  `public.fn_hotelaria_gravar_reserva('${a}','${propA}','${reservaJson}'::jsonb,${esperado},'${eventosJson}'::jsonb)`;
const eventosDeA = `(select count(*) from public.event_log where organization_id='${a}' and event_type like 'hotelaria.%' and entity_kind='contact' and entity_id='${contactA}')`;

describe("Hotelaria — SQL opcional e fronteira entre organizações", () => {
  it("a migration não cria tabela nenhuma sem instalar o módulo, reaplica sem erro e está no baseline", () => {
    expect(readFileSync("supabase/baseline.sql", "utf8")).toContain(migration.split("\n").slice(1).join("\n"));
    const m9794 = readdirSync("supabase/migrations").find((f) => /_9794_/.test(f));
    expect(provisionadora(readFileSync(`supabase/migrations/${m9794}`, "utf8"))).toBe(provisionadora(migration));
    expect(sql(`${migration}\nselect to_regclass('public.hotelaria_propriedades') is null and to_regclass('public.hotelaria_reservas') is null and to_regclass('public.hotelaria_recebimentos') is null;`, false)).toBe("t");
  });

  it("a instalação pela porta oficial (fn_modulo_instalar) cria as tabelas e o módulo fica ativo", () => {
    expect(sql(`insert into auth.users(id,email) values ('${userA}','admin@hotelaria.invariant.test');
      insert into public.platform_admins(user_id, granted_by, scope, mfa_required, reason) values ('${userA}','${userA}','full',false,'Teste do módulo hotelaria') on conflict (user_id) do update set revoked_at=null, scope='full';
      select public.fn_modulo_instalar('${userA}', gen_random_uuid(), 'hotelaria');
      select to_regclass('public.hotelaria_reservas') is not null
        and exists(select 1 from public.modulos_instalados where modulo='hotelaria' and estado='ativo');`, false)).toBe("t");
  });

  it("isolamento entre duas organizações: a sessão de A lê só a propriedade de A", () => {
    // Contagem positiva antes da recusa: isolamento por ausência de fixture não vale.
    expect(sql(asUser(userA, "select count(id) from public.hotelaria_propriedades;"))).toBe("1");
    expect(sql(asUser(userA, `select count(id) from public.hotelaria_propriedades where organization_id='${b}';`))).toBe("0");
    expect(sql(asUser(userA, "select count(*) from public.hotelaria_reservas;"))).toBe("1");
    const recibos = `insert into public.hotelaria_recebimentos(organization_id,propriedade_id,origem,chave,estado) values ('${a}','${propA}','webhook','k-a','processado'),('${b}','${propB}','webhook','k-b','processado');`;
    expect(sql(`${recibos} ${asUser(userA, "select count(*) from public.hotelaria_recebimentos;")}`)).toBe("1");
    expect(sql(`${recibos} ${asUser(userA, `select count(*) from public.hotelaria_recebimentos where organization_id='${b}';`)}`)).toBe("0");
  });

  it("a sessão não lê segredo_cifrado, credenciais_cifradas, path_token nem amostra", () => {
    for (const coluna of ["segredo_cifrado", "credenciais_cifradas", "path_token", "amostra"]) {
      expect(sql(asUser(userA, denied(`perform ${coluna} from public.hotelaria_propriedades`)))).toBe("ok");
    }
    // Controle positivo: a coluna liberada a mesma sessão lê.
    expect(sql(asUser(userA, "select nome from public.hotelaria_propriedades;"))).toBe("Pousada A");
  });

  it("a sessão não escreve em nenhuma das três", () => {
    expect(sql(asUser(userA, denied(`update public.hotelaria_propriedades set nome='X' where id='${propA}'`)))).toBe("ok");
    expect(sql(asUser(userA, denied(`insert into public.hotelaria_propriedades(organization_id,nome,path_token,segredo_cifrado) values ('${a}','X','${token("c")}','s')`)))).toBe("ok");
    expect(sql(asUser(userA, denied(`update public.hotelaria_reservas set status='cancelada' where id='${reservaA}'`)))).toBe("ok");
    expect(sql(asUser(userA, denied(`delete from public.hotelaria_reservas where id='${reservaA}'`)))).toBe("ok");
    expect(sql(asUser(userA, denied(`insert into public.hotelaria_recebimentos(organization_id,propriedade_id,origem,estado,erro) values ('${a}','${propA}','api','recusado','x')`)))).toBe("ok");
  });

  it("FK composta recusa reserva com propriedade ou contato de outra organização", () => {
    expect(sql(denied(`insert into public.hotelaria_reservas(organization_id,propriedade_id,external_id,status,chegada,saida) values ('${a}','${propB}','R-9','confirmada','2026-12-20','2026-12-21')`, "23503"))).toBe("ok");
    expect(sql(denied(`insert into public.hotelaria_reservas(organization_id,propriedade_id,external_id,contact_id,status,chegada,saida) values ('${a}','${propA}','R-9','${contactB}','confirmada','2026-12-20','2026-12-21')`, "23503"))).toBe("ok");
  });

  it("saida < chegada é recusada", () => {
    expect(sql(denied(`insert into public.hotelaria_reservas(organization_id,propriedade_id,external_id,status,chegada,saida) values ('${a}','${propA}','R-9','confirmada','2026-12-20','2026-12-19')`, "23514"))).toBe("ok");
  });

  it("status fora do vocabulário é recusado", () => {
    expect(sql(denied(`update public.hotelaria_reservas set status='checked_in' where id='${reservaA}'`, "23514"))).toBe("ok");
  });

  it("saldo negativo (crédito do hóspede) é aceito; valor total negativo não", () => {
    expect(sql(`update public.hotelaria_reservas set valor_em_aberto_cents=-5000 where id='${reservaA}'; select valor_em_aberto_cents from public.hotelaria_reservas where id='${reservaA}';`)).toBe("-5000");
    expect(sql(denied(`update public.hotelaria_reservas set valor_total_cents=-1 where id='${reservaA}'`, "23514"))).toBe("ok");
  });

  it("a amostra não sobrevive ao fim da captura", () => {
    expect(sql(denied(`update public.hotelaria_propriedades set amostra='{"x":1}', capturando_amostra=false where id='${propA}'`, "23514"))).toBe("ok");
  });

  it("dois recibos processados com a mesma chave na mesma propriedade: o segundo é 23505", () => {
    const recibo = `insert into public.hotelaria_recebimentos(organization_id,propriedade_id,origem,chave,estado) values ('${a}','${propA}','webhook','chave-1','processado')`;
    expect(sql(`${recibo}; ${denied(recibo, "23505")}`)).toBe("ok");
    // O repetido com a mesma chave entra: a unicidade vale só para o processado.
    expect(sql(`${recibo}; insert into public.hotelaria_recebimentos(organization_id,propriedade_id,origem,chave,estado) values ('${a}','${propA}','webhook','chave-1','repetido'); select 'ok';`)).toBe("ok");
  });

  it("recusado sem chave entra; recusado com chave não", () => {
    expect(sql(`insert into public.hotelaria_recebimentos(organization_id,propriedade_id,origem,estado,erro) values ('${a}','${propA}','webhook','recusado','campo chegada faltou'); select 'ok';`)).toBe("ok");
    expect(sql(denied(`insert into public.hotelaria_recebimentos(organization_id,propriedade_id,origem,chave,estado) values ('${a}','${propA}','webhook','k','recusado')`, "23514"))).toBe("ok");
    expect(sql(denied(`insert into public.hotelaria_recebimentos(organization_id,propriedade_id,origem,estado) values ('${a}','${propA}','webhook','processado')`, "23514"))).toBe("ok");
  });

  it("fn_hotelaria_gravar_reserva emite um event_log por item e nada quando o CAS perde", () => {
    // Insere (p_esperado nulo): 2 eventos → 2 linhas em event_log, entity_kind 'contact'.
    expect(sql(`set local role service_role; select ${gravar(reserva(), "null")} ? 'reserva_id'; reset role; select ${eventosDeA};`)).toBe("2");
    // Inserir de novo a mesma reserva (outro processo chegou primeiro): conflito, 0 eventos.
    expect(sql(`set local role service_role; select ${gravar(reserva(), "null")}; select ${gravar(reserva(), "null")}->>'conflito'; `)).toBe("true");
    expect(sql(`set local role service_role; select ${gravar(reserva(), "null")}; select ${gravar(reserva(), "null")}; reset role; select ${eventosDeA};`)).toBe("2");
    // Atualiza com a updated_at gravada: vence e emite.
    expect(sql(`set local role service_role;
      select ${gravar(reserva(), "null", "[]")};
      select ${gravar(reserva({ status: "hospedada" }), "(select updated_at from public.hotelaria_reservas where external_id='R-2')")} ? 'reserva_id';
      reset role; select (select status from public.hotelaria_reservas where external_id='R-2') || ':' || ${eventosDeA};`)).toBe("hospedada:2");
    // p_esperado errado: {"conflito": true}, nada muda e 0 eventos.
    expect(sql(`set local role service_role;
      select ${gravar(reserva(), "null", "[]")};
      select ${gravar(reserva({ status: "cancelada" }), "'2000-01-01T00:00:00Z'::timestamptz")}->>'conflito';
      reset role; select (select status from public.hotelaria_reservas where external_id='R-2') || ':' || ${eventosDeA};`)).toBe("confirmada:0");
  });

  it("volta inteira do CAS: o updated_at lido pelo cliente, intacto, vence; truncado em milissegundos perde", () => {
    // Aviso 1 da T1. `to_json(updated_at)` é a forma exata que o PostgREST
    // devolve ao supabase-js (`…T10:00:00.123456+00:00`), e é ela que a
    // ingestão repassa como `p_esperado`. Os microssegundos são fixados para o
    // controle negativo não depender da sorte do relógio.
    expect(sql(`set local role service_role;
      select ${gravar(reserva(), "null", "[]")};
      reset role;
      update public.hotelaria_reservas set updated_at='2026-12-10T10:00:00.123456Z' where external_id='R-2';
      set local role service_role;
      select to_json(updated_at)#>>'{}' as lido from public.hotelaria_reservas where external_id='R-2' \\gset
      select coalesce(${gravar(reserva({ status: "hospedada" }), "'2026-12-10T10:00:00.123Z'::timestamptz")}->>'conflito', 'venceu') as truncado \\gset
      select ${gravar(reserva({ status: "hospedada" }), ":'lido'::timestamptz")}->>'updated_at' as devolvido \\gset
      select coalesce(${gravar(reserva({ status: "finalizada" }), ":'devolvido'::timestamptz")}->>'conflito', 'venceu') as segunda \\gset
      reset role;
      select :'lido' || '|' || :'truncado' || '|' || :'segunda' || '|' || (select status from public.hotelaria_reservas where external_id='R-2');`))
      .toBe("2026-12-10T10:00:00.123456+00:00|true|venceu|finalizada");
  });

  it("o reserva_id de cada evento é o id da linha gravada, mesmo na reserva nova", () => {
    const comPlaceholder = JSON.stringify([
      { tipo: "hotelaria.reserva_confirmada", contact_id: contactA, payload: { reserva_id: null, status: "confirmada" } },
    ]);
    expect(sql(`set local role service_role;
      select ${gravar(reserva(), "null", comPlaceholder)}->>'reserva_id' as gravada \\gset
      reset role;
      select (select count(*) from public.event_log where organization_id='${a}' and event_type='hotelaria.reserva_confirmada'
        and payload->>'reserva_id' = :'gravada' and payload->>'status' = 'confirmada')::text
        || ':' || (select count(*) from public.hotelaria_reservas where id = (:'gravada')::uuid and external_id='R-2')::text;`)).toBe("1:1");
  });

  it("fn_hotelaria_gravar_reserva recusa evento fora de hotelaria.* e contato de outra organização, sem gravar", () => {
    const foraDoVocabulario = JSON.stringify([{ tipo: "lead.won", contact_id: contactA, payload: {} }]);
    expect(sql(`set local role service_role; ${denied(`perform ${gravar(reserva(), "null", foraDoVocabulario)}`, "22023")}`)).toBe("ok");
    const contatoDeB = JSON.stringify([{ tipo: "hotelaria.checkin", contact_id: contactB, payload: {} }]);
    expect(sql(`set local role service_role; ${denied(`perform ${gravar(reserva(), "null", contatoDeB)}`, "23503")} reset role; select count(*) from public.hotelaria_reservas where external_id='R-2';`)).toBe("0");
  });

  it("fn_hotelaria_gravar_reserva sem o módulo instalado é recusada", () => {
    expect(sql(`set local role service_role; ${denied(`perform ${gravar(reserva(), "null")}`, "22023")}`, false)).toBe("ok");
  });

  it("anonimizar o contato apaga observacoes e a amostra da organização; a outra organização fica intacta", () => {
    expect(sql(`update public.hotelaria_propriedades set capturando_amostra=true, amostra='{"guest":"Fulana"}', amostra_em=now() where id in ('${propA}','${propB}');
      update public.contacts set is_anonymized=true, anonymized_at=now() where id='${contactA}';
      select (select observacoes is null and contact_id='${contactA}' from public.hotelaria_reservas where id='${reservaA}')
        and (select amostra is null and not capturando_amostra from public.hotelaria_propriedades where id='${propA}')
        and (select amostra is not null from public.hotelaria_propriedades where id='${propB}');`)).toBe("t");
  });

  for (const role of ["anon", "authenticated"]) {
    it(`${role} não executa fn_hotelaria_gravar_reserva nem fn_hotelaria_provisionar`, () => {
      expect(sql(`set local role ${role}; ${denied("perform public.fn_hotelaria_provisionar()")}`)).toBe("ok");
      expect(sql(`set local role ${role}; ${denied(`perform ${gravar(reserva(), "null")}`)}`)).toBe("ok");
    });
  }

  it("a provisionadora roda duas vezes pelo service_role", () => {
    expect(sql("set local role service_role; select public.fn_hotelaria_provisionar(); select public.fn_hotelaria_provisionar(); select 'ok';", false)).toBe("ok");
  });
});
