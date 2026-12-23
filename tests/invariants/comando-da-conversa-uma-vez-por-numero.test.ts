/**
 * MIGRATION 9797 — O COMANDO PERGUNTA PELO NÚMERO UMA VEZ POR CONSULTA.
 *
 * `comando_da_conversa` é campo calculado: a PostgREST o avalia por conversa, e
 * cada conversa que sairia `automatico` perguntava de novo se a organização tem
 * agente no ar e se o número tem quem atenda. Numa instalação com 1.252
 * conversas, a contagem da Fila custava 546 ms com a função e 29 ms sem ela.
 *
 * A regra não muda (os espelhos TS×SQL e os casos por número continuam nos seus
 * arquivos). Este arquivo prova o que é novo:
 *
 *   A. numa consulta com muitas conversas, a resposta do número é CALCULADA uma
 *      vez por número — e cada número recebe a SUA resposta;
 *   B. a consulta seguinte, na mesma transação, pergunta de novo: pausar o agente
 *      e consultar logo depois muda o comando;
 *   C. no pré-go-live com lista, o CONTATO continua decidindo, conversa a conversa.
 *
 * Organização própria (namespace `97890000-`).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const P = "97890000";
const ORG = `${P}-0000-4000-8000-000000000001`;
const AGENTE = `${P}-aaaa-4000-8000-000000000001`;
const AGENTE_DE_OUTRO_NUMERO = `${P}-aaaa-4000-8000-000000000002`;
const AGENTE_PRE = `${P}-aaaa-4000-8000-000000000003`;
const VERSAO = `${P}-bbbb-4000-8000-000000000001`;
const VERSAO_DE_OUTRO_NUMERO = `${P}-bbbb-4000-8000-000000000002`;
const VERSAO_PRE = `${P}-bbbb-4000-8000-000000000003`;

const SESSAO_COM_AGENTE = `${P}-2222-4000-8000-000000000001`;
const SESSAO_SEM_AGENTE = `${P}-2222-4000-8000-000000000002`;
const SESSAO_OUTRA = `${P}-2222-4000-8000-000000000003`;
const SESSAO_PRE = `${P}-2222-4000-8000-000000000004`;

const CONTATO_NA_LISTA = `${P}-3333-4000-8000-000000000001`;
const CONTATO_FORA_DA_LISTA = `${P}-3333-4000-8000-000000000002`;
const CONVERSA_NA_LISTA = `${P}-4444-4000-8000-000000000001`;
const CONVERSA_FORA_DA_LISTA = `${P}-4444-4000-8000-000000000002`;

const COM_AGENTE = 25;
const SEM_AGENTE = 15;
const TELEFONE_NA_LISTA = "+5511987650001";

const GATE_ABERTO = '{"ai_gate":"open"}';
const PRE_GO_LIVE = `{"ai_gate":"allowlist","ai_gate_mode":"pre_go_live","ai_test_phone_numbers":["${TELEFONE_NA_LISTA}"]}`;

describe("comando_da_conversa pergunta pelo número uma vez por consulta (9797)", () => {
  beforeAll(() => {
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name) values
        ('${ORG}', 'comando-uma-vez-9797', 'Comando Uma Vez Org', 'Comando Uma Vez')
      on conflict (id) do nothing;

      insert into public.channel_sessions
        (id, organization_id, provider, waha_session_name, webhook_secret_encrypted, status, display_name, metadata)
      values
        ('${SESSAO_COM_AGENTE}', '${ORG}', 'waha', 'comando-9797-1', '\\x00'::bytea, 'WORKING', 'Com agente', '${GATE_ABERTO}'::jsonb),
        ('${SESSAO_SEM_AGENTE}', '${ORG}', 'waha', 'comando-9797-2', '\\x00'::bytea, 'WORKING', 'Sem agente', '${GATE_ABERTO}'::jsonb),
        ('${SESSAO_OUTRA}',      '${ORG}', 'waha', 'comando-9797-3', '\\x00'::bytea, 'WORKING', 'Outro numero', '${GATE_ABERTO}'::jsonb),
        ('${SESSAO_PRE}',        '${ORG}', 'waha', 'comando-9797-4', '\\x00'::bytea, 'WORKING', 'Pre go live', '${PRE_GO_LIVE}'::jsonb)
      on conflict (id) do nothing;

      -- O agente do número 3 mantém a organização com agente no ar quando o do
      -- número 1 é pausado: assim o caso B mede o NÚMERO, não a organização.
      insert into public.ai_agents (id, organization_id, name, system_prompt) values
        ('${AGENTE}', '${ORG}', 'Agente do numero 1', 'x'),
        ('${AGENTE_DE_OUTRO_NUMERO}', '${ORG}', 'Agente do numero 3', 'x'),
        ('${AGENTE_PRE}', '${ORG}', 'Agente do pre go live', 'x')
      on conflict (id) do nothing;
      insert into public.ai_agent_versions
        (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status)
      values
        ('${VERSAO}', '${ORG}', '${AGENTE}', 1, 'x', 'anthropic', 'm', '${SESSAO_COM_AGENTE}', 'published'),
        ('${VERSAO_DE_OUTRO_NUMERO}', '${ORG}', '${AGENTE_DE_OUTRO_NUMERO}', 1, 'x', 'anthropic', 'm', '${SESSAO_OUTRA}', 'published'),
        ('${VERSAO_PRE}', '${ORG}', '${AGENTE_PRE}', 1, 'x', 'anthropic', 'm', '${SESSAO_PRE}', 'published')
      on conflict (id) do nothing;
      update public.ai_agents set published_version_id = '${VERSAO}', paused_at = null where id = '${AGENTE}';
      update public.ai_agents set published_version_id = '${VERSAO_DE_OUTRO_NUMERO}' where id = '${AGENTE_DE_OUTRO_NUMERO}';
      update public.ai_agents set published_version_id = '${VERSAO_PRE}' where id = '${AGENTE_PRE}';

      delete from public.conversations where organization_id = '${ORG}';
      delete from public.contacts where organization_id = '${ORG}';

      -- Um contato por conversa: a 0027 permite UMA conversa por (contato, número).
      insert into public.contacts (id, organization_id, display_name, phone_number)
      select ('${P}-5555-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '${ORG}',
             'Contato ' || n, '+55119800' || lpad(n::text, 5, '0')
        from generate_series(1, ${COM_AGENTE + SEM_AGENTE}) as n;
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
      select ('${P}-6666-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '${ORG}',
             ('${P}-5555-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
             case when n <= ${COM_AGENTE} then '${SESSAO_COM_AGENTE}'::uuid else '${SESSAO_SEM_AGENTE}'::uuid end,
             'open'
        from generate_series(1, ${COM_AGENTE + SEM_AGENTE}) as n;

      insert into public.contacts (id, organization_id, display_name, phone_number) values
        ('${CONTATO_NA_LISTA}', '${ORG}', 'Testador', '${TELEFONE_NA_LISTA}'),
        ('${CONTATO_FORA_DA_LISTA}', '${ORG}', 'Cliente', '+5511987650002');
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status) values
        ('${CONVERSA_NA_LISTA}', '${ORG}', '${CONTATO_NA_LISTA}', '${SESSAO_PRE}', 'open'),
        ('${CONVERSA_FORA_DA_LISTA}', '${ORG}', '${CONTATO_FORA_DA_LISTA}', '${SESSAO_PRE}', 'open');
    `);
  });

  afterAll(() => {
    sql(`
      delete from public.conversations where organization_id = '${ORG}';
      update public.ai_agents set published_version_id = null where organization_id = '${ORG}';
      delete from public.ai_agent_versions where organization_id = '${ORG}';
      delete from public.ai_agents where organization_id = '${ORG}';
      delete from public.contacts where organization_id = '${ORG}';
      delete from public.channel_sessions where organization_id = '${ORG}';
      delete from public.organizations where id = '${ORG}';
    `);
  });

  it("A. muitas conversas, uma resposta calculada por número — e cada número com a sua", () => {
    const linha = lastLine(
      sql(`
        set track_functions = 'all';
        begin;
        select string_agg(comando || '=' || n, ',' order by comando) as resultado
          from (
            select public.comando_da_conversa(c) as comando, count(*) as n
              from public.conversations c
             where c.organization_id = '${ORG}'
               and c.channel_session_id in ('${SESSAO_COM_AGENTE}', '${SESSAO_SEM_AGENTE}')
             group by 1
          ) as t \\gset
        select :'resultado' || '|' || coalesce((
          select calls from pg_stat_xact_user_functions
           where schemaname = 'public' and funcname = 'fn_automatico_do_numero_calcular'
        ), 0);
        rollback;
      `).replace(/\nROLLBACK$/, ""),
    );
    const [resultado, calculos] = linha.split("|");
    expect(resultado).toBe(`aguardando=${SEM_AGENTE},automatico=${COM_AGENTE}`);
    // Dois números na consulta, duas respostas calculadas — não 40.
    expect(Number(calculos)).toBe(2);
  });

  it("B. a consulta seguinte pergunta de novo: o agente pausado na mesma transação muda o comando", () => {
    const conversa = `${P}-6666-4000-8000-000000000001`;
    const linha = lastLine(
      sql(`
        begin;
        select public.comando_da_conversa(c) as antes from public.conversations c where c.id = '${conversa}' \\gset
        update public.ai_agents set paused_at = now() where id = '${AGENTE}';
        select :'antes' || '|' || public.comando_da_conversa(c) from public.conversations c where c.id = '${conversa}';
        rollback;
      `).replace(/\nROLLBACK$/, ""),
    );
    expect(linha).toBe("automatico|aguardando");
  });

  it("C. no pré-go-live com lista, o contato decide conversa a conversa na mesma consulta", () => {
    const linha = lastLine(
      sql(`
        select string_agg(public.comando_da_conversa(c), ',' order by c.id)
          from public.conversations c
         where c.id in ('${CONVERSA_NA_LISTA}', '${CONVERSA_FORA_DA_LISTA}');
      `),
    );
    expect(linha).toBe("automatico,aguardando");
  });
});
