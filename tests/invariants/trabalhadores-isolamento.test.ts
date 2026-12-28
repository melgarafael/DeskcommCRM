import { describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * MÓDULO OPCIONAL `trabalhadores`: as nove tabelas são só do servidor, e o
 * vínculo com a conversa é sempre da empresa da linha.
 *
 * Duas empresas com uma linha em cada tabela. Cada caso provisiona, semeia e
 * desfaz tudo no `rollback`.
 */
const TABELAS = [
  "trabalhadores_equipe",
  "trabalhadores_rotinas",
  "trabalhadores_tarefas",
  "trabalhadores_execucoes",
  "trabalhadores_leituras",
  "trabalhadores_relatorios",
  "trabalhadores_achados",
  "trabalhadores_provas",
  "trabalhadores_correcoes",
] as const;
const PAPEIS = ["viewer", "agent", "manager", "admin"] as const;

/** Id fixo por empresa e por peça: `id("a", 5)` é a mesma linha em todo o arquivo. */
const id = (empresa: "a" | "b", peca: number) =>
  `7ab00000-0000-4000-8000-0000000${empresa}${String(peca).padStart(4, "0")}`;
const ORG = 1, CANAL = 2, CONTATO = 3, CONVERSA = 4, TRABALHADOR = 5, ROTINA = 6, TAREFA = 7;
const EXECUCAO = 8, RELATORIO = 9, ACHADO = 10, OUTRA_CONVERSA = 11, OUTRO_CONTATO = 12;
const usuario = (papel: (typeof PAPEIS)[number]) => id("a", 20 + PAPEIS.indexOf(papel));

const semearEmpresa = (e: "a" | "b") => `
  insert into public.organizations (id, slug, legal_name, display_name)
    values ('${id(e, ORG)}', 'trabalhadores-${e}', 'Empresa ${e}', 'Empresa ${e}');
  insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
    values ('${id(e, CANAL)}', '${id(e, ORG)}', 'trabalhadores-${e}', '\\x00'::bytea);
  insert into public.contacts (id, organization_id, display_name) values
    ('${id(e, CONTATO)}', '${id(e, ORG)}', 'Contato fictício 1'),
    ('${id(e, OUTRO_CONTATO)}', '${id(e, ORG)}', 'Contato fictício 2');
  insert into public.conversations (id, organization_id, contact_id, channel_session_id) values
    ('${id(e, CONVERSA)}', '${id(e, ORG)}', '${id(e, CONTATO)}', '${id(e, CANAL)}'),
    ('${id(e, OUTRA_CONVERSA)}', '${id(e, ORG)}', '${id(e, OUTRO_CONTATO)}', '${id(e, CANAL)}');
  insert into public.trabalhadores_equipe (organization_id, id, nome, papel)
    values ('${id(e, ORG)}', '${id(e, TRABALHADOR)}', 'Ana', 'analista');
  insert into public.trabalhadores_rotinas (organization_id, id, trabalhador_id, pedido, periodicidade, hora, fuso)
    values ('${id(e, ORG)}', '${id(e, ROTINA)}', '${id(e, TRABALHADOR)}', 'Leia o dia', 'diaria', '08:00', 'America/Sao_Paulo');
  insert into public.trabalhadores_tarefas (organization_id, id, trabalhador_id, rotina_id, pedido, periodo_inicio, periodo_fim)
    values ('${id(e, ORG)}', '${id(e, TAREFA)}', '${id(e, TRABALHADOR)}', '${id(e, ROTINA)}', 'Leia o dia', '2030-01-01', '2030-01-02');
  insert into public.trabalhadores_execucoes (organization_id, id, tarefa_id)
    values ('${id(e, ORG)}', '${id(e, EXECUCAO)}', '${id(e, TAREFA)}');
  insert into public.trabalhadores_leituras (organization_id, execucao_id, conversation_id, inteira)
    values ('${id(e, ORG)}', '${id(e, EXECUCAO)}', '${id(e, CONVERSA)}', true);
  insert into public.trabalhadores_relatorios (organization_id, id, execucao_id, periodo_inicio, periodo_fim, conversas_no_periodo, conversas_lidas)
    values ('${id(e, ORG)}', '${id(e, RELATORIO)}', '${id(e, EXECUCAO)}', '2030-01-01', '2030-01-02', 2, 1);
  insert into public.trabalhadores_achados (organization_id, id, relatorio_id, ordem, categoria, titulo, explicacao)
    values ('${id(e, ORG)}', '${id(e, ACHADO)}', '${id(e, RELATORIO)}', 1, 'cliente_esperando', 'Título fictício', 'Explicação fictícia');
  insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id)
    values ('${id(e, ORG)}', '${id(e, ACHADO)}', '${id(e, CONVERSA)}');
  insert into public.trabalhadores_correcoes (organization_id, achado_id, confere)
    values ('${id(e, ORG)}', '${id(e, ACHADO)}', true);
`;

const FIXTURES = `
  select public.fn_trabalhadores_provisionar();
  ${semearEmpresa("a")}
  ${semearEmpresa("b")}
  ${PAPEIS.map(
    (papel) => `
  insert into auth.users (id, email) values ('${usuario(papel)}', '${papel}@trabalhadores.invariant.test');
  insert into public.user_organizations (user_id, organization_id, role, accepted_at)
    values ('${usuario(papel)}', '${id("a", ORG)}', '${papel}', now());`,
  ).join("")}
`;

const sonda = (corpo: string) => lastLine(sql(`\\set QUIET on\nbegin;\n${FIXTURES}\n${corpo}\nrollback;`));
const comoMembro = (papel: (typeof PAPEIS)[number]) =>
  `set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${usuario(papel)}"}', true);`;
const LISTA = `array[${TABELAS.map((t) => `'${t}'`).join(", ")}]`;

/** Os quatro comandos em cada tabela: todos têm de parar no privilégio, não em outra regra. */
const TUDO_NEGADO = `
  do $sonda$
  declare
    v_tabela text;
    v_comando text;
  begin
    foreach v_tabela in array ${LISTA} loop
      foreach v_comando in array array[
        format('select 1 from public.%I', v_tabela),
        format('insert into public.%I (organization_id) values (%L)', v_tabela, '${id("a", ORG)}'),
        format('update public.%I set created_at = now()', v_tabela),
        format('delete from public.%I', v_tabela)
      ] loop
        begin
          execute v_comando;
          raise exception 'a sessão executou: %', v_comando;
        exception when insufficient_privilege then
          if sqlerrm <> 'permission denied for table ' || v_tabela then raise; end if;
        end;
      end loop;
    end loop;
  end $sonda$;
  select 'negado';
`;

/** Espera o erro, e só ele: a mensagem é conferida dentro do banco. */
const recusa = (comando: string, mensagem: string) => `
  do $sonda$ begin
    begin
      ${comando};
    exception when others then
      if sqlerrm = '${mensagem}' then return; end if;
      raise;
    end;
    raise exception 'o comando passou';
  end $sonda$;
  select 'recusado';
`;

describe("Trabalhadores: nenhuma tabela é da sessão", () => {
  it.each(PAPEIS)("%s não lê nem grava em nenhuma das nove, nem na própria empresa", (papel) => {
    // Controle: a sessão é mesmo de um membro da empresa A, com esse papel.
    expect(sonda(`${comoMembro(papel)} select public.fn_user_role_in_org('${id("a", ORG)}');`)).toBe(papel);
    expect(sonda(`${comoMembro(papel)} ${TUDO_NEGADO}`)).toBe("negado");
  });

  it("anon não lê nem grava em nenhuma das nove", () => {
    expect(sonda(`set local role anon; ${TUDO_NEGADO}`)).toBe("negado");
  });

  it("a política sozinha já esconde tudo, mesmo de quem ganhasse o privilégio e outra política", () => {
    const contagens = TABELAS.map((t) => `(select count(*) from public.${t})`).join(" + ");
    const abrir = TABELAS.map(
      (t) => `grant select on public.${t} to authenticated;
        create policy sonda_aberta on public.${t} for select to authenticated using (true);`,
    ).join("\n");
    expect(sonda(`${abrir} ${comoMembro("admin")} select ${contagens};`)).toBe("0");
    // Controle: sem a política do módulo, a mesma sessão veria as dezoito linhas.
    const fechos = TABELAS.map((t) => `drop policy ${t}_sem_acesso_de_sessao on public.${t};`).join("\n");
    expect(sonda(`${abrir} ${fechos} ${comoMembro("admin")} select ${contagens};`)).toBe("18");
  });

  it("service_role lê e grava nas nove", () => {
    expect(
      sonda(`
        set local role service_role;
        ${semearEmpresa("a").replaceAll("7ab00000", "7ab00001").replaceAll("trabalhadores-a", "trabalhadores-c")}
        do $sonda$
        declare
          v_tabela text;
          v_linhas integer;
        begin
          foreach v_tabela in array ${LISTA} loop
            execute format('select count(*) from public.%I', v_tabela) into v_linhas;
            if v_linhas <> 3 then raise exception '% tem % linhas', v_tabela, v_linhas; end if;
            execute format('update public.%I set created_at = now()', v_tabela);
            get diagnostics v_linhas = row_count;
            if v_linhas <> 3 then raise exception '% alterou % linhas', v_tabela, v_linhas; end if;
          end loop;
          -- Das folhas para a raiz: apagar a equipe primeiro levaria o resto por cascata.
          foreach v_tabela in array array['trabalhadores_correcoes', 'trabalhadores_provas', 'trabalhadores_achados',
            'trabalhadores_relatorios', 'trabalhadores_leituras', 'trabalhadores_execucoes', 'trabalhadores_tarefas',
            'trabalhadores_rotinas', 'trabalhadores_equipe'] loop
            execute format('delete from public.%I', v_tabela);
            get diagnostics v_linhas = row_count;
            if v_linhas <> 3 then raise exception '% apagou % linhas', v_tabela, v_linhas; end if;
          end loop;
        end $sonda$;
        select 'leu e gravou';
      `),
    ).toBe("leu e gravou");
  });
});

describe("Trabalhadores: o vínculo é da empresa da linha", () => {
  const OUTRA_EMPRESA = "trabalhadores_conversa_de_outra_empresa";
  const leitura = (conversa: string) =>
    `insert into public.trabalhadores_leituras (organization_id, execucao_id, conversation_id, inteira)
       values ('${id("a", ORG)}', '${id("a", EXECUCAO)}', '${conversa}', true)`;
  const prova = (conversa: string) =>
    `insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id)
       values ('${id("a", ORG)}', '${id("a", ACHADO)}', '${conversa}')`;

  it.each([
    ["leitura", leitura],
    ["prova", prova],
  ])("%s da empresa A com conversa da empresa B é recusada, na criação e na troca", (_nome, gravar) => {
    const tabela = gravar === leitura ? "trabalhadores_leituras" : "trabalhadores_provas";
    expect(sonda(recusa(gravar(id("b", CONVERSA)), OUTRA_EMPRESA))).toBe("recusado");
    expect(
      sonda(
        recusa(
          `update public.${tabela} set conversation_id = '${id("b", CONVERSA)}' where organization_id = '${id("a", ORG)}'`,
          OUTRA_EMPRESA,
        ),
      ),
    ).toBe("recusado");
    // Controle: outra conversa da MESMA empresa entra.
    expect(sonda(`${gravar(id("a", OUTRA_CONVERSA))}; select 'entrou';`)).toBe("entrou");
  });

  it.each([
    ["leitura", "trabalhadores_leituras", "execucao_id", EXECUCAO],
    ["prova", "trabalhadores_provas", "achado_id", ACHADO],
  ])("%s não troca de empresa e de pai mantendo a conversa", (_nome, tabela, pai, peca) => {
    expect(
      sonda(
        recusa(
          `update public.${tabela} set organization_id = '${id("b", ORG)}', ${pai} = '${id("b", peca)}'
             where organization_id = '${id("a", ORG)}'`,
          OUTRA_EMPRESA,
        ),
      ),
    ).toBe("recusado");
  });

  it("tarefa da empresa A não aponta para trabalhador da empresa B", () => {
    expect(
      sonda(`
        do $sonda$ begin
          insert into public.trabalhadores_tarefas (organization_id, trabalhador_id, pedido, periodo_inicio, periodo_fim)
            values ('${id("a", ORG)}', '${id("b", TRABALHADOR)}', 'x', '2030-01-01', '2030-01-02');
          raise exception 'a tarefa entrou';
        exception when foreign_key_violation then null;
        end $sonda$;
        select 'recusado';
      `),
    ).toBe("recusado");
  });

  it("apagar a conversa não é barrado: a leitura sai e a prova fica sem o vínculo", () => {
    expect(
      sonda(`
        delete from public.conversations where id = '${id("a", CONVERSA)}';
        select (select count(*) from public.trabalhadores_leituras where organization_id = '${id("a", ORG)}')
          || '|' || (select count(*) from public.trabalhadores_provas
                      where organization_id = '${id("a", ORG)}' and conversation_id is null);
      `),
    ).toBe("0|1");
  });

  it("apagar a rotina conserva a tarefa, sem a rotina", () => {
    expect(
      sonda(`
        delete from public.trabalhadores_rotinas where id = '${id("a", ROTINA)}';
        select count(*) from public.trabalhadores_tarefas
          where organization_id = '${id("a", ORG)}' and id = '${id("a", TAREFA)}' and rotina_id is null;
      `),
    ).toBe("1");
  });
});

describe("Trabalhadores: as regras compostas recusam valor inválido", () => {
  it.each([
    ["trabalhadores_rotinas", "dia_da_semanal", "dia_semana = 1"],
    ["trabalhadores_tarefas", "periodo", "periodo_fim = periodo_inicio"],
    ["trabalhadores_execucoes", "motivo_falha", "motivo_falha = 'Uma frase'"],
    ["trabalhadores_relatorios", "conversas_lidas", "conversas_lidas = conversas_no_periodo + 1"],
    ["trabalhadores_correcoes", "texto", "confere = false"],
  ])("%s: %s", (tabela, assunto, valor) => {
    expect(
      sonda(
        recusa(
          `update public.${tabela} set ${valor}`,
          `new row for relation "${tabela}" violates check constraint "${tabela}_${assunto}_check"`,
        ),
      ),
    ).toBe("recusado");
  });
});
