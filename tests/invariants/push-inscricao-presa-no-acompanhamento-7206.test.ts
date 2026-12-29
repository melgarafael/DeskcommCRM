import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * #7206 — por que a rota de push não grava durante o acompanhamento, e por que a
 * recuperação da linha presa precisa do service role. Quem recusa é a RLS de
 * verdade; o teste da rota só a imita.
 */
const PESSOA = "72060000-0000-4000-8000-000000000001";
const SESSAO = "72060000-0000-4000-8000-000000000002";
const PROPRIA = "72060000-0000-4000-8000-000000000003";
const CLIENTE = "72060000-0000-4000-8000-000000000004";
const APARELHO = "https://push.invariant.test/7206-aparelho";

const claims = `select set_config('request.jwt.claims','{"sub":"${PESSOA}","session_id":"${SESSAO}","aal":"aal1"}',true);`;
const confere = (condicao: string) =>
  `do $$ begin if (${condicao}) is distinct from true then raise exception 'falhou'; end if; end $$;`;
const upsert = (org: string) => `insert into push_subscriptions(organization_id,user_id,endpoint,p256dh,auth)
  values('${org}','${PESSOA}','${APARELHO}','k','a')
  on conflict(endpoint) do update set organization_id=excluded.organization_id, user_id=excluded.user_id`;
const recusadoPelaRls = `do $$ begin
  begin ${upsert(PROPRIA)}; raise exception 'a escrita passou';
  exception when insufficient_privilege then null; end;
end $$;`;

/** A pessoa é da PROPRIA; a linha nasceu num acompanhamento do CLIENTE, já encerrado. */
const linhaPresa = `begin;
insert into auth.users(id,email) values('${PESSOA}','push-7206@invariant.test');
insert into auth.sessions(id,user_id,aal) values('${SESSAO}','${PESSOA}','aal1');
insert into organizations(id,slug,display_name,legal_name) values
  ('${PROPRIA}','push-7206-propria','P','P'),('${CLIENTE}','push-7206-cliente','C','C');
insert into user_organizations(organization_id,user_id,role,accepted_at) values('${PROPRIA}','${PESSOA}','admin',now());
insert into platform_admins(user_id,granted_by,scope,mfa_required,reason) values('${PESSOA}','${PESSOA}','full',false,'teste');
select fn_start_support('${PESSOA}','${SESSAO}','${CLIENTE}','${PROPRIA}','full',3600);
${claims}
set local role authenticated;
${upsert(CLIENTE)};
reset role;
select fn_end_support('${PESSOA}','${SESSAO}');
${claims}`;

function prova(corpo: string) {
  expect(sql(`${linhaPresa}\n${corpo}\nrollback; select 'provado';`)).toContain("provado");
}

describe("inscrição de push gravada num acompanhamento que terminou", () => {
  it("some para o dono, e o upsert dele é recusado com 42501", () =>
    prova(`set local role authenticated;
      ${confere(`not exists(select 1 from push_subscriptions where endpoint='${APARELHO}')`)}
      ${recusadoPelaRls}`));

  it("trazida pelo service role para a empresa da pessoa, o mesmo upsert passa", () =>
    prova(`set local role service_role;
      update push_subscriptions set organization_id='${PROPRIA}'
        where endpoint='${APARELHO}' and user_id='${PESSOA}' and organization_id='${CLIENTE}';
      set local role authenticated;
      ${upsert(PROPRIA)};
      ${confere(`(select organization_id='${PROPRIA}' from push_subscriptions where endpoint='${APARELHO}')`)}`));
});
