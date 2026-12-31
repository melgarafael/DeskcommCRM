import { beforeAll, describe, expect, it } from "vitest";

import { GOV_ORG, GOV_VIEWER, lastLine, seedGov, sql } from "./gov-helpers";

/**
 * E-MAIL DA FICHA E PRÉVIA DA CONVERSA TÊM ÍNDICE QUE SERVE
 * (issue #4326, item 4 — a fatia que sobrou depois da 9421 e da 9644).
 *
 * ─── Por que este arquivo existe ────────────────────────────────────────────
 * A busca de contatos (`contacts/_handler.ts`) monta um `or` de quatro braços, e
 * a do Inbox monta outro com a prévia da conversa. Um `or` só vira `BitmapOr`
 * quando TODOS os braços têm índice utilizável: um braço sem índice derruba o
 * plano inteiro para varredura da organização. O nome tinha trigrama desde a
 * 9098, o telefone entrou na 9421 e o endereço na 9649; **e-mail** e
 * **`last_message_preview`** eram os dois últimos sem.
 *
 * O que um teste de unidade não alcança: o handler monta o `or=`, mas quem
 * decide usar índice é o PLANEJADOR. Por isso a prova aqui é de plano
 * (`EXPLAIN`) e de CONTADOR (`pg_stat_user_indexes.idx_scan`) — um índice criado
 * e nunca usado tem a mesma definição do usado, e é esse o defeito.
 *
 * ─── O limite, medido e fixado ──────────────────────────────────────────────
 * Sob `authenticated` (a tela, com RLS na tabela) `like`/`ilike` não são
 * `leakproof` e o planejador não os usa como condição de índice: o plano
 * continua `Seq Scan`, como antes deste bloco. Quem usa o índice é o caminho
 * SEM RLS — service role (MCP, token de integração, worker) —, e é isso que o
 * último caso fixa. Se um dia o plano sob RLS passar a usar o índice, aquele
 * caso fica vermelho e a busca de Contatos/seletores (fatia declarada na 9421)
 * pode voltar a ser uma consulta direta.
 */

const ORG = GOV_ORG;
const USUARIO = GOV_VIEWER;

/** Ficha que só casa pelo E-MAIL — maiúsculas de propósito: a busca é `ilike`. */
const CONTATO_DO_EMAIL = "97100000-3333-4000-8000-000000000001";
const EMAIL_DO_CONTATO = "Fornecedor.Raro@Prova4326.test";
const TERMO_DO_EMAIL = "fornecedor.raro@prova4326";

/** Conversa que só casa pela PRÉVIA da última mensagem. */
const CONVERSA_DA_PREVIA = "97100000-4444-4000-8000-000000000001";
const TERMO_DA_PREVIA = "orcamento prova4326";

/** O termo não existe em lugar nenhum: controle de vacuidade. */
const TERMO_QUE_NAO_EXISTE = "zzz-nao-existe-4326";

/**
 * 40 mil fichas de enchimento, em lotes.
 *
 * O volume não é enfeite: com poucos milhares de linhas a tabela cabe em poucas
 * páginas e a varredura sequencial é mais barata DE VERDADE — a asserção de
 * plano mediria o tamanho da tabela, não o defeito (medido na 9421: 6.000 linhas
 * ainda dão `Seq Scan` como dono da tabela). E um `insert … select` acima de
 * ~6.000 linhas estoura o lock table do container de teste
 * (`out of shared memory / max_locks_per_transaction`), então cada lote é uma
 * transação.
 *
 * Sem telefone e sem e-mail: o enchimento existe para dar VOLUME à tabela, e
 * deixar as colunas indexadas vazias mantém a lista pendente do GIN curta.
 */
function semearEnchimento(): void {
  for (let lote = 0; lote < 10; lote++) {
    const de = lote * 4000 + 1;
    sql(`
      insert into public.contacts (id, organization_id, display_name)
      select ('97100000-5555-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
             '${ORG}', 'Filler ' || g || ' Prova'
        from generate_series(${de}, ${de + 3999}) g
      on conflict (id) do nothing;
    `);
  }
}

/** Conversas de enchimento sobre as fichas de enchimento, em lotes. */
function semearConversas(): void {
  // 20 mil, e não um punhado: abaixo disso a tabela cabe em poucas páginas e a
  // varredura sequencial é mais barata de verdade — o `EXPLAIN` do teste mediria
  // o tamanho da tabela, não o defeito. Medido: com 2.000 conversas o plano
  // continua `Seq Scan` mesmo com o índice criado; com 20.000, `BitmapOr`.
  for (let lote = 0; lote < 20; lote++) {
    const de = lote * 1000 + 1;
    sql(`
      insert into public.conversations
        (id, organization_id, contact_id, channel_session_id, status, last_message_at, last_message_preview)
      select ('97100000-6666-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
             '${ORG}',
             ('97100000-5555-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
             'cccccccc-2222-4000-8000-000000000001',
             'open', now() - (g || ' minutes')::interval, 'mensagem numero ' || g
        from generate_series(${de}, ${de + 999}) g
      on conflict (id) do nothing;
    `);
  }
}

/** O `or` da busca de contatos, na mesma forma que o handler monta. */
const BUSCA_DE_CONTATOS = (termo: string) => `
  select id from public.contacts
   where organization_id = '${ORG}'
     and is_merged_into is null
     and is_anonymized = false
     and is_personal = false
     and (busca_sem_acento like '%${termo}%'
          or email ilike '%${termo}%'
          or phone_number ilike '%${termo}%'
          or endereco_sem_acento like '%${termo}%')
   order by name nulls last, id
   limit 51
`;

/** O `or` da busca do Inbox, na mesma forma que o handler monta. */
const BUSCA_DO_INBOX = (termo: string) => `
  select id from public.conversations
   where organization_id = '${ORG}'
     and status <> 'closed'
     and (last_message_preview ilike '%${termo}%'
          or contact_id in ('cccccccc-3333-4000-8000-000000000001'::uuid))
   order by last_message_at desc nulls last, id desc
   limit 26
`;

beforeAll(() => {
  seedGov();
  sql(`
    insert into public.contacts (id, organization_id, display_name, email)
      values ('${CONTATO_DO_EMAIL}', '${ORG}', 'Fornecedor Raro', '${EMAIL_DO_CONTATO}')
      on conflict (id) do nothing;
    insert into public.conversations
      (id, organization_id, contact_id, channel_session_id, status, last_message_at, last_message_preview)
      values ('${CONVERSA_DA_PREVIA}', '${ORG}', '${CONTATO_DO_EMAIL}',
              'cccccccc-2222-4000-8000-000000000001', 'open', now(),
              'orcamento prova4326 aprovado')
      on conflict (id) do nothing;
  `);
  semearEnchimento();
  semearConversas();

  // O GIN nasce com `fastupdate = on`: a lista pendente encarece a estimativa do
  // índice e, suja, ele perde para a varredura. Em produção quem limpa é o
  // autovacuum; aqui, sem limpar, a asserção mediria a idade da lista.
  //
  // `if to_regclass(...)` para a sabotagem (apagar o índice) reprovar na
  // ASSERÇÃO, que é onde o defeito aparece — não na preparação.
  sql(`
    do $limpa$
    begin
      if to_regclass('idx_contacts_email_trgm') is not null then
        perform gin_clean_pending_list('idx_contacts_email_trgm');
      end if;
      if to_regclass('idx_conversations_preview_trgm') is not null then
        perform gin_clean_pending_list('idx_conversations_preview_trgm');
      end if;
    end
    $limpa$;
    vacuum analyze public.contacts;
    vacuum analyze public.conversations;
  `);
});

describe("#4326 item 4 — e-mail da ficha e prévia da conversa no índice de trigrama", () => {
  it("os dois índices são GIN de trigrama, nas colunas que a busca usa", () => {
    const definicoes = sql(`
      select string_agg(indexdef, ' | ' order by indexname)
        from pg_indexes
       where schemaname = 'public'
         and indexname in ('idx_contacts_email_trgm', 'idx_conversations_preview_trgm');
    `);

    expect(definicoes, "faltou o índice de trigrama em contacts.email").toContain(
      "idx_contacts_email_trgm",
    );
    expect(definicoes, "faltou o índice de trigrama na prévia da conversa").toContain(
      "idx_conversations_preview_trgm",
    );
    // `gin_trgm_ops` é o operador que atende `'%termo%'`; um btree na mesma coluna
    // existe desde antes (`uniq_contacts_org_email`) e não serve para curinga à
    // esquerda — por isso a contagem é de OPERADOR, não de índice.
    expect(definicoes.match(/gin_trgm_ops/g)?.length ?? 0).toBe(2);
    expect(definicoes).toMatch(/contacts[^|]*email/);
    expect(definicoes).toMatch(/conversations[^|]*last_message_preview/);
  });

  it("⭐ o PLANO da busca de contatos é `BitmapOr` e passa pelo índice de e-mail", () => {
    // Como dono da tabela: é o papel do caminho do token (service role), que
    // bypassa RLS — o mesmo em que o handler do MCP roda.
    const plano = sql(`
      explain (format text, costs off)
      ${BUSCA_DE_CONTATOS("fornecedor.raro")};
    `);

    expect(
      plano,
      `o \`or\` não virou BitmapOr — algum braço segue sem índice:\n${plano}`,
    ).toContain("BitmapOr");
    expect(plano, `o plano não usa idx_contacts_email_trgm:\n${plano}`).toContain(
      "idx_contacts_email_trgm",
    );
    expect(plano, `o plano não é de índice:\n${plano}`).toMatch(/Bitmap Index Scan|Index Scan/);
  });

  it("⭐ o PLANO da busca do Inbox é `BitmapOr` e passa pelo índice da prévia", () => {
    const plano = sql(`
      explain (format text, costs off)
      ${BUSCA_DO_INBOX(TERMO_DA_PREVIA)};
    `);

    expect(plano, `o \`or\` da prévia não virou BitmapOr:\n${plano}`).toContain("BitmapOr");
    expect(plano, `o plano não usa idx_conversations_preview_trgm:\n${plano}`).toContain(
      "idx_conversations_preview_trgm",
    );
  });

  it("⭐ a consulta de verdade passa pelos dois índices (contador, não definição)", () => {
    const contador = (indice: string) => {
      const saida = sql(`
        select pg_stat_force_next_flush();
        select coalesce(sum(idx_scan), 0) from pg_stat_user_indexes
         where indexrelname = '${indice}';
      `);
      return Number(lastLine(saida));
    };

    const antesEmail = contador("idx_contacts_email_trgm");
    sql(`select count(*) from (${BUSCA_DE_CONTATOS("fornecedor.raro")}) t;`);
    const antesPrevia = contador("idx_conversations_preview_trgm");
    sql(`select count(*) from (${BUSCA_DO_INBOX(TERMO_DA_PREVIA)}) t;`);

    expect(
      contador("idx_contacts_email_trgm") - antesEmail,
      "a busca de contatos não tocou idx_contacts_email_trgm — o plano voltou a varrer a organização",
    ).toBeGreaterThan(0);
    expect(
      contador("idx_conversations_preview_trgm") - antesPrevia,
      "a busca do Inbox não tocou idx_conversations_preview_trgm",
    ).toBeGreaterThan(0);
  });

  it("⭐ o resultado não muda: e-mail casa por trecho, sem caixa, e termo inexistente devolve zero", () => {
    const ids = (termo: string) =>
      sql(`${BUSCA_DE_CONTATOS(termo)};`)
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);

    expect(ids(TERMO_DO_EMAIL)).toContain(CONTATO_DO_EMAIL);
    expect(ids(TERMO_QUE_NAO_EXISTE), "termo inexistente devolveu linha").toEqual([]);
    // O nome continua casando como antes (a régua do #3924 não mudou aqui).
    expect(ids("gov invariant contact 1").length).toBeGreaterThan(0);
  });

  it("⛔ sob RLS o MESMO `or` não usa o índice — é o limite declarado, não um regressão", () => {
    // `ilike` não é `leakproof`: com política na tabela, o planejador não pode
    // empurrá-lo para o índice antes de avaliar a linha. Este caso existe para o
    // limite ficar MEDIDO no repositório, e não só no comentário da migration.
    const plano = sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${USUARIO}"}', false);
      explain (format text, costs off)
      ${BUSCA_DE_CONTATOS("fornecedor.raro")};
    `);

    expect(plano, `o plano sob RLS passou a usar o índice:\n${plano}`).not.toContain(
      "idx_contacts_email_trgm",
    );
  });
});
