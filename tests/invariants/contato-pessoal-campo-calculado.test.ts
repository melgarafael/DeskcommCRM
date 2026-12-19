import { beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { pgComoSupabase } from "../pg-como-supabase";
import {
  GOV_AGENT_A,
  GOV_AGENT_B,
  GOV_CONTACT_1,
  GOV_CONV_UNASSIGNED,
  GOV_ORG,
  GOV_SESSION,
  lastLine,
  seedGov,
  sql,
} from "./gov-helpers";

/**
 * O PESSOAL DECIDE NO BANCO, SEM TETO DE QUANTIDADE (issue #6473, migration 9765).
 *
 * Antes, a visibilidade saía de uma lista finita de ids (`.limit(500)` + corte
 * por bytes da URL ~135): acima do teto o pessoal vazava nas abas. Aqui a regra
 * é um campo calculado por tabela (`contato_pessoal` / `contato_dono_pessoal`),
 * então o predicado vale para qualquer quantidade.
 *
 * Este arquivo prova, contra o Postgres do baseline:
 *  - com 2.003 contatos pessoais (1.000 de A, 1.000 de B, 3 sem dono), nenhum
 *    deles passa pelo predicado de trabalho `contato_pessoal = false`;
 *  - a aba Pessoal (`contato_pessoal = true AND contato_dono_pessoal = <ator>`)
 *    devolve SÓ os do dono, e o sem dono não casa com ninguém;
 *  - linha SEM contato (conversation/lead/call) vira `false` e continua aparecendo;
 *  - o mesmo corte vale para `crm_leads` e `voice_calls`;
 *  - a função está concedida a authenticated/service_role e revogada de anon.
 *
 * SABOTAGEM: apagar as funções (ou trocar `coalesce(...,false)` por o flag
 * cru) derruba os casos de existência e de linha sem contato; remover o
 * `and k.is_personal` da função de dono faz o sem-dono/flag errado vazar.
 */

const POR_DONO = 1_000;
const SEM_DONO = 3;
const TOTAL_PESSOAIS = POR_DONO * 2 + SEM_DONO; // 2003 (> 500, o teto antigo)

beforeAll(() => {
  seedGov();

  // 1.000 pessoais de A, 1.000 de B, 3 sem dono — em conjuntos determinísticos.
  sql(`
    insert into public.contacts (id, organization_id, display_name, is_personal, personal_owner_user_id)
    select gen_random_uuid(), '${GOV_ORG}', 'Pessoal A ' || g, true, '${GOV_AGENT_A}'
      from generate_series(1, ${POR_DONO}) g;
    insert into public.contacts (id, organization_id, display_name, is_personal, personal_owner_user_id)
    select gen_random_uuid(), '${GOV_ORG}', 'Pessoal B ' || g, true, '${GOV_AGENT_B}'
      from generate_series(1, ${POR_DONO}) g;
    insert into public.contacts (id, organization_id, display_name, is_personal, personal_owner_user_id)
    select gen_random_uuid(), '${GOV_ORG}', 'Pessoal sem dono ' || g, true, null
      from generate_series(1, ${SEM_DONO}) g;

    -- Uma conversa por contato pessoal (o predicado tem de segurar todas).
    -- Obs.: conversations.contact_id e NOT NULL; o caso "sem contato" existe
    -- só em crm_leads/voice_calls, cobertos abaixo.
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
    select gen_random_uuid(), c.organization_id, c.id, '${GOV_SESSION}', 'open'
      from public.contacts c
     where c.organization_id = '${GOV_ORG}' and c.is_personal = true;

    -- Um negócio por contato pessoal + um negócio sem contato.
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
    select gen_random_uuid(), c.organization_id,
           'cccccccc-5555-4000-8000-000000000001',
           'cccccccc-5555-4000-8000-000000000002',
           'Lead pessoal', c.id
      from public.contacts c
     where c.organization_id = '${GOV_ORG}' and c.is_personal = true;
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
    values (gen_random_uuid(), '${GOV_ORG}',
            'cccccccc-5555-4000-8000-000000000001',
            'cccccccc-5555-4000-8000-000000000002',
            'Lead sem contato', null);

    -- Uma chamada por contato pessoal + uma chamada sem contato.
    insert into public.voice_calls
      (id, organization_id, channel_session_id, contact_id, wacalls_call_id, direction, peer_phone, status)
    select gen_random_uuid(), c.organization_id, '${GOV_SESSION}', c.id,
           'wacall-pessoal-' || c.id::text, 'inbound', '5511999990000', 'ended'
      from public.contacts c
     where c.organization_id = '${GOV_ORG}' and c.is_personal = true;
    insert into public.voice_calls
      (id, organization_id, channel_session_id, contact_id, wacalls_call_id, direction, peer_phone, status)
    values (gen_random_uuid(), '${GOV_ORG}', '${GOV_SESSION}', null,
            'wacall-sem-contato-1', 'inbound', '5511999990001', 'ended');
  `);
});

describe("campo calculado contato_pessoal (#6473)", () => {
  it("existe nas três tabelas e o dono só para conversations", () => {
    expect(sql(`select to_regprocedure('public.contato_pessoal(public.conversations)') is not null;`)).toBe("t");
    expect(sql(`select to_regprocedure('public.contato_pessoal(public.crm_leads)') is not null;`)).toBe("t");
    expect(sql(`select to_regprocedure('public.contato_pessoal(public.voice_calls)') is not null;`)).toBe("t");
    expect(sql(`select to_regprocedure('public.contato_dono_pessoal(public.conversations)') is not null;`)).toBe("t");
  });

  it("tem mais de 500 pessoais e dois donos com 1000 cada", () => {
    expect(sql(`select count(*) from public.contacts where organization_id='${GOV_ORG}' and is_personal=true;`)).toBe(String(TOTAL_PESSOAIS));
    expect(sql(`select count(*) from public.contacts where organization_id='${GOV_ORG}' and is_personal=true and personal_owner_user_id='${GOV_AGENT_A}';`)).toBe(String(POR_DONO));
    expect(sql(`select count(*) from public.contacts where organization_id='${GOV_ORG}' and is_personal=true and personal_owner_user_id='${GOV_AGENT_B}';`)).toBe(String(POR_DONO));
  });

  it("predicado de trabalho nas conversations: nenhum pessoal vaza, sem-contato fica", () => {
    const vazando = sql(`
      select count(*) from public.conversations c
       where c.organization_id='${GOV_ORG}' and public.contato_pessoal(c) = true;
    `);
    expect(vazando).toBe(String(TOTAL_PESSOAIS)); // todas as pessoais são marcadas

    const visiveis = sql(`
      select count(*) from public.conversations c
       where c.organization_id='${GOV_ORG}' and public.contato_pessoal(c) = false;
    `);
    // 3 conversas do seedGov, todas com contatos não-pessoais (contact_id NOT NULL).
    expect(visiveis).toBe("3");
  });

  it("aba Pessoal: cada dono vê só os seus; sem dono não casa com ninguém", () => {
    const deA = sql(`
      select count(*) from public.conversations c
       where c.organization_id='${GOV_ORG}' and public.contato_pessoal(c)=true
         and public.contato_dono_pessoal(c)='${GOV_AGENT_A}';
    `);
    const deB = sql(`
      select count(*) from public.conversations c
       where c.organization_id='${GOV_ORG}' and public.contato_pessoal(c)=true
         and public.contato_dono_pessoal(c)='${GOV_AGENT_B}';
    `);
    expect(deA).toBe(String(POR_DONO));
    expect(deB).toBe(String(POR_DONO));

    const orfaosComDonoNulo = sql(`
      select count(*) from public.conversations c
       where c.organization_id='${GOV_ORG}' and public.contato_pessoal(c)=true
         and public.contato_dono_pessoal(c) is null;
    `);
    expect(orfaosComDonoNulo).toBe(String(SEM_DONO));
  });

  it("o mesmo corte vale para crm_leads e voice_calls, preservando sem-contato", () => {
    const leadsPessoais = sql(`select count(*) from public.crm_leads l where l.organization_id='${GOV_ORG}' and public.contato_pessoal(l)=true;`);
    const leadsVisiveis = sql(`select count(*) from public.crm_leads l where l.organization_id='${GOV_ORG}' and public.contato_pessoal(l)=false;`);
    expect(leadsPessoais).toBe(String(TOTAL_PESSOAIS));
    expect(leadsVisiveis).toBe("2"); // GOV_LEAD do seed (sem contact) + lead sem contato

    const callsPessoais = sql(`select count(*) from public.voice_calls v where v.organization_id='${GOV_ORG}' and public.contato_pessoal(v)=true;`);
    const callsVisiveis = sql(`select count(*) from public.voice_calls v where v.organization_id='${GOV_ORG}' and public.contato_pessoal(v)=false;`);
    expect(callsPessoais).toBe(String(TOTAL_PESSOAIS));
    expect(callsVisiveis).toBe("1"); // chamada sem contato
  });

  it("EXECUTE concedido a authenticated/service_role e revogado de anon", () => {
    expect(sql(`select has_function_privilege('authenticated', 'public.contato_pessoal(public.conversations)', 'EXECUTE');`)).toBe("t");
    expect(sql(`select has_function_privilege('service_role', 'public.contato_pessoal(public.conversations)', 'EXECUTE');`)).toBe("t");
    expect(sql(`select has_function_privilege('anon', 'public.contato_pessoal(public.conversations)', 'EXECUTE');`)).toBe("f");
    expect(sql(`select has_function_privilege('anon', 'public.contato_dono_pessoal(public.conversations)', 'EXECUTE');`)).toBe("f");
    expect(sql(`select has_function_privilege('anon', 'public.contato_pessoal(public.crm_leads)', 'EXECUTE');`)).toBe("f");
    expect(sql(`select has_function_privilege('anon', 'public.contato_pessoal(public.voice_calls)', 'EXECUTE');`)).toBe("f");
  });

  // O `pgComoSupabase` é o adaptador que roda o código de rotas contra o Postgres
  // real. Coluna calculada não existe como coluna física: sem emular `f(linha)`,
  // o `.eq("contato_pessoal", ...)` vira `column ... does not exist` e o teste
  // de rota passa a medir erro. Este caso trava a emulação nas três tabelas, com
  // os dois lados do predicado (pessoal e não-pessoal/sem-contato) e o dono.
  it("o adaptador pgComoSupabase emula as colunas calculadas f(linha)", async () => {
    const port = Number(process.env.TEST_DB_PORT ?? 54329);
    const pool = new pg.Pool({
      connectionString: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`,
      max: 2,
    });
    const db = pgComoSupabase(pool);
    try {
      const casos = [
        { tabela: "conversations", pessoais: TOTAL_PESSOAIS, visiveis: 3 },
        { tabela: "crm_leads", pessoais: TOTAL_PESSOAIS, visiveis: 2 },
        { tabela: "voice_calls", pessoais: TOTAL_PESSOAIS, visiveis: 1 },
      ] as const;

      for (const c of casos) {
        const pessoais = await db
          .from(c.tabela)
          .select("id", { count: "exact", head: true })
          .eq("organization_id", GOV_ORG)
          .eq("contato_pessoal", true);
        expect(pessoais.error, `${c.tabela}: .eq(contato_pessoal,true) não deve falhar`).toBeNull();
        expect(pessoais.count, `${c.tabela}: pessoais`).toBe(c.pessoais);

        const visiveis = await db
          .from(c.tabela)
          .select("id", { count: "exact", head: true })
          .eq("organization_id", GOV_ORG)
          .eq("contato_pessoal", false);
        expect(visiveis.error, `${c.tabela}: .eq(contato_pessoal,false) não deve falhar`).toBeNull();
        expect(visiveis.count, `${c.tabela}: visíveis (false)`).toBe(c.visiveis);
      }

      const doA = await db
        .from("conversations")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", GOV_ORG)
        .eq("contato_pessoal", true)
        .eq("contato_dono_pessoal", GOV_AGENT_A);
      expect(doA.error, "contato_dono_pessoal não deve falhar").toBeNull();
      expect(doA.count, "pessoais do dono A via adaptador").toBe(POR_DONO);
    } finally {
      await pool.end();
    }
  });
});

/**
 * Quem pergunta é da organização da linha (regra da 0149 para definer que
 * recebe a organização pela linha). As quatro funções são `security definer`
 * e recebem a LINHA inteira: a resposta verdadeira vai a membro ATIVO da
 * organização dela (e a service_role / conexão direta, como nos casos acima),
 * e só para uma linha que EXISTE na tabela com o mesmo id, organização e
 * contato. Fora disso a resposta é CONSTANTE — `true` e `null` —, seja o
 * contato pessoal ou não.
 *
 * As linhas "reais" abaixo são cópias literais de linhas do banco, como o
 * PostgREST as passa ao campo calculado; as "fabricadas" são montadas à mão,
 * como quem chama pelo /rpc poderia montar.
 *
 * SABOTAGEM: tirar a conferência de quem pergunta faz o caso "de outra
 * organização" (e o do vínculo revogado) devolver `false` para o contato comum
 * e o uuid do dono para o pessoal; voltar a checagem de papel para lista negra
 * (`not in ('authenticated','anon')`) faz o papel inesperado receber a
 * verdade; tirar a conferência de existência da linha faz a linha fabricada
 * responder.
 */
describe("o campo calculado só responde a quem é da organização da linha", () => {
  const ORG_FORA = "cccccccc-0000-4000-8000-0000000000f1";
  const USUARIO_FORA = "cccccccc-1111-4000-8000-0000000000f1";
  const USUARIO_REVOGADO = "cccccccc-1111-4000-8000-0000000000f2";
  const PAPEL_INESPERADO = "papel_inesperado_pessoal";
  const ID_INEXISTENTE = "cccccccc-9999-4000-8000-0000000000f1";
  let pessoalDeA = "";
  let pessoalDeB = "";

  beforeAll(() => {
    sql(`
      insert into auth.users (id, email) values ('${USUARIO_FORA}', 'pessoal-fora@invariant.test')
        on conflict do nothing;
      insert into auth.users (id, email) values ('${USUARIO_REVOGADO}', 'pessoal-revogado@invariant.test')
        on conflict do nothing;
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${ORG_FORA}', 'pessoal-fora', 'Pessoal Fora', 'Pessoal Fora')
        on conflict do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at)
        values ('${USUARIO_FORA}', '${ORG_FORA}', 'admin', now())
        on conflict do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at, revoked_at)
        values ('${USUARIO_REVOGADO}', '${GOV_ORG}', 'admin', now(), now())
        on conflict do nothing;
      -- Um papel que não é nenhum dos que o PostgREST usa, mas herda authenticated.
      do $p$ begin
        create role ${PAPEL_INESPERADO} nologin inherit;
      exception when duplicate_object then null; end $p$;
      grant authenticated to ${PAPEL_INESPERADO};
    `);
    const pessoalDe = (dono: string) =>
      sql(`
        select id from public.contacts
         where organization_id = '${GOV_ORG}' and is_personal and personal_owner_user_id = '${dono}'
         order by id limit 1;
      `);
    pessoalDeA = pessoalDe(GOV_AGENT_A);
    pessoalDeB = pessoalDe(GOV_AGENT_B);
  });

  /** Cópia literal de uma linha que existe no banco (o que o PostgREST passa). */
  const linhaReal = (tabela: string, contato: string | null) => {
    const literal = sql(`
      select quote_literal(x::text) from public.${tabela} x
       where x.organization_id = '${GOV_ORG}'
         and x.contact_id is not distinct from ${contato === null ? "null" : `'${contato}'::uuid`}
       order by x.id limit 1;
    `);
    expect(literal, `${tabela}: linha real com contato ${contato}`).toMatch(/^'\(/);
    return `${literal}::public.${tabela}`;
  };

  /** Linha montada à mão, como quem chama pelo /rpc poderia montar. */
  const linhaFabricada = (tabela: string, id: string, contato: string) =>
    `json_populate_record(null::public.${tabela}, json_build_object('id', '${id}', 'organization_id', '${GOV_ORG}', 'contact_id', '${contato}'))`;

  const perguntaComo = (usuario: string, expressao: string, papel = "authenticated") =>
    lastLine(
      sql(`
        set role ${papel};
        select set_config('request.jwt.claims', '{"sub":"${usuario}","role":"authenticated"}', false);
        select coalesce((${expressao})::text, 'null');
      `),
    );

  /** Contato comum de cada tabela: conversa do seed; negócio/chamada sem contato. */
  const comum = (tabela: string) => (tabela === "conversations" ? GOV_CONTACT_1 : null);

  it("membro da organização recebe a verdade na linha real (controle)", () => {
    expect(pessoalDeA).toMatch(/^[0-9a-f-]{36}$/);
    for (const tabela of ["conversations", "crm_leads", "voice_calls"]) {
      expect(perguntaComo(GOV_AGENT_A, `public.contato_pessoal(${linhaReal(tabela, pessoalDeA)})`), tabela).toBe("true");
      expect(perguntaComo(GOV_AGENT_A, `public.contato_pessoal(${linhaReal(tabela, comum(tabela))})`), tabela).toBe("false");
    }
    expect(perguntaComo(GOV_AGENT_A, `public.contato_dono_pessoal(${linhaReal("conversations", pessoalDeA)})`)).toBe(GOV_AGENT_A);
  });

  it.each(["conversations", "crm_leads", "voice_calls"])(
    "de outra organização, %s responde o mesmo para contato pessoal e comum",
    (tabela) => {
      expect(perguntaComo(USUARIO_FORA, `public.contato_pessoal(${linhaReal(tabela, pessoalDeA)})`)).toBe("true");
      expect(perguntaComo(USUARIO_FORA, `public.contato_pessoal(${linhaReal(tabela, comum(tabela))})`)).toBe("true");
    },
  );

  it("de outra organização, o dono do pessoal não sai", () => {
    expect(perguntaComo(USUARIO_FORA, `public.contato_dono_pessoal(${linhaReal("conversations", pessoalDeA)})`)).toBe("null");
  });

  it.each(["conversations", "crm_leads", "voice_calls"])(
    "com o vínculo revogado, %s responde fechado",
    (tabela) => {
      expect(perguntaComo(USUARIO_REVOGADO, `public.contato_pessoal(${linhaReal(tabela, comum(tabela))})`)).toBe("true");
      if (tabela === "conversations") {
        expect(perguntaComo(USUARIO_REVOGADO, `public.contato_dono_pessoal(${linhaReal(tabela, pessoalDeA)})`)).toBe("null");
      }
    },
  );

  it.each(["conversations", "crm_leads", "voice_calls"])(
    "papel fora da lista branca, %s responde fechado",
    (tabela) => {
      expect(perguntaComo(USUARIO_FORA, `public.contato_pessoal(${linhaReal(tabela, comum(tabela))})`, PAPEL_INESPERADO)).toBe("true");
      if (tabela === "conversations") {
        expect(
          perguntaComo(USUARIO_FORA, `public.contato_dono_pessoal(${linhaReal(tabela, pessoalDeA)})`, PAPEL_INESPERADO),
        ).toBe("null");
      }
    },
  );

  it.each(["conversations", "crm_leads", "voice_calls"])(
    "linha fabricada em %s (id inexistente) responde fechado, mesmo a membro",
    (tabela) => {
      expect(perguntaComo(GOV_AGENT_A, `public.contato_pessoal(${linhaFabricada(tabela, ID_INEXISTENTE, GOV_CONTACT_1)})`)).toBe("true");
      if (tabela === "conversations") {
        expect(
          perguntaComo(GOV_AGENT_A, `public.contato_dono_pessoal(${linhaFabricada(tabela, ID_INEXISTENTE, pessoalDeB)})`),
        ).toBe("null");
      }
    },
  );

  it("linha com id real e contato trocado responde fechado, mesmo a membro", () => {
    expect(pessoalDeB).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      perguntaComo(GOV_AGENT_A, `public.contato_dono_pessoal(${linhaFabricada("conversations", GOV_CONV_UNASSIGNED, pessoalDeB)})`),
    ).toBe("null");
  });
});
