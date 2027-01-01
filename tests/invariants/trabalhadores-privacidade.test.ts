import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { copiaDoTitular } from "@/lib/lgpd/copia-do-titular";
import { collectExportData } from "@/lib/lgpd/export-collector";
import { createAdminClient } from "@/lib/supabase/admin";
import { clienteSqlDoColetor } from "@/tests/helpers/coletor-em-sql";

import { lastLine, sql } from "./gov-helpers";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

/**
 * MÓDULO OPCIONAL `trabalhadores`: o texto que a IA escreveu sobre uma conversa
 * some com a pessoa (anonimizada, excluída, marcada como pessoal ou fundida numa
 * ficha pessoal). O achado,
 * as provas, as correções e as contagens ficam. No fim do arquivo: o prazo de
 * guarda, que apaga a tarefa inteira, e a cópia que o titular pede.
 *
 * Tudo é gravado de verdade, um comando por transação, como no servidor. Cada
 * caso usa a própria empresa, e a `VIZINHA` não pode mudar em nenhum. Os casos
 * sem o módulo rodam primeiro: o banco é do arquivo.
 */
const VIZINHA = 9;
const ADMIN = "7ab20000-0000-4000-8000-000000000001";
const id = (empresa: number, peca: number) =>
  `7ab2${String(empresa).padStart(4, "0")}-0000-4000-8000-${String(peca).padStart(12, "0")}`;
const ORG = 1, CANAL = 2, ATENDENTE = 3, TRABALHADOR = 4, TAREFA = 5, EXECUCAO = 6, RELATORIO = 7;
const contato = (empresa: number, n: number) => id(empresa, 100 + n);
const naSerie = (empresa: number, base: number) =>
  `('7ab2${String(empresa).padStart(4, "0")}-0000-4000-8000-' || lpad((${base} + n)::text, 12, '0'))::uuid`;

/** Dez pessoas, cada uma com uma conversa. */
const semearPessoas = (e: number) => sql(`
  insert into public.organizations (id, slug, legal_name, display_name)
    values ('${id(e, ORG)}', 'privacidade-${e}', 'Empresa ${e}', 'Empresa ${e}');
  insert into auth.users (id, email) values ('${id(e, ATENDENTE)}', 'atendente${e}@trabalhadores.invariant.test');
  insert into public.user_organizations (user_id, organization_id, role, accepted_at)
    values ('${id(e, ATENDENTE)}', '${id(e, ORG)}', 'agent', now());
  insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
    values ('${id(e, CANAL)}', '${id(e, ORG)}', 'privacidade-${e}', '\\x00'::bytea);
  insert into public.contacts (id, organization_id, display_name)
    select ${naSerie(e, 100)}, '${id(e, ORG)}', 'Contato fictício ' || n from generate_series(1, 10) n;
  insert into public.conversations (id, organization_id, contact_id, channel_session_id)
    select ${naSerie(e, 200)}, '${id(e, ORG)}', ${naSerie(e, 100)}, '${id(e, CANAL)}' from generate_series(1, 10) n;
`);

/** Achado 1 com as conversas das pessoas 1 a 9; achado 2 só com a da pessoa 10. */
const semearRelatorio = (e: number) => sql(`
  insert into public.trabalhadores_equipe (organization_id, id, nome, funcoes)
    values ('${id(e, ORG)}', '${id(e, TRABALHADOR)}', 'Ana', '{analista}');
  insert into public.trabalhadores_tarefas (organization_id, id, trabalhador_id, titulo, pedido, periodo_inicio, periodo_fim)
    values ('${id(e, ORG)}', '${id(e, TAREFA)}', '${id(e, TRABALHADOR)}', 'Dia fictício', 'Leia o dia', '2030-01-01', '2030-01-02');
  insert into public.trabalhadores_execucoes (organization_id, id, tarefa_id)
    values ('${id(e, ORG)}', '${id(e, EXECUCAO)}', '${id(e, TAREFA)}');
  insert into public.trabalhadores_leituras (organization_id, execucao_id, conversation_id, inteira)
    select '${id(e, ORG)}', '${id(e, EXECUCAO)}', ${naSerie(e, 200)}, true from generate_series(1, 10) n;
  insert into public.trabalhadores_relatorios
      (organization_id, id, execucao_id, periodo_inicio, periodo_fim, conversas_no_periodo, conversas_lidas)
    values ('${id(e, ORG)}', '${id(e, RELATORIO)}', '${id(e, EXECUCAO)}', '2030-01-01', '2030-01-02', 12, 10);
  insert into public.trabalhadores_achados (organization_id, id, relatorio_id, ordem, categoria, titulo, explicacao)
    select '${id(e, ORG)}', ${naSerie(e, 300)}, '${id(e, RELATORIO)}', n, 'cliente_esperando',
           'Título fictício ' || n, 'Explicação fictícia ' || n from generate_series(1, 2) n;
  insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id)
    select '${id(e, ORG)}', case when n = 10 then '${id(e, 302)}' else '${id(e, 301)}' end::uuid, ${naSerie(e, 200)}
      from generate_series(1, 10) n;
  insert into public.trabalhadores_correcoes (organization_id, achado_id, confere, texto) values
    ('${id(e, ORG)}', '${id(e, 301)}', true, null),
    ('${id(e, ORG)}', '${id(e, 301)}', false, 'Correção fictícia 1'),
    ('${id(e, ORG)}', '${id(e, 302)}', false, 'Correção fictícia 2');
`);

type Achado = {
  titulo: string;
  explicacao: string;
  redigido_em: string | null;
  created_at: string;
  conversas_lidas: number;
  provas: number;
  provas_sem_conversa: number;
  correcoes: { confere: boolean; texto: string | null; redigida_em: string | null }[];
};

/** Os achados da empresa, na ordem do relatório, com tudo que o texto não pode levar junto. */
const achados = (e: number): [Achado, Achado] =>
  JSON.parse(
    sql(`
      select jsonb_agg(jsonb_build_object(
          'titulo', a.titulo, 'explicacao', a.explicacao, 'redigido_em', a.redigido_em, 'created_at', a.created_at,
          'conversas_lidas', r.conversas_lidas,
          'provas', (select count(*) from public.trabalhadores_provas p where p.achado_id = a.id),
          'provas_sem_conversa',
            (select count(*) from public.trabalhadores_provas p where p.achado_id = a.id and p.conversation_id is null),
          'correcoes', (select jsonb_agg(jsonb_build_object(
                'confere', c.confere, 'texto', c.texto, 'redigida_em', c.redigida_em) order by c.confere, c.id)
              from public.trabalhadores_correcoes c where c.achado_id = a.id)
        ) order by a.ordem)
        from public.trabalhadores_achados a
        join public.trabalhadores_relatorios r on r.id = a.relatorio_id
       where a.organization_id = '${id(e, ORG)}';
    `),
  );

const redigido = (antes: Achado, semConversa = 0) => ({
  ...antes,
  titulo: "[redigido]",
  explicacao: "[redigido]",
  redigido_em: expect.any(String),
  provas_sem_conversa: semConversa,
  correcoes: antes.correcoes.map((c) => ({
    ...c,
    texto: c.texto === null ? null : "[redigido]",
    redigida_em: expect.any(String),
  })),
});

const leituraDe = (e: number, n: number) =>
  sql(`select count(*) from public.trabalhadores_leituras where conversation_id = '${id(e, 200 + n)}';`);

const comoServidor = (comando: string) => lastLine(sql(`set role service_role; ${comando}`));
const anonimizar = (e: number, n: number) =>
  comoServidor(`select public.fn_lgpd_cascade_redact_contact('${id(e, ORG)}', '${contato(e, n)}', gen_random_uuid())
    ->> 'already_anonymized';`);
const excluir = (e: number, n: number) =>
  lastLine(
    sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${id(e, ATENDENTE)}"}', false);
      select public.fn_apagar_contato_com_historico('${contato(e, n)}', '${id(e, ORG)}');
    `),
  );
const marcarPessoal = (e: number, n: number, pessoal = true) =>
  comoServidor(`
    update public.contacts
       set is_personal = ${pessoal}, personal_owner_user_id = ${pessoal ? `'${id(e, ATENDENTE)}'` : "null"}
     where id = '${contato(e, n)}' and organization_id = '${id(e, ORG)}';
    select is_personal from public.contacts where id = '${contato(e, n)}';
  `);

/** Uma ficha sem conversa: numa fusão, a conversa da absorvida passa para ela. */
const fichaVazia = (e: number, n: number, pessoal: boolean) => {
  sql(`insert into public.contacts (id, organization_id, display_name) values ('${contato(e, n)}', '${id(e, ORG)}', 'Ficha fictícia ${n}');`);
  if (pessoal) marcarPessoal(e, n);
};
const fundir = (e: number, principal: number, absorvida: number) =>
  comoServidor(`select public.fn_mesclar_contatos('${id(e, ORG)}', '${contato(e, principal)}',
    array['${contato(e, absorvida)}']::uuid[]) -> 'nao_repontado' ->> 'conversations.contact_id';`);
/** Só o ponteiro, sem a função que achata a cadeia. */
const apontar = (e: number, absorvida: number, principal: number) =>
  comoServidor(`update public.contacts set is_merged_into = '${contato(e, principal)}', merged_at = now()
    where id = '${contato(e, absorvida)}';`);
const donoDaConversa = (e: number, n: number) =>
  sql(`select contact_id from public.conversations where id = '${id(e, 200 + n)}';`);

const TABELAS_DA_TAREFA = ["tarefas", "execucoes", "leituras", "relatorios", "achados", "provas", "correcoes"];
const linhasEm = (e: number, tabelas = TABELAS_DA_TAREFA) =>
  sql(`select concat_ws('|', ${tabelas
    .map((t) => `(select count(*) from public.trabalhadores_${t} where organization_id = '${id(e, ORG)}')`)
    .join(", ")});`);
const INTEIRA = "1|1|10|1|2|10|3";
const VAZIA = "0|0|0|0|0|0|0";
/** A idade das tarefas destas empresas; as de todas as outras passam a ser de hoje. */
const envelhecer = (dias: Record<number, number>) =>
  sql(`update public.trabalhadores_tarefas set created_at = now();
    ${Object.entries(dias)
      .map(([e, d]) => `update public.trabalhadores_tarefas set created_at = now() - interval '${d} days'
        where organization_id = '${id(Number(e), ORG)}';`)
      .join("\n")}`);
const expurgar = (dias: number | null, limite = 1000) =>
  comoServidor(`select public.fn_expurgar_trabalhadores_vencidos(${dias}, ${limite});`);

const passarModuloPara = (estado: "ativo" | "suspenso") =>
  sql(`update public.modulos_instalados set estado = '${estado}' where modulo = 'trabalhadores';`);

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
});
afterAll(() => pool.end());
let lidasPelaCopia: string[] = [];
const coletar = (e: number, n: number) => {
  lidasPelaCopia = [];
  vi.mocked(createAdminClient).mockReturnValue(
    clienteSqlDoColetor(pool, { aoLer: (c) => lidasPelaCopia.push(c.tabela) }) as never,
  );
  return collectExportData({
    organizationId: id(e, ORG),
    requestId: id(e, 90),
    contactId: contato(e, n),
    externalCustomerId: null,
  });
};
const doModulo = (nomes: string[]) => nomes.filter((n) => n.startsWith("trabalhadores_"));

describe("Trabalhadores: sem o módulo instalado, nada muda", () => {
  it("expurgar e exportar funcionam, sem tocar em tabela do módulo", async () => {
    semearPessoas(8);
    expect(expurgar(365)).toBe("0");
    const dados = await coletar(8, 1);
    expect(dados.conversations).toHaveLength(1);
    expect(doModulo(Object.keys(dados))).toEqual([]);
    expect(doModulo(lidasPelaCopia)).toEqual([]);
  });

  it("anonimizar, excluir, marcar como pessoal e fundir funcionam", () => {
    semearPessoas(1);
    // Controle: não há tabela do módulo, nem seção declarada.
    expect(
      sql(`select (to_regclass('public.trabalhadores_provas') is null)
        || '|' || (select count(*) from public.modulo_secoes_lgpd where modulo = 'trabalhadores');`),
    ).toBe("true|0");
    expect(anonimizar(1, 1)).toBe("false");
    expect(excluir(1, 2)).toBe("t");
    expect(marcarPessoal(1, 3)).toBe("t");
    fundir(1, 3, 4);
    expect(sql(`select is_merged_into from public.contacts where id = '${contato(1, 4)}';`)).toBe(contato(1, 3));
  });
});

describe("Trabalhadores: o texto some com a pessoa", () => {
  let vizinhaAntes: [Achado, Achado];

  beforeAll(() => {
    // Pela porta oficial, com a migration já aplicada: é a ordem de uma instalação real.
    sql(`
      insert into auth.users (id, email) values ('${ADMIN}', 'admin@trabalhadores.invariant.test');
      insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
        values ('${ADMIN}', '${ADMIN}', 'full', false, 'Teste do módulo Trabalhadores');
      select public.fn_modulo_instalar('${ADMIN}', gen_random_uuid(), 'trabalhadores');
    `);
    semearPessoas(VIZINHA);
    semearRelatorio(VIZINHA);
    vizinhaAntes = achados(VIZINHA);
  });

  afterEach(() => {
    expect(achados(VIZINHA)).toEqual(vizinhaAntes);
  });

  const semear = (e: number) => {
    semearPessoas(e);
    semearRelatorio(e);
    const antes = achados(e);
    // Controle: o texto está lá, e o achado 1 tem nove conversas.
    expect(antes.map((a) => [a.titulo, a.provas, a.redigido_em])).toEqual([
      ["Título fictício 1", 9, null],
      ["Título fictício 2", 1, null],
    ]);
    return antes;
  };

  it("anonimizar uma das nove pessoas do achado", () => {
    const antes = semear(2);
    expect(anonimizar(2, 1)).toBe("false");
    expect(achados(2)).toEqual([redigido(antes[0]), antes[1]]);
    expect(leituraDe(2, 1)).toBe("1");
  });

  it("excluir o contato, como atendente", () => {
    const antes = semear(3);
    expect(excluir(3, 1)).toBe("t");
    expect(achados(3)).toEqual([redigido(antes[0], 1), antes[1]]);
    expect(leituraDe(3, 1)).toBe("0");
  });

  it("marcar como pessoal, e desmarcar não traz o texto de volta", () => {
    const antes = semear(4);
    expect(marcarPessoal(4, 1)).toBe("t");
    const depois = achados(4);
    expect(depois).toEqual([redigido(antes[0]), antes[1]]);
    expect(leituraDe(4, 1)).toBe("1");
    expect(marcarPessoal(4, 1, false)).toBe("f");
    expect(achados(4)).toEqual(depois);
  });

  it("a data da redação é a da primeira vez", () => {
    semear(5);
    expect(anonimizar(5, 1)).toBe("false");
    const primeira = achados(5);
    expect(primeira[0].redigido_em).not.toBeNull();
    expect(anonimizar(5, 1)).toBe("true");
    expect(anonimizar(5, 2)).toBe("false");
    expect(marcarPessoal(5, 3)).toBe("t");
    expect(achados(5)).toEqual(primeira);
    expect(excluir(5, 4)).toBe("t");
    expect(achados(5)).toEqual([{ ...primeira[0], provas_sem_conversa: 1 }, primeira[1]]);
  });

  it("fundir numa ficha pessoal", () => {
    const antes = semear(10);
    fichaVazia(10, 50, true);
    fundir(10, 50, 1);
    expect(donoDaConversa(10, 1)).toBe(contato(10, 50));
    expect(achados(10)).toEqual([redigido(antes[0]), antes[1]]);
  });

  it("fundir fichas comuns não redige; marcar a principal depois alcança a conversa que ficou na absorvida", () => {
    const antes = semear(11);
    fichaVazia(11, 50, false);
    fundir(11, 50, 2);
    expect(donoDaConversa(11, 2)).toBe(contato(11, 50));
    // As pessoas 1 e 10 têm conversa no mesmo canal: a da absorvida não muda de ficha.
    expect(fundir(11, 10, 1)).toBe("1");
    expect(donoDaConversa(11, 1)).toBe(contato(11, 1));
    expect(achados(11)).toEqual(antes);
    marcarPessoal(11, 10);
    expect(achados(11)).toEqual([redigido(antes[0]), redigido(antes[1])]);
  });

  it("fundir numa ficha pessoal quem já tinha absorvido outra", () => {
    const antes = semear(12);
    expect(fundir(12, 10, 1)).toBe("1");
    fichaVazia(12, 50, true);
    fundir(12, 50, 10);
    expect(donoDaConversa(12, 1)).toBe(contato(12, 1));
    expect(achados(12)).toEqual([redigido(antes[0]), redigido(antes[1])]);
  });

  it("ficha pessoal absorvida por ficha comum não redige o achado que é só da ficha comum", () => {
    const antes = semear(16);
    marcarPessoal(16, 1);
    expect(achados(16)).toEqual([redigido(antes[0]), antes[1]]);
    fundir(16, 10, 1);
    expect(sql(`select is_merged_into from public.contacts where id = '${contato(16, 1)}';`)).toBe(contato(16, 10));
    expect(achados(16)).toEqual([redigido(antes[0]), antes[1]]);
  });

  it.each([
    ["a ponta entra por último", 13, (e: number) => {
      marcarPessoal(e, 50);
      apontar(e, 51, 50);
      apontar(e, 1, 51);
    }],
    ["o meio entra por último", 14, (e: number) => {
      marcarPessoal(e, 50);
      apontar(e, 1, 51);
      apontar(e, 51, 50);
    }],
    ["a marca vem por último", 15, (e: number) => {
      apontar(e, 1, 51);
      apontar(e, 51, 50);
      marcarPessoal(e, 50);
    }],
  ])("cadeia de fusões não achatada: %s", (_nome, e, montar) => {
    const antes = semear(e);
    fichaVazia(e, 50, false);
    fichaVazia(e, 51, false);
    montar(e);
    expect(achados(e)).toEqual([redigido(antes[0]), antes[1]]);
  });

  it("a função diz quantos achados redigiu agora, e só da empresa pedida", () => {
    const antes = semear(6);
    const redigir = (org: number) =>
      comoServidor(`select public.fn_trabalhadores_redigir_achados('${id(org, ORG)}', array['${id(6, 301)}']::uuid[]);`);
    expect(redigir(VIZINHA)).toBe("0");
    expect(achados(6)).toEqual(antes);
    expect(redigir(6)).toBe("1");
    expect(redigir(6)).toBe("0");
  });

  it("excluir a empresa com relatórios dentro termina, sem sobra", () => {
    semear(7);
    comoServidor(`
      update public.organizations set status = 'suspended', suspended_at = now() where id = '${id(7, ORG)}';
      select public.fn_excluir_organizacao('${id(7, ORG)}', '${ADMIN}', 'privacidade-7', 'Motivo fictício do teste');
    `);
    const sobras = sql(`select string_agg(format('(select count(*) from public.%I where organization_id = %L)', table_name, '${id(7, ORG)}'), ' + ')
      from information_schema.columns where table_schema = 'public' and table_name like 'trabalhadores\\_%' and column_name = 'organization_id';`);
    expect(sql(`select ${sobras} + (select count(*) from public.organizations where id = '${id(7, ORG)}');`)).toBe("0");
  });

  it("prazo de guarda: com 366 dias a tarefa sai com tudo que pende dela; com 364 fica", () => {
    semear(17);
    semear(18);
    envelhecer({ 17: 366, 18: 364 });
    expect([linhasEm(17), linhasEm(18)]).toEqual([INTEIRA, INTEIRA]);
    expect(expurgar(365)).toBe("1");
    expect([linhasEm(17), linhasEm(18)]).toEqual([VAZIA, INTEIRA]);
    expect(expurgar(365)).toBe("0");
    // O trabalhador e as conversas não são da tarefa.
    expect(linhasEm(17, ["equipe"])).toBe("1");
    expect(sql(`select count(*) from public.conversations where organization_id = '${id(17, ORG)}';`)).toBe("10");
  });

  it.each([["rodando", 19], ["parando", 20]])("prazo de guarda: tarefa antiga com execução %s fica até terminar", (situacao, e) => {
    semear(e);
    const passarPara = (s: string) =>
      sql(`update public.trabalhadores_execucoes
        set situacao = '${s}', posse_id = gen_random_uuid(), prazo_em = now(), iniciada_em = now() where organization_id = '${id(e, ORG)}';`);
    passarPara(situacao);
    envelhecer({ [e]: 400 });
    expect(expurgar(365)).toBe("0");
    expect(linhasEm(e)).toBe(INTEIRA);
    passarPara("concluida");
    expect(expurgar(365)).toBe("1");
    expect(linhasEm(e)).toBe(VAZIA);
  });

  it("prazo de guarda: abaixo do piso vale 90 dias, e sem valor vale 365", () => {
    semear(21);
    semear(22);
    envelhecer({ 21: 89, 22: 91 });
    expect(expurgar(null)).toBe("0");
    expect(expurgar(1)).toBe("1");
    expect([linhasEm(21), linhasEm(22)]).toEqual([INTEIRA, VAZIA]);
  });

  it("prazo de guarda: o lote é respeitado, a mais antiga sai primeiro", () => {
    semear(23);
    sql(`insert into public.trabalhadores_tarefas (organization_id, trabalhador_id, titulo, pedido, periodo_inicio, periodo_fim)
      select '${id(23, ORG)}', '${id(23, TRABALHADOR)}', 'Dia fictício', 'Leia o dia', '2030-01-01', '2030-01-02' from generate_series(1, 2);`);
    envelhecer({ 23: 400 });
    sql(`update public.trabalhadores_tarefas set created_at = now() - interval '500 days' where id = '${id(23, TAREFA)}';`);
    expect(expurgar(365, 1)).toBe("1");
    expect(linhasEm(23)).toBe("2|0|0|0|0|0|0");
    expect(expurgar(365)).toBe("2");
  });

  it("prazo de guarda: vale com o módulo suspenso", () => {
    semear(27);
    envelhecer({ 27: 366 });
    passarModuloPara("suspenso");
    try {
      expect(expurgar(365)).toBe("1");
      expect(linhasEm(27)).toBe(VAZIA);
    } finally {
      passarModuloPara("ativo");
    }
  });

  it("prazo de guarda: só o servidor chama a função", () => {
    const pode = (papel: string) =>
      sql(`select has_function_privilege('${papel}', 'public.fn_expurgar_trabalhadores_vencidos(integer, integer)', 'execute');`);
    expect(["anon", "authenticated", "service_role"].map(pode)).toEqual(["f", "f", "t"]);
  });

  it("cópia do titular: leva a leitura dele, não a de outro, e nunca o texto da equipe", async () => {
    semear(24);
    const dados = await coletar(24, 1);
    expect(dados.trabalhadores_leituras).toEqual([
      { conversation_id: id(24, 201), lida_em: expect.any(String), inteira: true },
    ]);
    expect(dados.trabalhadores_achados?.map((a) => a.id)).toEqual([id(24, 301)]);
    expect(dados.trabalhadores_correcoes?.map((c) => c.achado_id)).toEqual([id(24, 301), id(24, 301)]);
    for (const pais of ["BR", "PT"]) {
      const arquivo = copiaDoTitular(dados, pais);
      expect(arquivo.trabalhadores_leituras).toEqual([{ lida_em: expect.any(String), inteira: true }]);
      expect(doModulo(Object.keys(arquivo))).toEqual(["trabalhadores_leituras"]);
      expect(JSON.stringify(arquivo)).not.toMatch(/(Título|Explicação|Correção) fictíci/);
    }
  });

  it("cópia do titular: o módulo suspenso também exporta", async () => {
    semear(25);
    passarModuloPara("suspenso");
    try {
      expect((await coletar(25, 1)).trabalhadores_leituras).toHaveLength(1);
    } finally {
      passarModuloPara("ativo");
    }
  });

  it("cópia do titular: a leitura acompanha a conversa que a fusão moveu", async () => {
    semear(26);
    fichaVazia(26, 50, false);
    expect((await coletar(26, 50)).trabalhadores_leituras).toEqual([]);
    fundir(26, 50, 2);
    const dados = await coletar(26, 50);
    expect(dados.trabalhadores_leituras?.map((l) => l.conversation_id)).toEqual([id(26, 202)]);
    expect(dados.trabalhadores_achados?.map((a) => a.id)).toEqual([id(26, 301)]);
  });
});
