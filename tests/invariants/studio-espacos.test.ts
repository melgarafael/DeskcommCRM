import { expect, it } from "vitest";
import { sql } from "./gov-helpers";

it("Studio mantém os mapas na empresa, as conversas privadas e os outros editores intactos", () => {
  const resultado = sql(`
    begin;
    select public.fn_studio_provisionar();
    select public.fn_studio_provisionar();
    do $prova$
    declare
      empresa uuid := gen_random_uuid();
      outra uuid := gen_random_uuid();
      pessoa uuid := gen_random_uuid();
      colega uuid := gen_random_uuid();
      mapa uuid := gen_random_uuid();
      prazo timestamptz;
    begin
      if has_table_privilege('authenticated','studio_spaces','select')
        or has_table_privilege('authenticated','studio_spaces','insert,update,delete')
        or has_table_privilege('anon','studio_spaces','select,insert,update,delete')
        or not has_table_privilege('service_role','studio_spaces','update')
        or not (select relrowsecurity from pg_class where oid='studio_spaces'::regclass) then
        raise exception 'permissões do Studio';
      end if;
      insert into public.organizations(id,slug,legal_name,display_name) values
        (empresa,'studio-a-'||left(empresa::text,8),'Empresa fictícia','Empresa fictícia'),
        (outra,'studio-b-'||left(outra::text,8),'Outra empresa','Outra empresa');
      insert into auth.users(id) values (pessoa),(colega);
      insert into public.studio_spaces(id,organization_id,created_by,name,graph,viewport,connection_style)
      values (mapa,empresa,pessoa,'Teste','{"nodes":[],"edges":[]}','{"x":0,"y":0,"zoom":1}','angular');
      update public.studio_spaces
         set graph='{"nodes":[{"id":"a","position":{"x":347,"y":289},"data":{"label":"Teste"}}],"edges":[]}',
             viewport='{"x":10,"y":20,"zoom":1.25}', updated_at=now()+interval '1 second'
       where organization_id=empresa and id=mapa and updated_at=now();
      if not found then raise exception 'versão vigente recusada'; end if;
      update public.studio_spaces set graph='{}' where organization_id=empresa and id=mapa and updated_at=now();
      if found then raise exception 'versão antiga sobrescreveu o mapa'; end if;
      if not exists(select from public.studio_spaces where organization_id=empresa and id=mapa
        and graph#>'{nodes,0,position}'='{"x":347,"y":289}'::jsonb
        and viewport='{"x":10,"y":20,"zoom":1.25}'::jsonb) then
        raise exception 'posição ou zoom divergente';
      end if;
      prazo := public.fn_anexar_conversa_editor(empresa,pessoa,'studio',mapa,'minha','ok');
      if prazo <> now()+interval '24 hours' then raise exception 'prazo'; end if;
      perform public.fn_anexar_conversa_editor(empresa,colega,'studio',mapa,'outra','ok');
      perform public.fn_anexar_conversa_editor(empresa,pessoa,'automation',mapa,'automação','ok');
      if (select count(*) from public.canvas_ai_histories where resource_id=mapa and surface='studio') <> 2 then
        raise exception 'conversas misturadas';
      end if;
      begin
        perform public.fn_anexar_conversa_editor(outra,pessoa,'studio',mapa,'inválida','ok');
        raise exception 'outra empresa gravou no mapa';
      exception when foreign_key_violation then null;
      end;
      delete from public.studio_spaces where organization_id=empresa and id=mapa;
      if exists(select from public.canvas_ai_histories where resource_id=mapa and surface='studio')
        or not exists(select from public.canvas_ai_histories where resource_id=mapa and surface='automation') then
        raise exception 'limpeza incorreta';
      end if;
    end;
    $prova$;
    select 'studio_conferido';
    rollback;
  `);
  expect(resultado).toContain("studio_conferido");
});
