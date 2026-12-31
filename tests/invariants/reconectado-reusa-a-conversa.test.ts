import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { escolherAgenteDoNumero } from "@/lib/agent-engine/agent/agent-config";
import { haQuemAtendaASessao } from "@/lib/ai/agents/quem-atende-a-sessao";
import { lastLine, sql } from "./gov-helpers";

/**
 * O NÚMERO QUE VOLTA POR OUTRA CONEXÃO REUSA A CONVERSA QUE JÁ EXISTE (#4013).
 *
 * `conversations` é única por (organization_id, contact_id, channel_session_id).
 * Quando o MESMO telefone volta a falar por OUTRA conexão — a empresa trocou a
 * API oficial pelo QR, ou abriu uma conexão nova para o mesmo aparelho — o
 * cliente ganhava uma conversa NOVA: um cliente com três conversas com o mesmo
 * vendedor, e a IA se comportando de três formas conforme a conexão por onde
 * ele escrevia (medido numa instalação real, 02/11/2026: 25 + 7 + 1 conversas,
 * o mesmo telefone em três conexões).
 *
 * A conversa É o thread com aquele contato NAQUELE número (a doutrina da
 * #3483). Conexão nova do MESMO número não é outro número: é o mesmo telefone
 * por outra porta. Então a mensagem que chega pela conexão nova passa a REUSAR
 * a conversa que já existe na conexão antiga — a linha muda de conexão (um
 * campo), o histórico fica onde está (as mensagens guardam a conexão por onde
 * passaram, de propósito), o dono e o status continuam os mesmos, e a
 * configuração da sessão (agente, distribuição, pré-go-live) acompanha.
 *
 * `provider_conversation_id` é zerado na mudança, como na #3642: é o id da
 * thread no provider ANTERIOR, e endereçá-lo pela conexão nova mandaria a
 * resposta para uma thread que ela nunca viu.
 *
 * Os lados opostos estão aqui porque a regra é estreita de propósito:
 *   a) telefone DIFERENTE (a outra conexão é outro número) → conversa nova;
 *   b) as duas conexões no ar → conversa nova (número distinto, outra linha da
 *      empresa — a #4013 é a conexão que SAIU do ar);
 *   c) o contato JÁ tem conversa na conexão nova → a existente continua sendo
 *      a dele, e a antiga não é tocada (nada de violar o índice único);
 *   d) outra ORGANIZAÇÃO, mesmo telefone → nunca é fonte;
 *   e) GRUPO não é tocado (grupo não é 1:1 e não muda de telefone);
 *   f) a origem não declara telefone → não há como provar que é o mesmo número,
 *      e a conversa nova nasce como hoje;
 *   g) contato sem conversa anterior → conversa nova, como hoje.
 */

const ORG = "e4013000-0000-4000-8000-000000000001";
const ORG_B = "e4013000-0000-4000-8000-000000000002";

/** TROCA de conexão do MESMO número: a antiga saiu do ar, a nova está no ar. */
const S1_OLD = "e4013000-0000-4000-8000-000000001001";
const S1_NEW = "e4013000-0000-4000-8000-000000001002";
/** Outro telefone: a conexão antiga desligada NÃO é antecessora desta. */
const S2_OLD = "e4013000-0000-4000-8000-000000001003";
const S2_NEW = "e4013000-0000-4000-8000-000000001004";
/** Duas conexões no ar, números diferentes: duas linhas da empresa. */
const S3_A = "e4013000-0000-4000-8000-000000001005";
const S3_B = "e4013000-0000-4000-8000-000000001006";
/** O contato já tem conversa na conexão nova: as duas coexistem. */
const S4_OLD = "e4013000-0000-4000-8000-000000001007";
const S4_NEW = "e4013000-0000-4000-8000-000000001008";
/** Mesmo telefone, organizações diferentes. */
const S5_OLD = "e4013000-0000-4000-8000-000000001009";
const S5_NEW = "e4013000-0000-4000-8000-000000001010";
/** Grupo na conexão antiga. */
const S6_OLD = "e4013000-0000-4000-8000-000000001011";
const S6_NEW = "e4013000-0000-4000-8000-000000001012";
/** Sem conversa anterior + origem sem telefone declarado. */
const S7_NEW = "e4013000-0000-4000-8000-000000001013";
const S8_OLD = "e4013000-0000-4000-8000-000000001014";
const S8_NEW = "e4013000-0000-4000-8000-000000001015";

const AG_1 = "e4013000-0000-4000-8000-000000002001";
const V_1 = "e4013000-0000-4000-8000-000000003001";
const POL_1 = "e4013000-0000-4000-8000-000000006001";

const U1 = "e4013000-0000-4000-8000-000000004001";
const C1 = "e4013000-0000-4000-8000-000000005001";
const C2 = "e4013000-0000-4000-8000-000000005002";
const C3 = "e4013000-0000-4000-8000-000000005003";
const C4 = "e4013000-0000-4000-8000-000000005004";
const C5 = "e4013000-0000-4000-8000-000000005005";
const C6 = "e4013000-0000-4000-8000-000000005006";
const C7 = "e4013000-0000-4000-8000-000000005007";
const C8 = "e4013000-0000-4000-8000-000000005008";
const C5_B = "e4013000-0000-4000-8000-000000005105";

/** A conversa que JÁ existia na conexão que saiu do ar — a que deve ser reusada. */
const CONV1 = "e4013000-0000-4000-8000-000000007001";
const CONV2 = "e4013000-0000-4000-8000-000000007002";
const CONV3 = "e4013000-0000-4000-8000-000000007003";
const CONV4_ANTIGA = "e4013000-0000-4000-8000-000000007004";
const CONV4_NOVA = "e4013000-0000-4000-8000-000000007005";
const CONV5_B = "e4013000-0000-4000-8000-000000007006";
const GRUPO6 = "e4013000-0000-4000-8000-000000007007";
const CONV8 = "e4013000-0000-4000-8000-000000007008";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 2,
});

function um(texto: string): string {
  return lastLine(sql(texto));
}

function upsert(org: string, contato: string, sessao: string): string {
  return um(`select public.fn_upsert_wa_conversation('${org}', '${contato}', '${sessao}');`);
}

const NUM = (n: number) => `+5511${String(900000000 + n)}`;

function seed(): void {
  sql(`
-- limpeza só do namespace deste invariante (o banco é recriado por arquivo)
delete from public.channel_routing_responsibles
 where organization_id in ('${ORG}', '${ORG_B}');
delete from public.channel_routing_policies
 where organization_id in ('${ORG}', '${ORG_B}');
delete from public.ai_agent_version_channels
 where organization_id in ('${ORG}', '${ORG_B}');
delete from public.messages
 where organization_id in ('${ORG}', '${ORG_B}');
delete from public.conversations
 where organization_id in ('${ORG}', '${ORG_B}');
update public.ai_agents set published_version_id = null
 where organization_id in ('${ORG}', '${ORG_B}');
delete from public.ai_agent_versions
 where organization_id in ('${ORG}', '${ORG_B}');
delete from public.ai_agents
 where organization_id in ('${ORG}', '${ORG_B}');
delete from public.contacts
 where organization_id in ('${ORG}', '${ORG_B}');
delete from public.channel_sessions
 where organization_id in ('${ORG}', '${ORG_B}');
delete from public.user_organizations
 where organization_id in ('${ORG}', '${ORG_B}');
delete from public.organizations where id in ('${ORG}', '${ORG_B}');

insert into auth.users (id, email) values
  ('${U1}', 'reconectado-4013@invariant.test')
on conflict (id) do nothing;

insert into public.organizations (id, slug, legal_name, display_name) values
  ('${ORG}', 'reconectado-4013', 'Reconectado 4013 LTDA', 'Reconectado 4013'),
  ('${ORG_B}', 'reconectado-4013-b', 'Reconectado 4013 B LTDA', 'Reconectado 4013 B');

insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
  ('${U1}', '${ORG}', 'agent', now());

-- A régua: quem SAIU do ar é a antecessora do número que voltou; quem está no ar
-- é dono da própria configuração.
--
-- As conexões ANTIGAS de mesmo número entram já ARQUIVADAS: é o único estado em
-- que o MESMO telefone convive com a conexão nova em duas linhas de
-- channel_sessions (o índice 0107 é parcial — só vale entre as NÃO arquivadas).
-- Sem o arquivamento, o número nem poderia ser gravado na conexão nova.
insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status, phone_number, metadata, archived_at) values
  ('${S1_OLD}', '${ORG}', 'r4013-s1old', '\\x00', 'STOPPED', '${NUM(1)}', '{"ai_gate":"open","ai_gate_mode":"open"}', now() - interval '1 day'),
  ('${S4_OLD}', '${ORG}', 'r4013-s4old', '\\x00', 'STOPPED', '${NUM(6)}', '{"ai_gate":"open","ai_gate_mode":"open"}', now() - interval '1 day'),
  ('${S6_OLD}', '${ORG}', 'r4013-s6old', '\\x00', 'STOPPED', '${NUM(8)}', '{"ai_gate":"open","ai_gate_mode":"open"}', now() - interval '1 day');

insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status, phone_number, metadata) values
  ('${S1_NEW}', '${ORG}', 'r4013-s1new', '\\x00', 'WORKING', '${NUM(1)}', '{"ai_gate":"allowlist","ai_gate_mode":"pre_go_live","ai_test_phone_numbers":[]}'),
  ('${S2_OLD}', '${ORG}', 'r4013-s2old', '\\x00', 'STOPPED', '${NUM(2)}', '{"ai_gate":"open","ai_gate_mode":"open"}'),
  ('${S2_NEW}', '${ORG}', 'r4013-s2new', '\\x00', 'WORKING', '${NUM(3)}', '{"ai_gate":"allowlist","ai_gate_mode":"pre_go_live","ai_test_phone_numbers":[]}'),
  ('${S3_A}', '${ORG}', 'r4013-s3a', '\\x00', 'WORKING', '${NUM(4)}', '{"ai_gate":"open","ai_gate_mode":"open"}'),
  ('${S3_B}', '${ORG}', 'r4013-s3b', '\\x00', 'WORKING', '${NUM(5)}', '{"ai_gate":"open","ai_gate_mode":"open"}'),
  ('${S4_NEW}', '${ORG}', 'r4013-s4new', '\\x00', 'WORKING', '${NUM(6)}', '{"ai_gate":"open","ai_gate_mode":"open"}'),
  ('${S5_OLD}', '${ORG_B}', 'r4013-s5old', '\\x00', 'STOPPED', '${NUM(7)}', '{"ai_gate":"open","ai_gate_mode":"open"}'),
  ('${S5_NEW}', '${ORG}', 'r4013-s5new', '\\x00', 'WORKING', '${NUM(7)}', '{"ai_gate":"open","ai_gate_mode":"open"}'),
  ('${S6_NEW}', '${ORG}', 'r4013-s6new', '\\x00', 'WORKING', '${NUM(8)}', '{"ai_gate":"open","ai_gate_mode":"open"}'),
  ('${S7_NEW}', '${ORG}', 'r4013-s7new', '\\x00', 'WORKING', '${NUM(9)}', '{"ai_gate":"open","ai_gate_mode":"open"}'),
  ('${S8_OLD}', '${ORG}', 'r4013-s8old', '\\x00', 'STOPPED', null, '{"ai_gate":"open","ai_gate_mode":"open"}'),
  ('${S8_NEW}', '${ORG}', 'r4013-s8new', '\\x00', 'WORKING', '${NUM(10)}', '{"ai_gate":"allowlist","ai_gate_mode":"pre_go_live","ai_test_phone_numbers":[]}');

insert into public.contacts (id, organization_id, phone_number, display_name) values
  ('${C1}', '${ORG}', '${NUM(101)}', 'C1'),
  ('${C2}', '${ORG}', '${NUM(102)}', 'C2'),
  ('${C3}', '${ORG}', '${NUM(103)}', 'C3'),
  ('${C4}', '${ORG}', '${NUM(104)}', 'C4'),
  ('${C5}', '${ORG}', '${NUM(105)}', 'C5'),
  ('${C6}', '${ORG}', '${NUM(106)}', 'C6'),
  ('${C7}', '${ORG}', '${NUM(107)}', 'C7'),
  ('${C8}', '${ORG}', '${NUM(108)}', 'C8'),
  ('${C5_B}', '${ORG_B}', '${NUM(105)}', 'C5 da outra empresa');

insert into public.ai_agents (id, organization_id, name, system_prompt) values
  ('${AG_1}', '${ORG}', 'Agente do numero que voltou', 'x');

insert into public.ai_agent_versions
  (id, organization_id, agent_id, version_number, system_prompt, provider, model, status, channel_session_id) values
  ('${V_1}', '${ORG}', '${AG_1}', 1, 'x', 'anthropic', 'claude-sonnet-4-6', 'published', '${S1_OLD}');

update public.ai_agents set published_version_id = '${V_1}' where id = '${AG_1}';

insert into public.channel_routing_policies
  (id, organization_id, channel_session_id, distribution_mode, default_assignee_user_id) values
  ('${POL_1}', '${ORG}', '${S1_OLD}', 'round_robin', '${U1}');

insert into public.channel_routing_responsibles (organization_id, policy_id, user_id) values
  ('${ORG}', '${POL_1}', '${U1}');

-- As conversas que já existiam, cada uma na conexão ANTIGA.
-- CONV1 leva dono e thread do provider: os dois têm de sobreviver à troca de conexão.
insert into public.conversations
  (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id,
   assigned_to_user_name, provider_conversation_id, updated_at) values
  ('${CONV1}', '${ORG}', '${C1}', '${S1_OLD}', 'open', '${U1}', 'Atendente', 'thread-na-api-oficial', now() - interval '2 hours'),
  ('${CONV2}', '${ORG}', '${C2}', '${S2_OLD}', 'open', null, null, null, now() - interval '2 hours'),
  ('${CONV3}', '${ORG}', '${C3}', '${S3_A}', 'open', null, null, null, now() - interval '2 hours'),
  ('${CONV4_ANTIGA}', '${ORG}', '${C4}', '${S4_OLD}', 'open', null, null, null, now() - interval '2 hours'),
  ('${CONV4_NOVA}', '${ORG}', '${C4}', '${S4_NEW}', 'open', null, null, null, now() - interval '1 hour'),
  ('${CONV5_B}', '${ORG_B}', '${C5_B}', '${S5_OLD}', 'open', null, null, null, now() - interval '2 hours'),
  ('${GRUPO6}', '${ORG}', '${C6}', '${S6_OLD}', 'open', null, null, null, now() - interval '2 hours'),
  ('${CONV8}', '${ORG}', '${C8}', '${S8_OLD}', 'open', null, null, null, now() - interval '2 hours');

update public.conversations set is_group = true where id = '${GRUPO6}';

-- Histórico que NÃO pode sumir na troca: as mensagens guardam a conexão por
-- onde passaram (de propósito) e são lidas por conversation_id.
insert into public.messages
  (id, organization_id, conversation_id, contact_id, channel_session_id, direction, type, body, sent_at, external_id) values
  ('e4013000-0000-4000-8000-000000008001', '${ORG}', '${CONV1}', '${C1}', '${S1_OLD}', 'inbound', 'text', 'oi, tudo bem?', now() - interval '3 hours', 'r4013-m1'),
  ('e4013000-0000-4000-8000-000000008002', '${ORG}', '${CONV1}', '${C1}', '${S1_OLD}', 'outbound', 'text', 'tudo! em que posso ajudar?', now() - interval '2 hours', 'r4013-m2');
`);
}

/** Medido ANTES de qualquer upsert na conexão nova. */
let antes: { conversas: number; portao: boolean | null } = { conversas: -1, portao: null };
let novo1 = "";
let novo2 = "";
let novo3 = "";
let novo4 = "";
let novo5 = "";
let novo6 = "";
let novo7 = "";
let novo8 = "";

beforeAll(async () => {
  seed();
  antes = {
    conversas: Number(um(`select count(*) from public.conversations where channel_session_id = '${S1_NEW}';`)),
    portao: await haQuemAtendaASessao(pool, ORG, S1_NEW),
  };

  novo1 = upsert(ORG, C1, S1_NEW);
  novo2 = upsert(ORG, C2, S2_NEW);
  novo3 = upsert(ORG, C3, S3_B);
  novo4 = upsert(ORG, C4, S4_NEW);
  novo5 = upsert(ORG, C5, S5_NEW);
  novo6 = upsert(ORG, C6, S6_NEW);
  novo7 = upsert(ORG, C7, S7_NEW);
  novo8 = upsert(ORG, C8, S8_NEW);
});

afterAll(async () => {
  await pool.end();
});

describe("o número reconectado reusa a conversa do mesmo cliente (#4013)", () => {
  it("RED: antes da entrada a conexão nova está vazia e ninguém atende por ela", () => {
    expect(antes.conversas).toBe(0);
    expect(antes.portao).toBe(false);
  });

  it("GREEN: o cliente NÃO ganha conversa nova — a mesma linha muda de conexão", () => {
    // o mesmo id da conversa que já existia: nada fundido, nada copiado
    expect(novo1).toBe(CONV1);
    expect(um(`select count(*) from public.conversations where organization_id = '${ORG}' and contact_id = '${C1}';`)).toBe("1");
    expect(um(`select channel_session_id from public.conversations where id = '${CONV1}';`)).toBe(S1_NEW);
  });

  it("a conversa reusada mantém dono, status e histórico, e solta a thread do provider antigo", () => {
    expect(
      um(`select coalesce(assigned_to_user_id::text,'-') || '|' || coalesce(assigned_to_user_name,'-') || '|' || status from public.conversations where id = '${CONV1}';`),
    ).toBe(`${U1}|Atendente|open`);
    // a thread do provider ANTERIOR não viaja: a conexão nova nunca a viu (#3642)
    expect(um(`select coalesce(provider_conversation_id, 'nula') from public.conversations where id = '${CONV1}';`)).toBe("nula");
    // o histórico continua na conversa e continua carimbado com a conexão por onde passou
    expect(um(`select count(*) from public.messages where conversation_id = '${CONV1}';`)).toBe("2");
    expect(
      um(`select string_agg(distinct channel_session_id::text, ',') from public.messages where conversation_id = '${CONV1}';`),
    ).toBe(S1_OLD);
  });

  it("a configuração da conexão antiga acompanha o número: distribuição, pré-go-live e agente", async () => {
    expect(um(`select distribution_mode from public.channel_routing_policies where channel_session_id = '${S1_NEW}';`)).toBe("round_robin");
    expect(
      um(`select count(*) from public.channel_routing_responsibles r join public.channel_routing_policies p on p.id = r.policy_id where p.channel_session_id = '${S1_NEW}';`),
    ).toBe("1");
    expect(um(`select metadata ->> 'ai_gate_mode' from public.channel_sessions where id = '${S1_NEW}';`)).toBe("open");
    expect(await haQuemAtendaASessao(pool, ORG, S1_NEW)).toBe(true);
    expect((await escolherAgenteDoNumero(pool, ORG, S1_NEW, C1)).config?.agentId).toBe(AG_1);
  });

  it("a conexão antiga não perde nada: ela fica sem a conversa, com a configuração dela", () => {
    expect(um(`select count(*) from public.conversations where channel_session_id = '${S1_OLD}';`)).toBe("0");
    expect(um(`select id from public.channel_routing_policies where channel_session_id = '${S1_OLD}';`)).toBe(POL_1);
    expect(um(`select count(*) from public.ai_agent_versions where channel_session_id = '${S1_OLD}' and status = 'published';`)).toBe("1");
  });

  it("é idempotente: mensagem seguinte na mesma conexão devolve a MESMA conversa", () => {
    expect(upsert(ORG, C1, S1_NEW)).toBe(CONV1);
    expect(um(`select count(*) from public.conversations where organization_id = '${ORG}' and contact_id = '${C1}';`)).toBe("1");
    expect(um(`select channel_session_id from public.conversations where id = '${CONV1}';`)).toBe(S1_NEW);
  });

  it("lado oposto (a): conexão antiga de OUTRO telefone não é antecessora — conversa nova", () => {
    expect(novo2).not.toBe(CONV2);
    expect(um(`select count(*) from public.conversations where organization_id = '${ORG}' and contact_id = '${C2}';`)).toBe("2");
    expect(um(`select channel_session_id from public.conversations where id = '${CONV2}';`)).toBe(S2_OLD);
  });

  it("lado oposto (b): as duas conexões NO AR continuam independentes — conversa nova", () => {
    expect(novo3).not.toBe(CONV3);
    expect(um(`select channel_session_id from public.conversations where id = '${CONV3}';`)).toBe(S3_A);
    expect(um(`select count(*) from public.conversations where organization_id = '${ORG}' and contact_id = '${C3}';`)).toBe("2");
  });

  it("lado oposto (c): conversa que JÁ existe na conexão nova é a que continua — a antiga não é tocada", () => {
    expect(novo4).toBe(CONV4_NOVA);
    expect(um(`select channel_session_id from public.conversations where id = '${CONV4_ANTIGA}';`)).toBe(S4_OLD);
    expect(um(`select count(*) from public.conversations where organization_id = '${ORG}' and contact_id = '${C4}';`)).toBe("2");
  });

  it("lado oposto (d): conversa de outra ORGANIZAÇÃO nunca é fonte", () => {
    expect(novo5).not.toBe(CONV5_B);
    expect(um(`select channel_session_id from public.conversations where id = '${CONV5_B}';`)).toBe(S5_OLD);
    expect(um(`select count(*) from public.conversations where organization_id = '${ORG}' and contact_id = '${C5}';`)).toBe("1");
  });

  it("lado oposto (e): grupo não muda de conexão nem serve de fonte", () => {
    expect(novo6).not.toBe(GRUPO6);
    expect(um(`select channel_session_id || '|' || is_group::text from public.conversations where id = '${GRUPO6}';`)).toBe(`${S6_OLD}|true`);
    expect(um(`select is_group::text from public.conversations where id = '${novo6}';`)).toBe("false");
  });

  it("lado oposto (f): contato sem conversa anterior continua como hoje", () => {
    expect(um(`select count(*) from public.conversations where organization_id = '${ORG}' and contact_id = '${C7}';`)).toBe("1");
    expect(um(`select channel_session_id from public.conversations where id = '${novo7}';`)).toBe(S7_NEW);
  });

  it("lado oposto (g): origem sem telefone declarado não prova o mesmo número — conversa nova", () => {
    expect(novo8).not.toBe(CONV8);
    expect(um(`select channel_session_id from public.conversations where id = '${CONV8}';`)).toBe(S8_OLD);
    expect(um(`select count(*) from public.conversations where organization_id = '${ORG}' and contact_id = '${C8}';`)).toBe("2");
  });
});
