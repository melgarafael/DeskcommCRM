import { randomUUID } from "node:crypto";

import { expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";
import { moldeDeProvisionadora } from "./molde-de-provisionadora";

const tabelas = ["feegow_conexoes", "feegow_recibos", "feegow_cadastros"];

moldeDeProvisionadora({ modulo: "feegow", tabelas, protecaoPropria: tabelas });

it("Feegow não concede à sessão acesso direto às tabelas do módulo", () => {
  const resultado = sql(`
    \\set QUIET on
    begin;
    select public.fn_feegow_provisionar();
    select count(*) from unnest(array[${tabelas.map((tabela) => `'public.${tabela}'`).join(", ")}]) as alvo(tabela)
    where has_table_privilege('authenticated', alvo.tabela, 'SELECT, INSERT, UPDATE, DELETE');
    rollback;
  `);
  expect(lastLine(resultado)).toBe("0");
});

it("anonimizar um contato apaga apenas seus recibos e vínculos locais do Feegow", () => {
  const [orgA, orgB, contatoA, contatoB, conexao, conexaoB] = Array.from({ length: 6 }, () => randomUUID());
  const resultado = sql(`
    \\set QUIET on
    begin;
    select public.fn_feegow_provisionar();
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${orgA}', 'feegow-teste-a', 'A', 'A'), ('${orgB}', 'feegow-teste-b', 'B', 'B');
    insert into public.contacts (id, organization_id, name)
      values ('${contatoA}', '${orgA}', 'Contato A'), ('${contatoB}', '${orgB}', 'Contato B');
    insert into public.feegow_conexoes (organization_id, id, segredo_cifrado, agenda)
      values ('${orgA}', '${conexao}', 'teste', '{}'), ('${orgB}', '${conexaoB}', 'teste', '{}');
    insert into public.feegow_cadastros (organization_id, connection_id, contact_id, paciente_id)
      values ('${orgA}', '${conexao}', '${contatoA}', 1), ('${orgB}', '${conexaoB}', '${contatoB}', 1);
    insert into public.feegow_recibos (organization_id, connection_id, contact_id, profissional_id, dia, horario)
      values ('${orgA}', '${conexao}', '${contatoA}', 1, '2030-01-02', '09:00'),
             ('${orgB}', '${conexaoB}', '${contatoB}', 1, '2030-01-02', '09:00');
    do $teste$
    begin
      begin
        insert into public.feegow_cadastros (organization_id, connection_id, contact_id)
          values ('${orgB}', '${conexao}', '${contatoB}');
        raise exception 'Cadastro aceitou conexão de outra organização';
      exception when foreign_key_violation then null;
      end;
      begin
        insert into public.feegow_recibos (organization_id, connection_id, contact_id, profissional_id, dia, horario)
          values ('${orgB}', '${conexao}', '${contatoB}', 2, '2030-01-02', '09:00');
        raise exception 'Recibo aceitou conexão de outra organização';
      exception when foreign_key_violation then null;
      end;
    end;
    $teste$;
    select public.fn_feegow_rotacionar_conexao('${orgB}', '${conexaoB}', '{}', 'nova', false);
    update public.contacts set is_anonymized = true, anonymized_at = now()
      where organization_id = '${orgA}' and id = '${contatoA}';
    select not exists (select 1 from public.feegow_cadastros where contact_id = '${contatoA}')
       and not exists (select 1 from public.feegow_recibos where contact_id = '${contatoA}')
       and exists (select 1 from public.feegow_cadastros where contact_id = '${contatoB}')
       and exists (select 1 from public.feegow_recibos where contact_id = '${contatoB}' and connection_id = '${conexaoB}')
       and exists (select 1 from public.feegow_conexoes where organization_id = '${orgB}' and ativa and segredo_cifrado = 'nova')
       and exists (select 1 from public.feegow_conexoes where organization_id = '${orgB}' and id = '${conexaoB}' and not ativa and segredo_cifrado = '');
    rollback;
  `);
  expect(lastLine(resultado)).toBe("t");
});
