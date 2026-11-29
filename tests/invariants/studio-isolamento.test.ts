import { beforeAll, describe, expect, it } from "vitest";
import {
  GOV_ORG,
  GOV_MANAGER,
  GOV_AGENT_A,
  GOV_VIEWER,
  countAs,
  writeCountAs,
  seedGov,
  sql,
  lastLine,
} from "./gov-helpers";

const SPACE = "cccccccc-9032-4000-8000-000000000001";
const OTHER_ORG = "cccccccc-9032-4000-8000-000000000002";
const OTHER_SPACE = "cccccccc-9032-4000-8000-000000000003";
const claims = `set local role authenticated; select set_config('request.jwt.claims','{"sub":"${GOV_MANAGER}","role":"authenticated"}',true);`;

beforeAll(() => {
  sql("select public.fn_studio_provisionar();");
  seedGov();
  sql(`insert into public.organizations(id,display_name,slug) values ('${OTHER_ORG}','Studio isolamento','studio-isolamento-9032') on conflict(id) do nothing;
    insert into public.studio_spaces(id,organization_id,name,created_by) values
    ('${SPACE}','${GOV_ORG}','Espaço do teste','${GOV_MANAGER}'),
    ('${OTHER_SPACE}','${OTHER_ORG}','Outro espaço','${GOV_MANAGER}') on conflict(id) do nothing;`);
});

describe("Studio visual — isolamento e prazo", () => {
  it("manager não lê nem altera o espaço de outra organização", () => {
    expect(
      countAs(GOV_MANAGER, `select count(*) from public.studio_spaces where id='${OTHER_SPACE}'`),
    ).toBe(0);
    expect(
      writeCountAs(
        GOV_MANAGER,
        `update public.studio_spaces set name='inválido' where id='${OTHER_SPACE}'`,
      ),
    ).toBe(0);
    expect(
      countAs(GOV_MANAGER, `select count(*) from public.studio_spaces where id='${SPACE}'`),
    ).toBe(1);
  });
  it.each([GOV_AGENT_A, GOV_VIEWER])("papel abaixo de manager não lê espaços: %s", (user) => {
    expect(countAs(user, `select count(*) from public.studio_spaces where id='${SPACE}'`)).toBe(0);
    expect(writeCountAs(user, `delete from public.studio_spaces where id='${SPACE}'`)).toBe(0);
  });
  it("mensagens seguintes não renovam o prazo da conversa", () => {
    const result = sql(`begin;
      insert into public.canvas_ai_histories(organization_id,surface,resource_id,messages,started_at,expires_at)
      values ('${GOV_ORG}','studio','${SPACE}','[]',now()-interval '1 hour',now()+interval '23 hours')
      on conflict(organization_id,surface,resource_id) do update set started_at=excluded.started_at,expires_at=excluded.expires_at;
      ${claims}
      select public.fn_salvar_historico_canvas('${GOV_ORG}','studio','${SPACE}','[{"role":"user","content":"Olá"}]');
      select public.fn_salvar_historico_canvas('${GOV_ORG}','studio','${SPACE}','[{"role":"user","content":"Outro pedido"}]');
      select (expires_at=now()+interval '23 hours')::text from public.canvas_ai_histories where resource_id='${SPACE}';
      rollback;`);
    expect(result).toContain("true");
  });
  it("manager não altera o relógio nem insere histórico diretamente pela tabela", () => {
    expect(() =>
      sql(
        `begin; ${claims} update public.canvas_ai_histories set started_at=now()+interval '2 days', expires_at=now()+interval '3 days' where resource_id='${SPACE}'; rollback;`,
      ),
    ).toThrow(/permission denied/i);
    expect(() =>
      sql(
        `begin; ${claims} insert into public.canvas_ai_histories(organization_id,surface,resource_id) values ('${GOV_ORG}','studio','${SPACE}'); rollback;`,
      ),
    ).toThrow(/permission denied/i);
  });
  it("manager lê o histórico da própria empresa e não vê o da vizinha", () => {
    sql(`insert into public.canvas_ai_histories(organization_id,surface,resource_id)
      values ('${GOV_ORG}','studio','${SPACE}'), ('${OTHER_ORG}','studio','${OTHER_SPACE}') on conflict do nothing;`);
    expect(countAs(GOV_MANAGER, `select count(*) from public.canvas_ai_histories where resource_id='${SPACE}'`)).toBe(1);
    expect(countAs(GOV_MANAGER, `select count(*) from public.canvas_ai_histories where resource_id='${OTHER_SPACE}'`)).toBe(0);
    expect(writeCountAs(GOV_MANAGER, `delete from public.canvas_ai_histories where resource_id='${OTHER_SPACE}'`)).toBe(0);
  });
  it("o RPC não escreve no recurso de outra organização", () => {
    expect(() =>
      sql(
        `begin; ${claims} select public.fn_salvar_historico_canvas('${OTHER_ORG}','studio','${OTHER_SPACE}','[]'); rollback;`,
      ),
    ).toThrow();
  });
  it("apagar o criador preserva o espaço compartilhado", () => {
    const user = "cccccccc-9032-4000-8000-000000000004";
    const result = sql(`begin;
      insert into auth.users(id,email) values ('${user}','studio-lifecycle@invariant.test');
      update public.studio_spaces set created_by='${user}' where id='${SPACE}';
      delete from auth.users where id='${user}';
      select (created_by is null)::text from public.studio_spaces where id='${SPACE}'; rollback;`);
    expect(result).toContain("true");
  });
  it("excluir espaço limpa o histórico na mesma transação", () => {
    const result = sql(`begin;
      insert into public.canvas_ai_histories(organization_id,surface,resource_id) values ('${GOV_ORG}','studio','${SPACE}') on conflict do nothing;
      delete from public.studio_spaces where id='${SPACE}';
      select count(*) from public.canvas_ai_histories where organization_id='${GOV_ORG}' and surface='studio' and resource_id='${SPACE}'; rollback;`);
    // A última linha antes do ROLLBACK é o resultado do SELECT.
    expect(lastLine(result.replace(/\nROLLBACK$/, ""))).toBe("0");
  });
});
