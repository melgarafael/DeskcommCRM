import { beforeAll, describe, expect, it } from "vitest";

import {
  GOV_AGENT_A,
  GOV_AGENT_B,
  GOV_CONTACT_1,
  GOV_CONTACT_2,
  GOV_CONV_AGENT_B,
  GOV_CONV_UNASSIGNED,
  GOV_MANAGER,
  GOV_ORG,
  GOV_SESSION,
  countAs,
  indexExists,
  lastLine,
  seedGov,
  sql,
} from "./gov-helpers";

/**
 * A BUSCA DO INBOX USA O ÍNDICE DE TRIGRAMA — COMO `authenticated`
 * (#1355, fatia 1, item 1 do parecer de 14/11).
 *
 * ─── Por que este arquivo existe ────────────────────────────────────────────
 * O índice `idx_messages_body_trgm` (migration 9643) foi criado para tirar
 * `body ILIKE '%termo%'` do seq scan, e o número que o justificou (0,62 ms)
 * tinha sido medido como DONO da tabela. Sob RLS — o papel da rota — o plano é
 * outro: `ilike` não é `leakproof`, e o planejador não pode empurrá-lo para o
 * índice antes de avaliar a política. Medido com 200.000 mensagens: 2.110 ms,
 * 197.753 avaliações de `messages_select`, para devolver 3 linhas.
 *
 * A fatia conserta isso com `fn_mensagens_da_busca` (migration 9644), no molde
 * de `fn_contatos_da_busca` (#4326): o casamento de texto roda `security
 * definer`, fora da política, confere a organização contra `fn_user_org_ids()`,
 * devolve SÓ ids; o módulo relê as linhas com o client da SESSÃO por
 * `id in (...)`, e igualdade de uuid é `leakproof` — então a RLS continua
 * decidindo o que a pessoa vê. Este arquivo mede as duas metades:
 *
 *   1. o casamento CHEGA no índice (plano e contador do Postgres, não a
 *      definição do índice — um índice não usado tem a mesma definição);
 *   2. o RECORTE de visibilidade é da FUNÇÃO, e vem ANTES do teto: ela devolve
 *      só id de mensagem cuja conversa quem chama pode abrir — a mesma régua de
 *      `conversations_select` (`fn_can_view_conversation` + participante +
 *      setor) —, e o `p_limite` conta as VISÍVEIS. Antes (parecer de 28/11,
 *      item 1) o teto cortava a organização inteira e a RLS só era aplicada na
 *      releitura: uma atendente restrita recebia ZERO quando as `p_limite`
 *      mensagens mais novas estavam em conversas que ela não abre. A releitura
 *      por `id in (...)` continua sob RLS e é a segunda barreira, não a única.
 *
 * Sabotagem: devolver a função para `security invoker` (o desenho antigo, com o
 * `ilike` de volta dentro da RLS) deixa o caso do contador VERMELHO; apagar o
 * índice deixa o caso do plano VERMELHO; e mover o `limit` para antes do
 * recorte de visibilidade deixa o caso da atendente restrita VERMELHO.
 */

const TERMO = "xilofone-lunar-9644";

const MSG_DA_FILA = "96440000-aaaa-4000-8000-000000000001"; // conversa sem dono
const MSG_DO_B = "96440000-aaaa-4000-8000-000000000002"; // conversa do AGENT_B
const MSG_REVOGADA = "96440000-aaaa-4000-8000-000000000003";
const MSG_OCULTA = "96440000-aaaa-4000-8000-000000000004";
const MSG_CEM_POR_CENTO = "96440000-aaaa-4000-8000-000000000005";
const MSG_DUAS_PALAVRAS = "96440000-aaaa-4000-8000-000000000006";

/**
 * O CASO DO PARECER DE 28/11 (item 1): uma atendente de visibilidade restrita,
 * mais de `p_limite` mensagens INVISÍVEIS e MAIS NOVAS que casam o termo, e UMA
 * visível mais antiga. A busca dela tem de achar a visível.
 */
const TERMO_RESTRITA = "girassol-visivel-1355";
const MSG_VISIVEL_ANTIGA = "96440000-aaaa-4000-8000-000000000007";
/** 160 > 150 (`p_limite` do caso) — o teto não pode engolir a única visível. */
const INVISIVEIS_MAIS_NOVAS = 160;

/** Outra organização: existe só para provar que o termo não atravessa tenant. */
const ORG_B = "96440000-0000-4000-8000-0000000000b1";
const USER_ORG_B = "96440000-1111-4000-8000-0000000000b1";
const CONTACT_ORG_B = "96440000-3333-4000-8000-0000000000b1";
const SESSION_ORG_B = "96440000-2222-4000-8000-0000000000b1";
const CONV_ORG_B = "96440000-4444-4000-8000-0000000000b1";
const MSG_ORG_B = "96440000-aaaa-4000-8000-0000000000b1";

/** O predicado da função, sem plpgsql — é ele que o plano abaixo mede. */
function casamento(org: string, padrao: string, limite = 150): string {
  return `
    select m.id from public.messages m
     where m.organization_id = '${org}'
       and m.body ilike '${padrao}'
       and m.revoked_at is null
       and m.metadata->>'crm_hidden_at' is null
     order by m.sent_at desc
     limit ${limite};`;
}

/** Chama a função como a pessoa, pelo mesmo caminho de `auth.uid()` da produção. */
function idsComo(usuario: string, argumentos: string): string[] {
  const saida = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${usuario}"}', false);
    select coalesce(string_agg(message_id::text, ','), '-')
      from public.fn_mensagens_da_busca(${argumentos});
  `);
  const linha = lastLine(saida);
  return linha === "-" ? [] : linha.split(",");
}

/**
 * A RELEITURA que o módulo faz: ids da função, linhas pelo client da sessão.
 * `countAs` roda como `authenticated`, então é a policy quem responde.
 */
function releituraComo(usuario: string, org: string, padrao: string): number {
  return countAs(
    usuario,
    `select count(*) from public.messages m
      where m.id = any (select f.message_id from public.fn_mensagens_da_busca(
              p_org => '${org}', p_termo => '${padrao}', p_limite => 150) f)
        and m.revoked_at is null
        and m.metadata->>'crm_hidden_at' is null;`,
  );
}

beforeAll(() => {
  seedGov();

  const scriptDoSeed = `
    -- Os eventos de mensagem (trg_messages_emit_event) não interessam a este
    -- arquivo: o que se mede é PLANO. Desligá-los evita 20 mil eventos no
    -- enchimento, e é o mesmo recurso que o seed de medição do PR usa.
    set session_replication_role = replica;

    insert into public.organizations (id, slug, legal_name, display_name)
    values ('${ORG_B}', 'invariante-9644-b', 'Invariante 9644 B', 'Inv 9644 B')
    on conflict (id) do nothing;

    insert into auth.users (id, email)
    values ('${USER_ORG_B}', 'agente.b.9644@invariant.test')
    on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at)
    values ('${USER_ORG_B}', '${ORG_B}', 'manager', now())
    on conflict do nothing;

    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
    values ('${SESSION_ORG_B}', '${ORG_B}', 'inv-9644-b', '\\x00'::bytea)
    on conflict (id) do nothing;

    insert into public.contacts (id, organization_id, display_name)
    values ('${CONTACT_ORG_B}', '${ORG_B}', 'Contato 9644 B')
    on conflict (id) do nothing;

    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
    values ('${CONV_ORG_B}', '${ORG_B}', '${CONTACT_ORG_B}', '${SESSION_ORG_B}', 'open')
    on conflict (id) do nothing;

    insert into public.messages
      (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, body, metadata, revoked_at)
    values
      ('${MSG_DA_FILA}', '${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_SESSION}',
       '${GOV_CONTACT_1}', 'text', 'inbound', 'a fila tambem fala de ${TERMO}', '{}'::jsonb, null),
      ('${MSG_DO_B}', '${GOV_ORG}', '${GOV_CONV_AGENT_B}', '${GOV_SESSION}',
       '${GOV_CONTACT_2}', 'text', 'inbound', 'so falo disso com o dono: ${TERMO}', '{}'::jsonb, null),
      -- Revogada e oculta: existem na tabela, o fio não as mostra, a busca
      -- também não pode devolvê-las pela porta dos fundos.
      ('${MSG_REVOGADA}', '${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_SESSION}',
       '${GOV_CONTACT_1}', 'text', 'inbound', 'revogada mas ainda com ${TERMO}', '{}'::jsonb, now()),
      ('${MSG_OCULTA}', '${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_SESSION}',
       '${GOV_CONTACT_1}', 'text', 'inbound', 'oculta no CRM mas ainda com ${TERMO}',
       '{"crm_hidden_at":"2026-01-01T00:00:00Z"}'::jsonb, null),
      -- O "%" digitado tem de continuar LITERAL; o "*" vira "%" no módulo, e é
      -- o formato que chega aqui. (Nada de crase dentro deste template: crase
      -- fecha o literal e o script do seed vira NaN — foi medido.)
      ('${MSG_CEM_POR_CENTO}', '${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_SESSION}',
       '${GOV_CONTACT_1}', 'text', 'inbound', 'desconto de 100% fechado no mes', '{}'::jsonb, null),
      ('${MSG_DUAS_PALAVRAS}', '${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_SESSION}',
       '${GOV_CONTACT_1}', 'text', 'inbound', 'pedido de orcamento urgente', '{}'::jsonb, null),
      ('${MSG_ORG_B}', '${ORG_B}', '${CONV_ORG_B}', '${SESSION_ORG_B}',
       '${CONTACT_ORG_B}', 'text', 'inbound', 'outra empresa falando de ${TERMO}', '{}'::jsonb, null)
    on conflict (id) do nothing;

    -- ─── O CASO DA ATENDENTE RESTRITA (parecer de 28/11, item 1) ─────────────
    -- 160 mensagens na conversa do AGENT_B — INVISÍVEIS para a AGENT_A —, todas
    -- MAIS NOVAS que a única que ela abre. Ids determinísticos (rerun é on
    -- conflict do nothing): o prefixo tem de escapar do retrato '96440000-aaaa%'.
    insert into public.messages
      (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, body, sent_at)
    select ('96440000-bbbb-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
           '${GOV_ORG}', '${GOV_CONV_AGENT_B}', '${GOV_SESSION}',
           '${GOV_CONTACT_2}', 'text', 'inbound',
           'invisivel para a atendente A ' || g || ' ${TERMO_RESTRITA}',
           timestamptz '2026-06-01 12:00:00-03' + (g || ' seconds')::interval
      from generate_series(1, ${INVISIVEIS_MAIS_NOVAS}) g
    on conflict (id) do nothing;

    insert into public.messages
      (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, body, sent_at)
    values
      ('${MSG_VISIVEL_ANTIGA}', '${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_SESSION}',
       '${GOV_CONTACT_1}', 'text', 'inbound', 'a atendente A abre esta: ${TERMO_RESTRITA}',
       timestamptz '2025-01-01 09:00:00-03')
    on conflict (id) do nothing;
  `;
  sql(scriptDoSeed);

  // ─── 20.000 mensagens de enchimento, em lotes ───────────────────────────────
  //
  // O volume é o que dá ao planejador motivo de preferir o GIN. Medido nesta
  // forma (corpo de ~200 caracteres, ordem por `sent_at`): 20 mil já invertem o
  // plano para `Bitmap Index Scan`; abaixo de ~5 mil a tabela cabe em poucas
  // páginas e o seq scan é mais barato DE VERDADE — a asserção mediria o tamanho
  // da tabela, não o defeito. Em lotes de 5.000 porque um `insert ... select`
  // grande demais estoura o lock table do container de teste.
  for (let lote = 0; lote < 4; lote++) {
    const de = lote * 5000 + 1;
    sql(`
      set session_replication_role = replica;
      insert into public.messages
        (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, body)
      select gen_random_uuid(), '${GOV_ORG}', '${GOV_CONV_UNASSIGNED}',
             '${GOV_SESSION}', '${GOV_CONTACT_1}', 'text', 'inbound',
             'enchimento ' || g || ' ' || repeat('palavra comum do dia a dia ', 8)
        from generate_series(${de}, ${de + 4999}) g;
    `);
  }

  // Leitura de conferência do próprio seed: se a preparação não plantou as
  // linhas, a asserção do índice mediria uma tabela sem o termo e passaria por
  // engano (índice usado para devolver zero). Um número fora do esperado aqui
  // falha com o retrato na mão, em vez de virar um vermelho confuso adiante.
  const retrato = lastLine(
    sql(`select (select count(*) from public.messages where id in
                    ('${MSG_DA_FILA}','${MSG_DO_B}','${MSG_REVOGADA}','${MSG_OCULTA}',
                     '${MSG_CEM_POR_CENTO}','${MSG_DUAS_PALAVRAS}'))
                || '/' || (select count(*) from public.messages where organization_id = '${GOV_ORG}')
                || '/' || (select count(*) from public.conversations where organization_id = '${GOV_ORG}')
                || '/' || (select count(*) from public.messages where organization_id = '${GOV_ORG}' and body ilike '%${TERMO}%')
                || '/' || (select count(*) from public.messages where id::text like '96440000-aaaa%');`),
  );
  expect(
    retrato,
    `seed não plantou o que os casos medem: esperado 6 ids 9644 na org A / 20.167 mensagens ` +
      `(20.000 de enchimento + 6 do seed + 160 invisíveis + 1 visível) / 3 conversas / 4 com o ` +
      `termo / 8 ids 9644 no total`,
  ).toBe(
    "6/20167/3/4/8",
  );

  // A LISTA PENDENTE DO GIN TEM DE ESTAR LIMPA — o GIN nasce com `fastupdate` e
  // o planejador cobra a varredura da lista ao estimar o custo do índice. Sem
  // limpar, a asserção mediria a idade da lista, não o índice (é o mesmo
  // cuidado do invariante da busca de contatos).
  sql(`
    do $limpa$
    begin
      if to_regclass('idx_messages_body_trgm') is not null then
        perform gin_clean_pending_list('idx_messages_body_trgm');
      end if;
    end
    $limpa$;
    vacuum analyze public.messages;
    set session_replication_role = origin;
  `);
});

describe("a busca do Inbox usa o índice de trigrama", () => {
  it("⭐ o PLANO do casamento é `Bitmap Index Scan` em `idx_messages_body_trgm`", () => {
    // Roda como dono da tabela porque é o papel da função (`security definer`)
    // — é exatamente essa a razão de a função existir. O caso seguinte mostra o
    // contraste sob RLS.
    const plano = sql(`explain (format text, costs off) ${casamento(GOV_ORG, `%${TERMO}%`)}`);

    expect(plano, `o plano não usa o índice de trigrama:\n${plano}`).toContain(
      "idx_messages_body_trgm",
    );
    expect(plano, `o plano não é de índice:\n${plano}`).toMatch(/Bitmap Index Scan|Index Scan/);
  });

  it("⛔ a MESMA consulta sob `authenticated` NÃO usa o índice — o defeito que a função contorna", () => {
    // `ilike` não é `leakproof`: com a política no caminho, o planejador não
    // pode empurrá-lo para o índice e o plano vira varredura da organização.
    // Se algum dia o plano passar a usar o índice sob RLS, este caso fica
    // vermelho — e aí a função pode ser dispensada.
    const plano = sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${GOV_AGENT_A}"}', false);
      explain (format text, costs off) ${casamento(GOV_ORG, `%${TERMO}%`)};
    `);

    expect(plano, `o plano sob RLS passou a usar o índice:\n${plano}`).not.toContain(
      "idx_messages_body_trgm",
    );
    expect(plano, `o plano deixou de ser varredura — reveja o desenho:\n${plano}`).toContain(
      "Seq Scan",
    );
  });

  it("⭐ a chamada de verdade, como `authenticated`, passa pelo índice (contador do Postgres)", () => {
    const contador = () => {
      const saida = sql(`
        select pg_stat_force_next_flush();
        select coalesce(sum(idx_scan), 0) from pg_stat_user_indexes
         where indexrelname = 'idx_messages_body_trgm';
      `);
      return Number(lastLine(saida));
    };

    const antes = contador();
    const ids = idsComo(GOV_AGENT_A, `p_org => '${GOV_ORG}', p_termo => '${TERMO}'`);
    const depois = contador();

    // A AGENT_A só abre a conversa da fila — o recorte por pessoa agora é da
    // função (ver o caso do contrato invertido abaixo), e o índice continua
    // sendo usado no casamento.
    expect(ids).toEqual([MSG_DA_FILA]);
    expect(
      depois - antes,
      "a função não passou pelo idx_messages_body_trgm — o casamento voltou a varrer a " +
        "organização. Sem o índice a busca continua CORRETA e fica LENTA: é o defeito do parecer.",
    ).toBeGreaterThan(0);
  });

  it("⭐ a função NÃO devolve id de conversa que quem chama não abre — o recorte é dela", () => {
    // CONTRATO INVERTIDO pelo parecer de 28/11 (item 1). A fatia anterior
    // devolvia os ids da ORGANIZAÇÃO inteira e deixava a RLS filtrar na
    // releitura; quando as mensagens mais novas que casavam o termo estavam em
    // conversas alheias, o `limit` as consumia e a busca da atendente voltava
    // vazia. Agora a função aplica a MESMA régua de `conversations_select`
    // ANTES do teto: a AGENT_A (agent, `own_and_unassigned`) só abre a conversa
    // da fila, então o id da conversa do AGENT_B nem sai da função.
    expect(idsComo(GOV_AGENT_A, `p_org => '${GOV_ORG}', p_termo => '${TERMO}'`)).toEqual([
      MSG_DA_FILA,
    ]);

    // A releitura por id (o que o módulo faz) confirma o mesmo conjunto: a RLS
    // continua sendo a segunda barreira, e as duas concordam.
    expect(releituraComo(GOV_AGENT_A, GOV_ORG, `%${TERMO}%`)).toBe(1);

    // O dono vê a dele e a da fila; o manager vê as duas — o recorte é por
    // pessoa, não uma perda de resultado para quem pode abrir.
    expect(idsComo(GOV_AGENT_B, `p_org => '${GOV_ORG}', p_termo => '${TERMO}'`)).toHaveLength(2);
    expect(idsComo(GOV_MANAGER, `p_org => '${GOV_ORG}', p_termo => '${TERMO}'`)).toHaveLength(2);
  });

  it("⭐ o recorte vem ANTES do `limit`: > p_limite invisíveis mais NOVAS não escondem a visível", () => {
    // O caso exato do parecer de 28/11: a atendente restrita, 160 mensagens que
    // ela NÃO abre e que são MAIS NOVAS que a única que ela abre. Com o `limit`
    // antes da visibilidade, as 150 mais novas são todas invisíveis e a busca
    // volta vazia — medido por quem revisou em 22/11: 1 pelo `select` direto,
    // 0 pela função.
    expect(
      idsComo(GOV_AGENT_A, `p_org => '${GOV_ORG}', p_termo => '${TERMO_RESTRITA}', p_limite => 150`),
    ).toEqual([MSG_VISIVEL_ANTIGA]);

    // Controle de que o caso mede ORDEM, e não ausência: as invisíveis existem,
    // casam o termo e são mais novas que a visível.
    expect(
      lastLine(
        sql(`select count(*) from public.messages
              where conversation_id = '${GOV_CONV_AGENT_B}'
                and body ilike '%${TERMO_RESTRITA}%'
                and sent_at > (select sent_at from public.messages where id = '${MSG_VISIVEL_ANTIGA}');`),
      ),
    ).toBe(String(INVISIVEIS_MAIS_NOVAS));

    // Quem abre as duas conversas recebe as 161 — o recorte não some com
    // resultado de ninguém que pode ver.
    expect(
      idsComo(GOV_AGENT_B, `p_org => '${GOV_ORG}', p_termo => '${TERMO_RESTRITA}', p_limite => 1000`),
    ).toHaveLength(INVISIVEIS_MAIS_NOVAS + 1);
  });

  it("⭐ quem não é membro da organização recebe ZERO, e não erro", () => {
    expect(idsComo(GOV_AGENT_A, `p_org => '${ORG_B}', p_termo => '${TERMO}'`)).toEqual([]);
    expect(idsComo(USER_ORG_B, `p_org => '${GOV_ORG}', p_termo => '${TERMO}'`)).toEqual([]);
  });

  it("⭐ o termo não atravessa organização: a mensagem da org B só sai para a org B", () => {
    expect(idsComo(USER_ORG_B, `p_org => '${ORG_B}', p_termo => '${TERMO}'`)).toEqual([MSG_ORG_B]);
    // A prova de que ela existe e casaria: o mesmo termo, medido como dono.
    expect(
      lastLine(sql(`select count(*) from public.messages where id = '${MSG_ORG_B}' and body ilike '%${TERMO}%';`)),
    ).toBe("1");
  });

  it("⭐ o service role (auth.uid() nulo) continua achando — é o caminho do MCP", () => {
    const saida = sql(`
      set role service_role;
      select count(*) from public.fn_mensagens_da_busca(
        p_org => '${GOV_ORG}', p_termo => '${TERMO}');
    `);
    expect(lastLine(saida)).toBe("2");
  });

  it("mensagem revogada e mensagem oculta no CRM ficam fora", () => {
    // As duas existem e casam o termo; o fio não as mostra, então a busca não
    // as devolve — nem pela função, nem pela releitura.
    expect(
      lastLine(sql(`select count(*) from public.messages
                     where id in ('${MSG_REVOGADA}', '${MSG_OCULTA}') and body ilike '%${TERMO}%';`)),
    ).toBe("2");
    expect(idsComo(GOV_MANAGER, `p_org => '${GOV_ORG}', p_termo => '${TERMO}'`)).toHaveLength(2);
    expect(releituraComo(GOV_MANAGER, GOV_ORG, `%${TERMO}%`)).toBe(2);
  });

  it("o `%` digitado continua LITERAL e o `*` vira `%` (o módulo traduz)", () => {
    expect(idsComo(GOV_MANAGER, `p_org => '${GOV_ORG}', p_termo => '100\\%'`)).toEqual([
      MSG_CEM_POR_CENTO,
    ]);
    // Duas palavras: o módulo manda `pedido%orcamento` (era `pedido*orcamento`
    // no `ilike` do PostgREST, que traduz `*` para `%`).
    expect(idsComo(GOV_MANAGER, `p_org => '${GOV_ORG}', p_termo => 'pedido%orcamento'`)).toEqual([
      MSG_DUAS_PALAVRAS,
    ]);
  });

  it("termo vazio não devolve a organização inteira", () => {
    expect(idsComo(GOV_MANAGER, `p_org => '${GOV_ORG}'`)).toEqual([]);
    expect(idsComo(GOV_MANAGER, `p_org => '${GOV_ORG}', p_termo => ''`)).toEqual([]);
  });

  it("o teto de linhas é respeitado", () => {
    // Com 20 mil mensagens de enchimento, `%` casa tudo — e a função devolve no
    // máximo o que o chamador pediu.
    expect(idsComo(GOV_MANAGER, `p_org => '${GOV_ORG}', p_termo => '%', p_limite => 120`)).toHaveLength(
      120,
    );
  });

  it("os grants fecham `anon` e abrem só a sessão e o servidor", () => {
    const linha = lastLine(
      sql(`
        select has_function_privilege('anon', 'public.fn_mensagens_da_busca(uuid,text,integer)', 'execute')::text
            || ',' ||
               has_function_privilege('authenticated', 'public.fn_mensagens_da_busca(uuid,text,integer)', 'execute')::text
            || ',' ||
               has_function_privilege('service_role', 'public.fn_mensagens_da_busca(uuid,text,integer)', 'execute')::text;
      `),
    );
    expect(linha).toBe("false,true,true");
  });

  it("o índice é GIN de trigrama sobre `body` (não é outro índice com nome parecido)", () => {
    expect(indexExists("idx_messages_body_trgm")).toBe(true);
    const definicao = sql(`select pg_get_indexdef('public.idx_messages_body_trgm'::regclass);`);
    expect(definicao).toContain("USING gin");
    expect(definicao).toContain("gin_trgm_ops");
    expect(definicao).toContain("body");
  });
});
