/** O ramal de uma pessoa: uma empresa não vê nem usa o da outra, e a senha não sai pela API. */
import { beforeAll, describe, expect, it } from "vitest";

import { countAs, sql, writeCountAs } from "./gov-helpers";

const A = "ca119829-0000-4000-8000-00000000000a";
const B = "ca119829-0000-4000-8000-00000000000b";
const ANA = "ca119829-0000-4000-8000-000000000001";
const BIA = "ca119829-0000-4000-8000-000000000002";
const GIL = "ca119829-0000-4000-8000-000000000003";
const BETO = "ca119829-0000-4000-8000-000000000004";

const ramal = (org: string, user: string, numero: string, usuario = numero) =>
  `insert into voip_ramais(organization_id,user_id,ramal,username,password_encrypted,password_iv,password_tag)
   values ('${org}','${user}','${numero}','${usuario}','\\x01','\\x01','\\x01');`;

beforeAll(() => {
  sql(`insert into organizations(id,slug,legal_name,display_name) values
      ('${A}','ramal-a','A','A'),('${B}','ramal-b','B','B');
    insert into auth.users(id,email) values ('${ANA}','ana@ramal.test'),('${BIA}','bia@ramal.test'),
      ('${GIL}','gil@ramal.test'),('${BETO}','beto@ramal.test');
    insert into user_organizations(user_id,organization_id,role) values
      ('${ANA}','${A}','agent'),('${BIA}','${A}','agent'),('${GIL}','${A}','manager'),('${BETO}','${B}','admin');
    ${ramal(A, ANA, "205")} ${ramal(A, BIA, "206")} ${ramal(B, BETO, "205")}`);
});

const conta = (quem: string, onde = "true") => countAs(quem, `select count(*) from voip_ramais where ${onde}`);

describe("voip_ramais", () => {
  it("o mesmo número existe em duas empresas; dentro de uma, não se repete", () => {
    expect(sql(`select count(*) from voip_ramais where ramal='205' and organization_id in ('${A}','${B}')`)).toBe("2");
    expect(() => sql(ramal(A, GIL, "205", "outro"))).toThrow(/duplicate key/);
    expect(() => sql(ramal(A, GIL, "299", "205"))).toThrow(/duplicate key/);
  });
  it("atendente vê só o próprio; gestor vê os da empresa; ninguém vê os da outra", () => {
    expect(conta(ANA)).toBe(1);
    expect(conta(ANA, `user_id='${BIA}'`)).toBe(0);
    expect(conta(GIL)).toBe(2);
    expect(conta(GIL, `organization_id='${B}'`)).toBe(0);
    expect(conta(BETO, `organization_id='${A}'`)).toBe(0);
  });
  it("a senha cifrada não é legível pela sessão, nem pela dona", () => {
    expect(() => countAs(ANA, "select count(password_encrypted) from voip_ramais")).toThrow(/permission denied/);
  });
  it("ninguém escreve direto na tabela", () => {
    expect(() => writeCountAs(BETO, "update voip_ramais set is_active=false")).toThrow(/permission denied/);
  });
  it("nem o servidor grava ramal para quem não é da empresa", () => {
    expect(() => sql(`set role service_role; ${ramal(A, BETO, "207")}`)).toThrow(/voip_ramais_membro_fkey/);
  });
  it("apagar o agente de IA não apaga o ramal: volta ao agente padrão", () => {
    sql(`insert into ai_agents(organization_id,name,system_prompt,channel) values ('${A}','Voz do ramal','x','voice');
      update voip_ramais set quem_atende='ia', ai_agent_id=(select id from ai_agents where name='Voz do ramal')
        where user_id='${ANA}';
      delete from ai_agents where name='Voz do ramal';`);
    expect(sql(`select quem_atende||':'||coalesce(ai_agent_id::text,'padrao') from voip_ramais where user_id='${ANA}'`)).toBe("ia:padrao");
  });
  it("saiu da empresa, o ramal sai junto", () => {
    sql(`delete from user_organizations where user_id='${BIA}' and organization_id='${A}'`);
    expect(sql(`select count(*) from voip_ramais where user_id='${BIA}'`)).toBe("0");
  });
});
