import { expect, it } from "vitest";
import { sql } from "./gov-helpers";

it("reinstalar o assistente preserva o mapa, a conversa e o passo pendente do operador", () => {
  const resultado = sql(`
    begin;
    select public.fn_studio_provisionar();
    do $teste$
    declare
      empresa uuid := gen_random_uuid();
      pessoa uuid := gen_random_uuid();
      mapa uuid := gen_random_uuid();
      plano uuid := gen_random_uuid();
      prazo timestamptz;
      definicao text := pg_get_functiondef('public.fn_studio_provisionar()'::regprocedure);
    begin
      -- Uma tabela que sobrou de outra instalação não prova que a próxima vai criá-la.
      if position('public.studio_spaces' in definicao) = 0
         or position('public.assistant_plan_progress' in definicao) = 0
         or position('public.canvas_ai_histories' in definicao) = 0 then
        raise exception 'instalação incompleta do assistente';
      end if;

      insert into public.organizations(id,slug,legal_name,display_name)
        values (empresa,empresa::text,'Empresa de teste','Empresa de teste');
      insert into auth.users(id) values (pessoa);
      insert into public.studio_spaces(id,organization_id,created_by,name,graph,viewport,connection_style)
        values (mapa,empresa,pessoa,'Mapa','{"nodes":[],"edges":[]}','{"zoom":1}','angular');
      prazo := public.fn_anexar_conversa_editor(empresa,pessoa,'studio',mapa,'Pergunta','Resposta');
      insert into public.assistant_plan_progress(organization_id,user_id,plan_id,plan,state)
        values (empresa,pessoa,plano,'{"passo":2}','checking');

      perform public.fn_studio_provisionar();
      if not exists (select from public.studio_spaces where organization_id=empresa and id=mapa and name='Mapa')
        or not exists (select from public.canvas_ai_histories where organization_id=empresa
          and user_id=pessoa and surface='studio' and studio_space_id=mapa and expires_at=prazo
          and jsonb_array_length(messages)=2)
        or not exists (select from public.assistant_plan_progress where organization_id=empresa
          and user_id=pessoa and plan_id=plano and state='checking' and plan='{"passo":2}'::jsonb
          and expires_at=now()+interval '7 days') then
        raise exception 'dados perdidos ao reinstalar';
      end if;
    end;
    $teste$;
    select 'mapa_e_plano_conferidos';
    rollback;
  `);
  expect(resultado).toContain("mapa_e_plano_conferidos");
});
