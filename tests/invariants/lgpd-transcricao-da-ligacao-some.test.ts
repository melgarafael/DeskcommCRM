/**
 * ANONIMIZAR O CONTATO APAGA A TRANSCRIÇÃO DA LIGAÇÃO — e continua apagando.
 *
 * ## O defeito que este arquivo existe para impedir
 *
 * A 0348 pôs `transcript = null` no passo `voice_calls` de
 * `fn_lgpd_cascade_redact_contact`, pelo mesmo motivo do `peer_phone` (0235): a
 * transcrição guarda, em texto, o nome e o endereço que a pessoa falou EM VOZ,
 * e ficava ligada ao `contact_id` depois de a anonimização devolver SUCESSO.
 *
 * Uma redefinição posterior partiu de uma cópia anterior à 0348 e o Postgres
 * trocou o corpo INTEIRO — `create or replace` não mescla. O resultado medido
 * na `main` era `transcript` preenchido depois da cascata, com a rota dizendo
 * "anonimizado", o SLA de D+15 marcado como cumprido e NADA errando.
 *
 * ## Por que a guarda lê `pg_get_functiondef`, e não o arquivo
 *
 * O que vale é o corpo INSTALADO. Um `grep` no repositório fica verde com a
 * função de produção desfeita — foi exatamente assim que a linha sumiu: o
 * arquivo da 0348 continuava com ela. Então a asserção de guarda é sobre o
 * corpo que o banco executa, e ela é sobre a ÚLTIMA redefinição que existe em
 * `supabase/migrations/` — a que ganha na cadeia. Se uma entrega futura
 * redefinir a função a partir de uma cópia velha, é o corpo DELA que este
 * arquivo aplica e mede, e o teste reprova nomeando o arquivo culpado.
 *
 * O "antes" (a `main` de hoje deixa a transcrição intacta) foi medido contra um
 * Postgres com o baseline apenas, e está transcrito no corpo do PR que trouxe
 * a migration. Aqui não se assere o estado quebrado: quando o espelho do
 * `baseline.sql` receber o mesmo bloco, essa asserção viraria vermelho por um
 * motivo que não é defeito.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

const ORG = "6031aaaa-0000-4000-8000-00000000000a";
const ORG_VIZINHA = "6031aaaa-0000-4000-8000-0000000000b0";
const REQ = "6031aaaa-0000-4000-8000-000000000001";
const PEDIDO_VIZINHO = "6031aaaa-0000-4000-8000-000000000002";

const DONO = "6031aaaa-0000-4000-8000-0000000000d0";
const SESSAO = "6031aaaa-0000-4000-8000-0000000000c0";
const SESSAO_VIZINHA = "6031aaaa-0000-4000-8000-0000000000c1";

/** O titular do pedido: duas ligações, as duas com transcrição preenchida. */
const CONTATO = "6031aaaa-1111-4000-8000-000000000001";
const LIGACAO_1 = "6031aaaa-2222-4000-8000-000000000001";
const LIGACAO_2 = "6031aaaa-2222-4000-8000-000000000002";

/** Contato do MESMO titular na outra organização — o vizinho que nada sofre. */
const CONTATO_VIZINHO = "6031aaaa-1111-4000-8000-0000000000f1";
const LIGACAO_VIZINHA = "6031aaaa-2222-4000-8000-0000000000f1";

/** Contato da MESMA organização, sem pedido: a redação não pode alcançá-lo. */
const CONTATO_INTOCADO = "6031aaaa-1111-4000-8000-000000000002";
const LIGACAO_INTOCADA = "6031aaaa-2222-4000-8000-000000000003";

/** Contato cuja única ligação JÁ está sem transcrição (idempotência). */
const CONTATO_JA_LIMPO = "6031aaaa-1111-4000-8000-000000000003";
const LIGACAO_JA_LIMPA = "6031aaaa-2222-4000-8000-000000000004";

/** Contato sem nenhuma ligação — o caso que não pode quebrar a cascata. */
const CONTATO_SEM_LIGACAO = "6031aaaa-1111-4000-8000-000000000004";

const TRANSCRICAO_1 = "Oi, aqui é a Maria Souza, do 42 da Rua das Acácias, no Jardim Aurora.";
const TRANSCRICAO_2 = "Pode entregar no mesmo endereço: Rua das Acácias, 42.";
const TRANSCRICAO_INTOCADA = "Sou o Pedro Lima, telefone 11 98888-7777.";
const TELEFONE = "+5511900000001";

const DIR_MIGRATIONS = join(process.cwd(), "supabase", "migrations");

/**
 * A ÚLTIMA redefinição da cascata na cadeia — a que ganha no `create or
 * replace`. Aplicar só ela sobre o baseline é equivalente a aplicar a cadeia
 * inteira para ESTA função, sem arrastar o efeito colateral das outras.
 */
function ultimaRedefinicao(): { arquivo: string; corpo: string } {
  const arquivos = readdirSync(DIR_MIGRATIONS)
    .filter((nome) => nome.endsWith(".sql"))
    .sort();
  const redefinem = arquivos.filter((nome) =>
    /create\s+or\s+replace\s+function\s+"?public"?\.\s*"?fn_lgpd_cascade_redact_contact/i.test(
      readFileSync(join(DIR_MIGRATIONS, nome), "utf8"),
    ),
  );
  expect(
    redefinem.length,
    "nenhuma migration redefine a cascata — a sonda perdeu o alvo",
  ).toBeGreaterThan(1);
  const arquivo = redefinem[redefinem.length - 1] as string;
  return { arquivo, corpo: readFileSync(join(DIR_MIGRATIONS, arquivo), "utf8") };
}

const ULTIMA = ultimaRedefinicao();

/** Uma coluna de texto do psql (`-tA`) virada lista, sem linha vazia. */
function linhas(consulta: string): string[] {
  return sql(consulta)
    .trim()
    .split("\n")
    .map((linha) => linha.trim())
    .filter(Boolean);
}

/** Primeira coluna da primeira linha — ou `null` quando não há linha. */
function umValor(consulta: string): string | null {
  const lidas = linhas(consulta);
  return lidas.length === 0 ? null : (lidas[0] as string);
}

/** O bloco `update voice_calls set …` do corpo INSTALADO da cascata. */
function blocoDaTranscricao(): string {
  const corpo = linhas(`
    select pg_get_functiondef(p.oid)
      from pg_proc p
     where p.proname = 'fn_lgpd_cascade_redact_contact'
       and p.pronamespace = 'public'::regnamespace;
  `).join("\n");
  expect(
    corpo,
    "a cascata não foi lida do banco — sonda cega ou função ausente",
  ).toContain("fn_lgpd_cascade_redact_contact");
  const inicio = corpo.indexOf("update voice_calls set");
  expect(
    inicio,
    "o corpo instalado não tem o passo `update voice_calls set` — a cascata de voz sumiu",
  ).toBeGreaterThan(-1);
  const fim = corpo.indexOf("where organization_id", inicio);
  expect(fim, "o passo `voice_calls` não fecha com `where organization_id`").toBeGreaterThan(inicio);
  return corpo.slice(inicio, fim);
}

beforeAll(() => {
  // A última redefinição da cadeia é o que a produção executa depois do
  // `update.sh`; o banco do harness nasce só com o baseline.
  sql(ULTIMA.corpo);

  sql(`
    insert into auth.users (id, email) values ('${DONO}', 'lgpd-voz-6031@invariant.test')
    on conflict (id) do nothing;

    insert into organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'lgpd-voz-6031', 'Org de Prova', 'Org de Prova'),
      ('${ORG_VIZINHA}', 'lgpd-voz-6031-vizinha', 'Org Vizinha', 'Org Vizinha')
    on conflict (id) do nothing;

    insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
    values
      ('${SESSAO}', '${ORG}', 'lgpd-voz-6031', 'WORKING', decode('00', 'hex')),
      ('${SESSAO_VIZINHA}', '${ORG_VIZINHA}', 'lgpd-voz-6031-vizinha', 'WORKING', decode('00', 'hex'))
    on conflict (id) do nothing;

    insert into lgpd_requests (id, organization_id, request_type, source, scope, due_at) values
      ('${REQ}', '${ORG}', 'redact', 'manual', 'contact', now() + interval '15 days'),
      ('${PEDIDO_VIZINHO}', '${ORG_VIZINHA}', 'redact', 'manual', 'contact', now() + interval '15 days')
    on conflict (id) do nothing;

    insert into contacts (id, organization_id, display_name, phone_number) values
      ('${CONTATO}', '${ORG}', 'Maria Souza', '${TELEFONE}'),
      ('${CONTATO_INTOCADO}', '${ORG}', 'Pedro Lima', '+5511900000002'),
      ('${CONTATO_JA_LIMPO}', '${ORG}', 'Joana Alves', '+5511900000003'),
      ('${CONTATO_SEM_LIGACAO}', '${ORG}', 'Sem Ligação', '+5511900000004'),
      ('${CONTATO_VIZINHO}', '${ORG_VIZINHA}', 'Maria Souza', '${TELEFONE}')
    on conflict (id) do update set
      display_name = excluded.display_name,
      phone_number = excluded.phone_number,
      is_anonymized = false,
      anonymized_at = null;

    insert into voice_calls
      (id, organization_id, channel_session_id, contact_id, wacalls_call_id, direction,
       peer_phone, status, transcript, duration_ms, created_by)
    values
      ('${LIGACAO_1}', '${ORG}', '${SESSAO}', '${CONTATO}', 'call-6031-1', 'inbound',
       '${TELEFONE}', 'ended',
       jsonb_build_array(jsonb_build_object('speaker', 'customer', 'text', '${TRANSCRICAO_1}')), 720000, '${DONO}'),
      ('${LIGACAO_2}', '${ORG}', '${SESSAO}', '${CONTATO}', 'call-6031-2', 'outbound',
       '${TELEFONE}', 'ended',
       jsonb_build_array(jsonb_build_object('speaker', 'customer', 'text', '${TRANSCRICAO_2}')), 95000, '${DONO}'),
      ('${LIGACAO_INTOCADA}', '${ORG}', '${SESSAO}', '${CONTATO_INTOCADO}', 'call-6031-3', 'inbound',
       '+5511900000002', 'ended',
       jsonb_build_array(jsonb_build_object('speaker', 'customer', 'text', '${TRANSCRICAO_INTOCADA}')), 60000, '${DONO}'),
      ('${LIGACAO_JA_LIMPA}', '${ORG}', '${SESSAO}', '${CONTATO_JA_LIMPO}', 'call-6031-4', 'inbound',
       '+5511900000003', 'ended', null, 30000, '${DONO}'),
      ('${LIGACAO_VIZINHA}', '${ORG_VIZINHA}', '${SESSAO_VIZINHA}', '${CONTATO_VIZINHO}', 'call-6031-5', 'inbound',
       '${TELEFONE}', 'ended',
       jsonb_build_array(jsonb_build_object('speaker', 'customer', 'text', '${TRANSCRICAO_INTOCADA}')), 40000, '${DONO}')
    on conflict (id) do update set
      transcript = excluded.transcript,
      peer_phone = excluded.peer_phone,
      owner_user_id = null,
      created_by = excluded.created_by;
  `);

  // O dono entra em UPDATE e não no VALUES: `on conflict do update` acima tem de
  // soltá-lo para o caso da reexecução, e o INSERT não pode depender da ordem.
  sql(`update voice_calls set owner_user_id = '${DONO}'
        where organization_id in ('${ORG}', '${ORG_VIZINHA}');`);
});

afterAll(() => {
  sql(`
    delete from voice_calls where organization_id in ('${ORG}', '${ORG_VIZINHA}');
    delete from contacts where organization_id in ('${ORG}', '${ORG_VIZINHA}');
    delete from lgpd_requests where organization_id in ('${ORG}', '${ORG_VIZINHA}');
    delete from channel_sessions where organization_id in ('${ORG}', '${ORG_VIZINHA}');
    delete from organizations where id in ('${ORG}', '${ORG_VIZINHA}');
  `);
});

describe("LGPD: a transcrição da ligação não sobrevive à anonimização", () => {
  it("GUARDA: o corpo INSTALADO redige a transcrição junto do telefone e do dono", () => {
    const bloco = blocoDaTranscricao();
    expect(ULTIMA.arquivo).toMatch(/^\d{14}_\d{4}_/);
    expect(
      bloco,
      `O passo voice_calls da ÚLTIMA redefinição (${ULTIMA.arquivo}) não zera \`transcript\`. ` +
        "A transcrição é o que a pessoa FALOU — nome e endereço em texto — e sobrevive à " +
        "anonimização ligada ao contact_id. Causa típica: a definição foi derivada de uma " +
        "cópia anterior à 0348, que é quem introduziu esta linha.",
    ).toContain("transcript = null");
    // Os três campos que a versão em vigor já redigia não podem sair no lugar
    // — trocar um vazamento por outro é o mesmo defeito.
    expect(bloco).toContain("peer_phone = v_anon_label");
    expect(bloco).toContain("owner_user_id = null");
    expect(bloco).toContain("created_by = null");
  });

  it("as DUAS ligações do titular ficam sem transcrição, e o resto do registro fica", () => {
    const rotulo = umValor(
      `select fn_lgpd_cascade_redact_contact('${ORG}', '${CONTATO}', '${REQ}')->>'already_anonymized'`,
    );
    expect(rotulo, "a cascata devolveu `already_anonymized=true` para um contato vivo").toBe("false");

    const nulas = linhas(
      `select count(*) from voice_calls
        where contact_id = '${CONTATO}' and transcript is null`,
    );
    expect(nulas, "a transcrição sobreviveu à anonimização").toEqual(["2"]);

    const etiqueta = umValor(`select display_name from contacts where id = '${CONTATO}'`);
    expect(etiqueta).toMatch(/^Cliente Anonimizado #/);

    // Campo a campo: o que a versão em vigor já redigia continua redigido.
    const linhasLigacao = linhas(`
      select peer_phone, coalesce(owner_user_id::text, 'null'), coalesce(created_by::text, 'null'),
             status, direction, duration_ms
        from voice_calls where id = '${LIGACAO_1}';
    `);
    expect(linhasLigacao).toEqual([`${etiqueta}|null|null|ended|inbound|720000`]);
  });

  it("idempotente: a segunda chamada não erra e a transcrição continua nula", () => {
    const jaFeito = umValor(
      `select fn_lgpd_cascade_redact_contact('${ORG}', '${CONTATO}', '${REQ}')->>'already_anonymized'`,
    );
    expect(jaFeito).toBe("true");
    expect(
      linhas(`select count(*) from voice_calls where contact_id = '${CONTATO}' and transcript is not null`),
    ).toEqual(["0"]);
  });

  it("ligação que já estava sem transcrição continua nula, sem erro", () => {
    expect(
      umValor(
        `select fn_lgpd_cascade_redact_contact('${ORG}', '${CONTATO_JA_LIMPO}', '${REQ}')->>'already_anonymized'`,
      ),
    ).toBe("false");
    expect(
      linhas(`select count(*) from voice_calls where id = '${LIGACAO_JA_LIMPA}' and transcript is null`),
    ).toEqual(["1"]);
  });

  it("contato sem nenhuma ligação não quebra a cascata", () => {
    expect(
      umValor(
        `select fn_lgpd_cascade_redact_contact('${ORG}', '${CONTATO_SEM_LIGACAO}', '${REQ}')->'counts'->>'voice_calls'`,
      ),
    ).toBe("0");
  });

  it("a redação NÃO vaza para a ligação de outro contato", () => {
    // Controle positivo do escopo: o contato intocado da MESMA organização
    // continua com transcrição, telefone e dono.
    const intocada = linhas(`
      select transcript->0->>'text', peer_phone, coalesce(owner_user_id::text, 'null')
        from voice_calls where id = '${LIGACAO_INTOCADA}';
    `);
    expect(intocada).toEqual([`${TRANSCRICAO_INTOCADA}|+5511900000002|${DONO}`]);

    // E o do mesmo telefone na OUTRA organização — a cascata filtra por
    // `organization_id` E `contact_id`, não por telefone.
    const vizinha = linhas(`
      select transcript->0->>'text', peer_phone, coalesce(owner_user_id::text, 'null')
        from voice_calls where id = '${LIGACAO_VIZINHA}';
    `);
    expect(vizinha).toEqual([`${TRANSCRICAO_INTOCADA}|${TELEFONE}|${DONO}`]);
  });
});
