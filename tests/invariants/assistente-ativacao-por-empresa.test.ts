import { expect, it } from "vitest";

import { sql } from "./gov-helpers";

it("provisiona a operação restrita ao servidor e altera somente a preferência da empresa ativa", () => {
  const resultado = sql(`
    begin;
    select public.fn_studio_provisionar();
    select public.fn_studio_provisionar();
    insert into public.modulos_instalados (modulo) values ('studio')
      on conflict (modulo) do update set estado = 'ativo';
    insert into public.organizations(id, slug, legal_name, display_name, settings) values
      ('c1162222-2222-4222-8222-222222222221', 'teste-ativacao-paineis-a', 'Teste A', 'Teste A', '{"outra":1,"assistente_do_crm":{"extra":2}}'),
      ('c1162222-2222-4222-8222-222222222222', 'teste-ativacao-paineis-b', 'Teste B', 'Teste B', '{}');
    do $prova$
    declare
      a uuid := 'c1162222-2222-4222-8222-222222222221';
      b uuid := 'c1162222-2222-4222-8222-222222222222';
      assinatura text := 'public.fn_studio_configurar_empresa(uuid,boolean)';
      -- A organização nasce com o que os gatilhos de criação semeiam (ex.: llm):
      -- a régua é o estado logo depois do insert, não um literal.
      a_antes jsonb := (select settings from public.organizations where id = 'c1162222-2222-4222-8222-222222222221');
      b_antes jsonb := (select settings from public.organizations where id = 'c1162222-2222-4222-8222-222222222222');
    begin
      if has_function_privilege('anon', assinatura, 'execute')
        or has_function_privilege('authenticated', assinatura, 'execute')
        or not has_function_privilege('service_role', assinatura, 'execute') then
        raise exception 'privilégios da operação de ativação divergentes';
      end if;
      if public.fn_studio_configurar_empresa(a, true) is distinct from true then
        raise exception 'ativação recusada';
      end if;
      if (select settings from public.organizations where id=a) is distinct from
          jsonb_set(a_antes, '{assistente_do_crm,enabled}', 'true'::jsonb)
        or a_antes->'outra' is distinct from '1'::jsonb
        or (select settings from public.organizations where id=b) is distinct from b_antes then
        raise exception 'gravação alterou outra configuração ou outra empresa';
      end if;
      update public.modulos_instalados set estado='suspenso' where modulo='studio';
      if public.fn_studio_configurar_empresa(b, true) is not null
        or (select settings from public.organizations where id=b) is distinct from b_antes then
        raise exception 'módulo suspenso permitiu escrita';
      end if;
      update public.modulos_instalados set estado='ativo' where modulo='studio';
      if public.fn_studio_configurar_empresa(a, false) is distinct from false then
        raise exception 'desativação não confirmada';
      end if;
    end;
    $prova$;
    select 'ativacao_conferida';
    rollback;
  `);
  expect(resultado).toContain("ativacao_conferida");
});
