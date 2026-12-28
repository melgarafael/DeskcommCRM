import { expect, it } from "vitest";
import { sql } from "./gov-helpers";

it("provisiona uma tabela privada e conserva o prazo que o cron usa na poda", () => {
  const resultado = sql(`
    begin;
    select public.fn_studio_provisionar();
    select public.fn_studio_provisionar();
    do $teste$
    declare org uuid:=gen_random_uuid(); pessoa uuid:=gen_random_uuid(); plano uuid:=gen_random_uuid(); prazo timestamptz;
    begin
      if not (select relrowsecurity from pg_class where oid='public.assistant_plan_progress'::regclass)
        or not exists (select from pg_policy where polrelid='public.assistant_plan_progress'::regclass and not polpermissive)
        or has_table_privilege('authenticated','public.assistant_plan_progress','select,insert,update,delete')
        or has_table_privilege('anon','public.assistant_plan_progress','select,insert,update,delete') then
        raise exception 'progresso acessível fora da rota';
      end if;
      insert into organizations(id,slug,legal_name,display_name) values(org,org::text,'Empresa QA','Empresa QA');
      insert into auth.users(id) values(pessoa);
      insert into assistant_plan_progress(organization_id,user_id,plan_id,plan,state) values(org,pessoa,plano,'{}','ready') returning expires_at into prazo;
      update assistant_plan_progress set state='checking' where organization_id=org and user_id=pessoa and plan_id=plano;
      if prazo<>now()+interval '7 days' or not exists(select from assistant_plan_progress where organization_id=org and user_id=pessoa and plan_id=plano and expires_at=prazo) then raise exception 'prazo alterado'; end if;
      insert into assistant_plan_progress(organization_id,user_id,plan_id,plan,state,expires_at)
        values(org,pessoa,gen_random_uuid(),'{}','done',now()-interval '1 second');
      delete from assistant_plan_progress where expires_at<now();
      if (select count(*) from assistant_plan_progress where organization_id=org and user_id=pessoa)<>1
        or not exists(select from assistant_plan_progress where organization_id=org and user_id=pessoa and plan_id=plano)
        then raise exception 'retenção removeu plano válido ou manteve plano vencido'; end if;
      delete from auth.users where id=pessoa;
      if exists(select from assistant_plan_progress where user_id=pessoa) then raise exception 'registro órfão'; end if;
    end;
    $teste$;
    select 'progresso_conferido';
    rollback;
  `);
  expect(resultado).toContain("progresso_conferido");
});
