import { expect, it } from "vitest";
import { sql } from "./gov-helpers";

it("limita o histórico privado por superfície e expira a conversa sem renovar a cada resposta", () => {
  const resultado = sql(`
    begin;
    select public.fn_studio_provisionar();
    insert into public.organizations(id,slug,legal_name,display_name) values
      ('11770000-0000-4000-8000-000000000001','teste-historico-editor','Empresa fictícia','Empresa fictícia');
    insert into auth.users(id) values ('11770000-0000-4000-8000-000000000002');
    do $prova$
    declare
      org uuid := '11770000-0000-4000-8000-000000000001';
      pessoa uuid := '11770000-0000-4000-8000-000000000002';
      recurso uuid := '11770000-0000-4000-8000-000000000003';
      primeira timestamptz;
      msgs jsonb;
      assinatura text := 'fn_anexar_conversa_editor(uuid,uuid,text,uuid,text,text)';
    begin
      if has_table_privilege('authenticated','canvas_ai_histories','select')
         or has_function_privilege('anon',assinatura,'execute')
         or has_function_privilege('authenticated',assinatura,'execute')
         or not has_function_privilege('service_role',assinatura,'execute') then
        raise exception 'histórico acessível fora da rota autorizada';
      end if;
      primeira := fn_anexar_conversa_editor(org,pessoa,'followup',recurso,'pergunta','resposta');
      if primeira <> now() + interval '24 hours' then raise exception 'prazo incorreto'; end if;
      update canvas_ai_histories set expires_at = primeira - interval '1 hour' where organization_id = org;
      for i in 1..7 loop
        perform fn_anexar_conversa_editor(org,pessoa,'followup',recurso,'pergunta '||i,repeat('x',2100));
      end loop;
      select messages into strict msgs from canvas_ai_histories where organization_id=org
        and expires_at=primeira - interval '1 hour';
      if jsonb_array_length(msgs)<>12 or msgs->0->>'content'<>'pergunta 2'
         or length(msgs->11->>'content')<>2000 then raise exception 'limites do histórico incorretos'; end if;
      perform fn_anexar_conversa_editor(org,pessoa,'automation',recurso,'outra superfície','outra resposta');
      update canvas_ai_histories set expires_at=now() where organization_id=org and surface='followup';
      perform fn_anexar_conversa_editor(org,pessoa,'followup',recurso,'nova pergunta','nova resposta');
      select messages into strict msgs from canvas_ai_histories where organization_id=org and surface='followup';
      if jsonb_array_length(msgs)<>2 or msgs->0->>'content'<>'nova pergunta' then
        raise exception 'conversa vencida reapareceu';
      end if;
    end;
    $prova$;
    select 'historico_conferido';
    rollback;
  `);
  expect(resultado).toContain("historico_conferido");
});
