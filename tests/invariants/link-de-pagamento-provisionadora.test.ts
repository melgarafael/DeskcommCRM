import { expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";
import { moldeDeProvisionadora } from "./molde-de-provisionadora";

// Módulo `link_de_pagamento` (issue #4058, fatia 2): as tabelas do envio e do
// comprovante nascem SÓ na instalação do módulo (ADR-0002). A cobrança em si
// continua em `cobrancas_avulsas` (núcleo, migration 9345), fora daqui.
const tabelas = ["pagamento_comprovantes", "pagamento_envios"];

moldeDeProvisionadora({ modulo: "link_de_pagamento", tabelas, protecaoPropria: tabelas });

it("pagamento na conversa não concede à sessão acesso direto às tabelas do módulo", () => {
  const resultado = sql(`
    \\set QUIET on
    begin;
    select public.fn_link_de_pagamento_provisionar();
    select count(*) from unnest(array[${tabelas.map((tabela) => `'public.${tabela}'`).join(", ")}]) as alvo(tabela)
    where has_table_privilege('authenticated', alvo.tabela, 'SELECT, INSERT, UPDATE, DELETE');
    rollback;
  `);
  expect(lastLine(resultado)).toBe("0");
});
