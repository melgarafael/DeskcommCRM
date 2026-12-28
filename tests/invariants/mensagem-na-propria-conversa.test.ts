/**
 * 9792 — A MENSAGEM NASCE NA CONVERSA QUE A PESSOA VÊ, E O HISTÓRICO É APAGADO PELO SERVIDOR.
 *
 * Cinco regras, medidas com a sessão da pessoa (papel `authenticated` + claims):
 *   1. criar mensagem: conversa, contato e canal da organização da linha, e a conversa
 *      visível para quem escreve — dono, modo da empresa ou participação;
 *   2. mensagem e conversa são apagadas só pelo servidor; a exclusão do contato, com o
 *      papel da tela, continua levando o histórico dele inteiro;
 *   3. o caminho da foto do contato é gravado só pelo servidor;
 *   4. a conversa gravada pela sessão tem contato e canal da organização da linha;
 *   5. (9796) a mensagem usa o contato e o canal da própria conversa.
 *
 * Cada recusa tem o par que passa. Cada caso roda numa transação desfeita. ANA é
 * `agent` nas DUAS organizações: assim a recusa por organização não se confunde com a
 * recusa por falta de vínculo.
 */
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const N = "97920000";
const ORG_A = `${N}-0000-4000-8000-00000000000a`;
const ORG_B = `${N}-0000-4000-8000-00000000000b`;
const ANA = `${N}-1111-4000-8000-000000000001`;
const BETO = `${N}-1111-4000-8000-000000000002`;
const CONVIDADA = `${N}-1111-4000-8000-000000000003`;
const GERENTE = `${N}-1111-4000-8000-000000000004`;
const LEITOR = `${N}-1111-4000-8000-000000000005`;
const DE_FORA = `${N}-1111-4000-8000-000000000006`;
const PLATAFORMA = `${N}-1111-4000-8000-000000000007`;
const SESSAO_DE_LOGIN = `${N}-1112-4000-8000-000000000001`;
const CANAL_A = `${N}-2222-4000-8000-00000000000a`;
const CANAL_A2 = `${N}-2222-4000-8000-0000000000a2`;
const CANAL_B = `${N}-2222-4000-8000-00000000000b`;
const CONTATO_ANA = `${N}-3333-4000-8000-000000000001`;
const CONTATO_BETO = `${N}-3333-4000-8000-000000000002`;
const CONTATO_B = `${N}-3333-4000-8000-00000000000b`;
const CONV_ANA = `${N}-4444-4000-8000-000000000001`;
const CONV_BETO = `${N}-4444-4000-8000-000000000002`;
const CONV_B = `${N}-4444-4000-8000-00000000000b`;
const MSG_ANA = `${N}-5555-4000-8000-000000000001`;
const MSG_DO_CLIENTE = `${N}-5555-4000-8000-000000000002`;
const MSG_BETO = `${N}-5555-4000-8000-000000000003`;

type Quem = { sub: string; aal?: string; session_id?: string } | "servidor";

/** `preparar` roda como dono do banco; `comando` como `quem`. Devolve o que vier depois de `R:`, ou o erro. */
function rodar(quem: Quem, comando: string, preparar = ""): string {
  const papel = quem === "servidor" ? "service_role" : "authenticated";
  const claims = quem === "servidor" ? { role: papel } : { role: papel, ...quem };
  try {
    const saida = execFileSync(
      "docker",
      ["exec", "-i", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres",
        "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
      {
        input: `begin;
          ${preparar}
          set local role ${papel};
          select set_config('request.jwt.claims', '${JSON.stringify(claims)}', true);
          ${comando}
          rollback;`,
        encoding: "utf8",
        stdio: "pipe",
      },
    );
    return /^R:(.*)$/m.exec(saida)?.[1] ?? saida;
  } catch (erro) {
    return (erro as { stderr?: string }).stderr ?? String(erro);
  }
}
const linhas = (dml: string) => `with w as (${dml} returning 1) select 'R:' || count(*) from w;`;
const pessoa = (sub: string) => ({ sub });

const nova = (autor: string, campos: Record<string, string> = {}) => {
  const linha: Record<string, string> = {
    organization_id: ORG_A,
    conversation_id: CONV_ANA,
    contact_id: CONTATO_ANA,
    channel_session_id: CANAL_A,
    type: "text",
    direction: "outbound",
    status: "queued",
    sent_via: "user",
    sent_by_user_id: autor,
    body: "oi",
    ...campos,
  };
  return linhas(
    `insert into public.messages (${Object.keys(linha).join(", ")}) values (${Object.values(linha).map((v) => `'${v}'`).join(", ")})`,
  );
};
const NA_DO_BETO = { conversation_id: CONV_BETO, contact_id: CONTATO_BETO };

const excluir = (contato: string, org = ORG_A) =>
  // Dois comandos: a contagem no mesmo comando da função veria o retrato de antes dela.
  `select public.fn_apagar_contato_com_historico('${contato}', '${org}') as saiu \\gset
   select 'R:' || :'saiu' || '|' || count(*) from public.contacts where id = '${contato}';`;

const RECUSA_DO_VINCULO = "contato_e_canal_da_organizacao_da_linha";
const COM_OPCAO_DE_ESCONDER = `update public.organizations
  set settings = settings || '{"crm":{"esconder_contatos_de_outros_vendedores":true}}'::jsonb where id = '${ORG_A}';`;

beforeAll(() => {
  const usuarios = [ANA, BETO, CONVIDADA, GERENTE, LEITOR, DE_FORA, PLATAFORMA];
  sql(`
    insert into auth.users (id, email) values
      ${usuarios.map((u, i) => `('${u}', 'pessoa-9792-${i}@invariant.test')`).join(", ")};
    insert into public.organizations (id, slug, legal_name, display_name, settings) values
      ('${ORG_A}', 'propria-conversa-a', 'A', 'A', '{"visibility_mode":"own"}'),
      ('${ORG_B}', 'propria-conversa-b', 'B', 'B', '{"visibility_mode":"all"}');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ANA}', '${ORG_A}', 'agent', now()), ('${ANA}', '${ORG_B}', 'agent', now()),
      ('${BETO}', '${ORG_A}', 'agent', now()), ('${CONVIDADA}', '${ORG_A}', 'agent', now()),
      ('${GERENTE}', '${ORG_A}', 'manager', now()), ('${LEITOR}', '${ORG_A}', 'viewer', now()),
      ('${DE_FORA}', '${ORG_B}', 'admin', now());
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
      values ('${PLATAFORMA}', '${PLATAFORMA}', 'full', false, 'invariante 9792');
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values
      ('${CANAL_A}', '${ORG_A}', 'propria-conversa-a', '\\x00'), ('${CANAL_A2}', '${ORG_A}', 'propria-conversa-a2', '\\x00'),
      ('${CANAL_B}', '${ORG_B}', 'propria-conversa-b', '\\x00');
    insert into public.contacts (id, organization_id, display_name) values
      ('${CONTATO_ANA}', '${ORG_A}', 'Contato da Ana'), ('${CONTATO_BETO}', '${ORG_A}', 'Contato do Beto'),
      ('${CONTATO_B}', '${ORG_B}', 'Contato de B');
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assignee_kind) values
      ('${CONV_ANA}', '${ORG_A}', '${CONTATO_ANA}', '${CANAL_A}', 'open', '${ANA}', 'user'),
      ('${CONV_BETO}', '${ORG_A}', '${CONTATO_BETO}', '${CANAL_A}', 'open', '${BETO}', 'user'),
      ('${CONV_B}', '${ORG_B}', '${CONTATO_B}', '${CANAL_B}', 'open', '${ANA}', 'user');
    insert into public.conversation_participants (organization_id, conversation_id, user_id, invited_by)
      values ('${ORG_A}', '${CONV_BETO}', '${CONVIDADA}', '${BETO}');
    insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, sent_by_user_id, body) values
      ('${MSG_ANA}', '${ORG_A}', '${CONV_ANA}', '${CANAL_A}', '${CONTATO_ANA}', 'text', 'outbound', 'user', '${ANA}', 'da Ana'),
      ('${MSG_DO_CLIENTE}', '${ORG_A}', '${CONV_ANA}', '${CANAL_A}', '${CONTATO_ANA}', 'text', 'inbound', 'external_device', null, 'do cliente'),
      ('${MSG_BETO}', '${ORG_A}', '${CONV_BETO}', '${CANAL_A}', '${CONTATO_BETO}', 'text', 'outbound', 'user', '${BETO}', 'do Beto');
  `);
});

describe("criar mensagem: a conversa é a que a pessoa vê", () => {
  it.each([
    ["a dona, na própria conversa", ANA, {}],
    ["o gerente, na conversa de qualquer pessoa", GERENTE, NA_DO_BETO],
    ["a convidada, na conversa em que participa", CONVIDADA, NA_DO_BETO],
  ])("%s, cria", (_caso, autor, campos) => {
    expect(rodar(pessoa(autor), nova(autor, campos))).toBe("1");
  });

  it("a convidada responde mesmo quando a ficha do contato é do colega", () => {
    expect(rodar(pessoa(CONVIDADA), `select 'R:' || count(*) from public.contacts where id = '${CONTATO_BETO}';`, COM_OPCAO_DE_ESCONDER)).toBe("0");
    expect(rodar(pessoa(CONVIDADA), nova(CONVIDADA, NA_DO_BETO), COM_OPCAO_DE_ESCONDER)).toBe("1");
  });

  it("a conversa do colega não recebe mensagem de quem não a vê, e volta a recusar quem saiu dela", () => {
    expect(rodar(pessoa(ANA), nova(ANA, NA_DO_BETO))).toContain("row-level security");
    expect(rodar(pessoa(CONVIDADA), nova(CONVIDADA, NA_DO_BETO),
      `update public.conversation_participants set left_at = now() where conversation_id = '${CONV_BETO}';`)).toContain("row-level security");
  });
});

describe("criar mensagem: conversa, contato e canal são da organização da linha", () => {
  it("CONTROLE: na outra organização, com tudo dela, a mesma pessoa cria", () => {
    expect(rodar(pessoa(ANA), nova(ANA, {
      organization_id: ORG_B, conversation_id: CONV_B, contact_id: CONTATO_B, channel_session_id: CANAL_B,
    }))).toBe("1");
  });

  it.each([
    ["conversa", { conversation_id: CONV_B }, "row-level security"],
    ["contato", { contact_id: CONTATO_B }, "row-level security"],
    ["canal", { channel_session_id: CANAL_B }, "row-level security"],
  ])("%s de outra organização é recusado", (_caso, campos, recusa) => {
    expect(rodar(pessoa(ANA), nova(ANA, campos))).toContain(recusa);
  });

  it.each([
    ["contato", { contact_id: CONTATO_B }],
    ["canal", { channel_session_id: CANAL_B }],
  ])("o %s é conferido na organização da linha, e não na conversa", (_caso, campos) => {
    const [coluna, valor] = Object.entries(campos)[0]!;
    const conversa = `update public.conversations set ${coluna} = '${valor}' where id = '${CONV_ANA}';`;
    expect(rodar(pessoa(ANA), nova(ANA, campos), conversa)).toContain(RECUSA_DO_VINCULO);
  });

  it.each([
    ["contato", { contact_id: CONTATO_BETO }],
    ["canal", { channel_session_id: CANAL_A2 }],
  ])("o %s é o da própria conversa: outro da mesma organização é recusado", (_caso, campos) => {
    const [coluna, valor] = Object.entries(campos)[0]!;
    expect(rodar(pessoa(ANA), nova(ANA, campos))).toContain("row-level security");
    // CONTROLE: a mesma mensagem passa quando a conversa é desse contato ou desse canal.
    expect(rodar(pessoa(ANA), nova(ANA, campos),
      `delete from public.messages where conversation_id = '${CONV_BETO}';
       delete from public.conversations where id = '${CONV_BETO}';
       update public.conversations set ${coluna} = '${valor}' where id = '${CONV_ANA}';`)).toBe("1");
  });
});

describe("gravar conversa: contato e canal são da organização da linha", () => {
  const mudar = (set: string) => linhas(`update public.conversations set ${set} where id = '${CONV_ANA}'`);
  const criar = (contato: string, canal: string) => linhas(
    `insert into public.conversations (organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assignee_kind)
     values ('${ORG_A}', '${contato}', '${canal}', 'closed', '${BETO}', 'user')`,
  );

  // BETO é só da organização A; ANA é das duas.
  it.each([
    ["contato", CONTATO_B, CANAL_A2],
    ["canal", CONTATO_BETO, CANAL_B],
  ])("criar com %s de outra organização é recusado; com os da linha, cria", (_caso, contato, canal) => {
    expect(rodar(pessoa(BETO), criar(contato, canal))).toContain(RECUSA_DO_VINCULO);
    expect(rodar(pessoa(BETO), criar(CONTATO_BETO, CANAL_A2))).toBe("1");
  });

  it.each([
    ["contato", `contact_id = '${CONTATO_B}'`, `contact_id = '${CONTATO_BETO}', channel_session_id = '${CANAL_A2}'`],
    ["canal", `channel_session_id = '${CANAL_B}'`, `channel_session_id = '${CANAL_A2}'`],
  ])("trocar o %s: o de outra organização é recusado; o da mesma passa", (_caso, deFora, daMesma) => {
    expect(rodar(pessoa(ANA), mudar(deFora))).toContain(RECUSA_DO_VINCULO);
    expect(rodar(pessoa(ANA), mudar(daMesma))).toBe("1");
  });

  it("a organização da conversa não muda pela sessão, nem com contato e canal da outra", () => {
    expect(rodar(pessoa(ANA), mudar(`organization_id = '${ORG_B}'`))).toContain("organizacao_da_linha_so_pelo_servidor");
    const livre = `delete from public.messages where conversation_id = '${CONV_B}';
      delete from public.conversations where id = '${CONV_B}';`;
    expect(rodar(pessoa(ANA), mudar(
      `organization_id = '${ORG_B}', contact_id = '${CONTATO_B}', channel_session_id = '${CANAL_B}'`,
    ), livre)).toContain("organizacao_da_linha_so_pelo_servidor");
  });

  it("CONTROLE: mudar o resto da conversa não confere contato nem canal", () => {
    const comContatoDeFora = `update public.conversations set contact_id = '${CONTATO_B}' where id = '${CONV_ANA}';`;
    expect(rodar(pessoa(ANA), mudar("unread_count_for_assignee = 0"), comContatoDeFora)).toBe("1");
  });
});

describe("o histórico é apagado pelo servidor", () => {
  it.each([["a dona", ANA], ["o gerente", GERENTE], ["o administrador da instalação", PLATAFORMA]])(
    "%s não apaga mensagem nem conversa pela sessão; o servidor apaga",
    (_caso, quem) => {
      for (const dml of [
        `delete from public.messages where conversation_id = '${CONV_ANA}'`,
        `delete from public.conversations where id = '${CONV_ANA}'`,
      ]) {
        expect(rodar(pessoa(quem), linhas(dml))).toBe("0");
        expect(Number(rodar("servidor", linhas(dml)))).toBeGreaterThan(0);
      }
    },
  );

  it.each([["agent", ANA], ["manager", GERENTE], ["administrador da instalação", PLATAFORMA]])(
    "%s exclui o contato, e o histórico sai junto",
    (_papel, quem) => {
      expect(rodar(pessoa(quem), excluir(CONTATO_ANA))).toBe("t|0");
      expect(rodar(pessoa(quem), `select public.fn_apagar_contato_com_historico('${CONTATO_ANA}', '${ORG_A}');
        reset role;
        select 'R:' || (select count(*) from public.messages where contact_id = '${CONTATO_ANA}')
          || '|' || (select count(*) from public.conversations where contact_id = '${CONTATO_ANA}');`)).toBe("0|0");
    },
  );

  it("o servidor exclui sem recorte de pessoa", () => {
    expect(rodar("servidor", excluir(CONTATO_BETO))).toBe("t|0");
  });

  it("contato com conversa que a pessoa não vê é recusado inteiro; quem vê exclui", () => {
    expect(rodar(pessoa(ANA), excluir(CONTATO_BETO))).toContain("violates foreign key constraint");
    // A participação dá leitura e resposta, não a exclusão do histórico do colega.
    expect(rodar(pessoa(CONVIDADA), excluir(CONTATO_BETO))).toContain("violates foreign key constraint");
    expect(rodar(pessoa(BETO), excluir(CONTATO_BETO))).toBe("t|0");
  });

  it("ficha escondida pela opção da empresa não é alcançada", () => {
    expect(rodar(pessoa(ANA), excluir(CONTATO_BETO), COM_OPCAO_DE_ESCONDER)).toBe("f|0");
    expect(rodar(pessoa(BETO), excluir(CONTATO_BETO), COM_OPCAO_DE_ESCONDER)).toBe("t|0");
  });

  it("compromisso cancelado do colega: a exclusão segue a opção da agenda", () => {
    const doColega = `insert into public.calendar_appointments
      (organization_id, contact_id, owner_user_id, title, starts_at, ends_at, status, cancelled_at)
      values ('${ORG_A}', '${CONTATO_ANA}', '${BETO}', 'Cancelado', now() + interval '1 day', now() + interval '25 hours', 'cancelled', now());`;
    const agendaFechada = `update public.organizations
      set settings = settings || '{"colegas_podem_mexer_na_agenda":false}'::jsonb where id = '${ORG_A}';`;
    expect(rodar(pessoa(ANA), excluir(CONTATO_ANA), doColega)).toBe("t|0");
    expect(rodar(pessoa(ANA), excluir(CONTATO_ANA), doColega + agendaFechada)).toContain("calendar_appointments");
    expect(rodar(pessoa(GERENTE), excluir(CONTATO_ANA), doColega + agendaFechada)).toBe("t|0");
  });

  it("viewer e quem é de outra organização não excluem", () => {
    expect(rodar(pessoa(LEITOR), excluir(CONTATO_ANA))).toBe("f|1");
    expect(rodar(pessoa(DE_FORA), excluir(CONTATO_ANA))).toBe("f|0");
    expect(rodar(pessoa(ANA), excluir(CONTATO_ANA, ORG_B))).toBe("f|1");
  });

  it("o suporte exclui com acesso completo, e não no somente leitura", () => {
    const suporte = (modo: string) => `
      insert into auth.sessions (id, user_id, aal) values ('${SESSAO_DE_LOGIN}', '${PLATAFORMA}', 'aal1');
      select public.fn_start_support('${PLATAFORMA}', '${SESSAO_DE_LOGIN}', '${ORG_A}', null, '${modo}', 3600);`;
    const quem = { sub: PLATAFORMA, session_id: SESSAO_DE_LOGIN, aal: "aal1" };
    expect(rodar(quem, excluir(CONTATO_ANA), suporte("full"))).toBe("t|0");
    expect(rodar(quem, excluir(CONTATO_ANA), suporte("support_readonly"))).toBe("f|1");
  });

  it("quem tem segundo fator exclui com a sessão provada", () => {
    const fator = `insert into auth.mfa_factors (id, user_id, status, factor_type)
      values ('${N}-1113-4000-8000-000000000001', '${ANA}', 'verified', 'totp');`;
    expect(rodar({ sub: ANA, aal: "aal1" }, excluir(CONTATO_ANA), fator)).toContain("contact_delete_mfa_required");
    expect(rodar({ sub: ANA, aal: "aal2" }, excluir(CONTATO_ANA), fator)).toBe("t|0");
  });
});

describe("o caminho da foto do contato é gravado pelo servidor", () => {
  const caminho = `${ORG_A}/avatars/${CONTATO_ANA}.jpg`;
  const trocar = linhas(`update public.contacts set avatar_storage_path = '${caminho}' where id = '${CONTATO_ANA}'`);
  const criar = linhas(`insert into public.contacts (organization_id, display_name, avatar_storage_path) values ('${ORG_A}', 'Novo', '${caminho}')`);

  it("a sessão não grava o caminho, nem ao criar; o servidor grava", () => {
    for (const comando of [trocar, criar]) {
      expect(rodar(pessoa(GERENTE), comando)).toContain("contacts_foto_so_pelo_servidor");
      expect(rodar("servidor", comando)).toBe("1");
    }
  });

  it("CONTROLE: o resto da ficha segue com a sessão, com ou sem foto", () => {
    const comFoto = `update public.contacts set avatar_storage_path = '${caminho}' where id = '${CONTATO_ANA}';`;
    expect(rodar(pessoa(ANA), linhas(`update public.contacts set display_name = 'Outro nome' where id = '${CONTATO_ANA}'`), comFoto)).toBe("1");
    expect(rodar(pessoa(ANA), linhas(`insert into public.contacts (organization_id, display_name) values ('${ORG_A}', 'Novo')`))).toBe("1");
  });
});
