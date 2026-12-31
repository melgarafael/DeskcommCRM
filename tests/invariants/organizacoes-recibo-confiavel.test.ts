import { describe, it, expect } from "vitest";
import { sql } from "./gov-helpers";

const actor = "f2190000-0000-4000-8000-000000000001";
const attacker = "f2190000-0000-4000-8000-000000000002";
const org = "f2190000-0000-4000-8000-000000000003";
const victim = "f2190000-0000-4000-8000-000000000004";
const key = "f2190000-0000-4000-8000-000000000005";
const endpoint = `/api/v1/admin/tenants:${actor}`;
const call = `public.fn_create_tenant_with_owner('${actor}','${key}','{"display_name":"Recibo","slug":"recibo-0219","plan":"standard"}', 'abcd')`;
const seed = `begin;
insert into auth.users(id,email) values ('${actor}','owner-0219@invariant.test'),('${attacker}','attacker-0219@invariant.test');
insert into public.platform_admins(user_id,granted_by,scope,mfa_required,reason) values ('${actor}','${actor}','full',false,'Local invariant fixture');
insert into public.organizations(id,slug,display_name,legal_name) values ('${org}','attacker-0219','Attacker','Attacker'),('${victim}','victim-0219','Victim','Victim');
insert into public.user_organizations(organization_id,user_id,role,accepted_at) values ('${org}','${attacker}','viewer',now());`;
const receipt = `(organization_id,key,endpoint,request_hash,status_code,response_body)`;
function prove(body: string) { expect(sql(`${seed}\n${body}\nrollback; select 'proved';`)).toContain("proved"); }

describe("recibo administrativo só tem autoridade quando produzido pelo servidor", () => {
  it("recibo anterior forjado não escolhe alvo; criação e replay confiáveis conservam org, convite e instante", () => prove(`
    insert into public.idempotency_keys ${receipt} values ('${org}','${key}','${endpoint}',decode('abcd','hex'),201,
      jsonb_build_object('id','${victim}','invite_id','${key}','issued_at',9999999999));
    do $$ declare r jsonb; again jsonb; begin
      r := ${call}; again := ${call};
      if r->>'id' in ('${victim}','${org}') or not (r->>'created')::boolean then raise exception 'forged receipt trusted'; end if;
      if again <> r || jsonb_build_object('created',false) then raise exception 'unstable replay'; end if;
      if (select count(*) from public.idempotency_keys where key='${key}' and tenant_creation_trusted) <> 1 then raise exception 'missing trusted provenance'; end if;
      if not exists(select 1 from public.idempotency_keys where organization_id='${org}' and key='${key}' and not tenant_creation_trusted) then raise exception 'old receipt destroyed'; end if;
    end $$;`));

  // Cada papel tenta as cinco operações sobre recibos que EXISTEM na própria organização: sem a
  // linha, "não leu" e "não alterou" passariam por falta de dado.
  it.each(["authenticated", "anon"])("%s não lê, grava, altera, apaga nem trunca recibo nenhum", (papel) => prove(`
    insert into public.idempotency_keys (organization_id,key,endpoint,request_hash,status_code,response_body,tenant_creation_trusted) values
      ('${org}','trusted','${endpoint}',decode('abcd','hex'),201,'{}',true),('${org}','normal','mcp:crm_send_whatsapp_message',decode('abcd','hex'),202,'{}',false);
    set local role ${papel}; select set_config('request.jwt.claims','{"sub":"${attacker}"}',true);
    do $$ declare comando text; begin
      foreach comando in array array[
        'select 1 from public.idempotency_keys',
        'insert into public.idempotency_keys ${receipt} values (''${org}'',''novo'',''ordinary'',decode(''abcd'',''hex''),201,''{}'')',
        'update public.idempotency_keys set status_code=200',
        'delete from public.idempotency_keys',
        'truncate public.idempotency_keys'] loop
        begin execute comando; exception when insufficient_privilege then continue; end;
        raise exception 'permitido: %', comando;
      end loop;
    end $$;`));

  it("nenhum privilégio de tabela ou de coluna sobra para papel de API", () => {
    expect(sql(`select count(*) from pg_class c, aclexplode(c.relacl) a left join pg_roles r on r.oid=a.grantee
      where c.oid='public.idempotency_keys'::regclass and (a.grantee=0 or r.rolname in ('anon','authenticated'));`)).toBe("0");
    expect(sql(`select count(*) from unnest(array['anon','authenticated']) p
      where has_any_column_privilege(p,'public.idempotency_keys','select,insert,update,references');`)).toBe("0");
  });

  it("o servidor grava, lê, altera e apaga o recibo", () => prove(`
    set local role service_role;
    do $$ declare n integer; begin
      insert into public.idempotency_keys ${receipt} values ('${org}','servidor','ordinary',decode('abcd','hex'),202,'{"ok":true}');
      if (select response_body->>'ok' from public.idempotency_keys where key='servidor') is distinct from 'true' then raise exception 'read broken'; end if;
      update public.idempotency_keys set status_code=200 where key='servidor';
      get diagnostics n = row_count; if n <> 1 then raise exception 'update broken'; end if;
      delete from public.idempotency_keys where key='servidor';
      get diagnostics n = row_count; if n <> 1 then raise exception 'delete broken'; end if;
    end $$;`));
});
