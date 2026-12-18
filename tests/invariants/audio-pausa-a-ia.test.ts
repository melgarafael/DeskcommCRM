import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import { temAudioSemResposta } from "@/lib/agent-engine/agent/pausa-por-audio";
import { CHAVE_DA_RETOMADA_DA_IA, marcaDeRetomada } from "@/lib/routing/retomada-da-ia";

/**
 * #6498 — ÁUDIO PAUSA A IA: os cortes de `temAudioSemResposta`, em Postgres real.
 *
 * A opção do agente passa a conversa para a equipe SEM avisar o cliente quando há
 * "áudio ainda sem resposta". A regra inteira é a consulta, e o teste unitário
 * que veio com ela dubla `db.query` — passaria igual com `select 1`. Aqui cada
 * corte é medido contra o schema que o self-hoster aplica:
 *
 *  1. saída NÃO falhada depois do áudio ⇒ não pausa (saída `failed` não conta);
 *  2. passagem depois do áudio ⇒ o mesmo áudio não pausa de novo;
 *  3. DEVOLUÇÃO ao automático depois do áudio ⇒ não pausa de novo. É o caso que a
 *     hora da passagem sozinha não cobre: o cliente manda um segundo áudio com a
 *     conversa já com a equipe (mais novo que a passagem), a equipe resolve por
 *     fora e devolve sem responder pelo CRM. Sem este corte, a próxima mensagem
 *     dele seria passada de novo, calada, por causa de um áudio que a equipe já viu.
 *
 * E registra o que o produto faz com áudio antigo sem resposta: não há corte por
 * tempo, então ele ainda pausa quando o cliente volta a escrever.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});

const ORG = "a6498000-0000-4000-8000-000000000001";
const CONTACT = "a6498000-0000-4000-8000-000000000002";
const SESSION = "a6498000-0000-4000-8000-000000000003";
const CONV = "a6498000-0000-4000-8000-000000000004";
/** Segunda conversa da MESMA organização (outro contato: é uma conversa por contato e número). */
const CONV_VIZINHA = "a6498000-0000-4000-8000-000000000005";
const CONTACT_VIZINHO = "a6498000-0000-4000-8000-000000000006";
const ORG_B = "b6498000-0000-4000-8000-000000000001";
const CONTACT_B = "b6498000-0000-4000-8000-000000000002";
const SESSION_B = "b6498000-0000-4000-8000-000000000003";
const CONV_B = "b6498000-0000-4000-8000-000000000004";

const haMinutos = (m: number): Date => new Date(Date.now() - m * 60_000);

interface Onde {
  org: string;
  conv: string;
  session: string;
  contact: string;
}
const AQUI: Onde = { org: ORG, conv: CONV, session: SESSION, contact: CONTACT };

async function mensagem(
  em: Date,
  m: { type: "audio" | "text"; direction: "inbound" | "outbound"; status?: string },
  onde: Onde = AQUI,
): Promise<void> {
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)`,
    [
      crypto.randomUUID(),
      onde.org,
      onde.conv,
      onde.session,
      onde.contact,
      m.type,
      m.direction,
      m.status ?? (m.direction === "inbound" ? "delivered" : "sent"),
      m.type === "audio" ? null : "texto",
      m.direction === "inbound" ? "external_device" : "ai",
      em.toISOString(),
    ],
  );
}

const audio = (em: Date, onde: Onde = AQUI) => mensagem(em, { type: "audio", direction: "inbound" }, onde);

async function passagem(em: Date): Promise<void> {
  await pool.query(
    `insert into passagens_de_atendimento
       (organization_id, contact_id, conversation_id, motor, origem, motivo_codigo, body, criado_em)
     values ($1,$2,$3,'engine','runtime_nativo','verificacao_manual','briefing',$4)`,
    [ORG, CONTACT, CONV, em.toISOString()],
  );
}

/** A marca que TODA devolução ao automático grava, pela forma do próprio produtor. */
async function devolucao(em: Date): Promise<void> {
  await pool.query(
    `update conversations set metadata = coalesce(metadata, '{}'::jsonb) || $3::jsonb
      where organization_id = $1 and id = $2`,
    [ORG, CONV, JSON.stringify({ [CHAVE_DA_RETOMADA_DA_IA]: marcaDeRetomada("pessoa", em) })],
  );
}

const pendente = (conv = CONV, org = ORG) => temAudioSemResposta(pool, org, conv);

async function semente(o: Onde, slug: string): Promise<void> {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1,$2,$3,$3)`,
    [o.org, slug, `Áudio pausa ${slug}`],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,$3,'WORKING','\\x00'::bytea)`,
    [o.session, o.org, `${slug}-session`],
  );
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number) values ($1,$2,'Cliente',$3)`,
    [o.contact, o.org, o.org === ORG ? "+5511999996498" : "+5511999996499"],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false)`,
    [o.conv, o.org, o.contact, o.session],
  );
}

beforeAll(async () => {
  await semente(AQUI, "audio-pausa-a");
  await semente({ org: ORG_B, conv: CONV_B, session: SESSION_B, contact: CONTACT_B }, "audio-pausa-b");
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number) values ($1,$2,'Vizinho','+5511999996497')`,
    [CONTACT_VIZINHO, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false)`,
    [CONV_VIZINHA, ORG, CONTACT_VIZINHO, SESSION],
  );
});

beforeEach(async () => {
  await pool.query(`delete from passagens_de_atendimento where organization_id in ($1,$2)`, [ORG, ORG_B]);
  await pool.query(`delete from messages where organization_id in ($1,$2)`, [ORG, ORG_B]);
  await pool.query(`update conversations set metadata = '{}'::jsonb where organization_id in ($1,$2)`, [ORG, ORG_B]);
});

afterAll(async () => {
  await pool.end();
});

describe("áudio pausa a IA — os cortes da consulta (#6498)", () => {
  it("CONTROLE: conversa sem áudio não pausa, mesmo com texto sem resposta", async () => {
    await mensagem(haMinutos(5), { type: "text", direction: "inbound" });
    expect(await pendente()).toBe(false);
  });

  it("áudio do cliente sem nenhuma saída depois ⇒ pausa", async () => {
    await audio(haMinutos(5));
    expect(await pendente()).toBe(true);
  });

  it("saída enviada depois do áudio ⇒ não pausa", async () => {
    await audio(haMinutos(5));
    await mensagem(haMinutos(4), { type: "text", direction: "outbound" });
    expect(await pendente()).toBe(false);
  });

  it("saída que FALHOU depois do áudio não conta como resposta ⇒ pausa", async () => {
    await audio(haMinutos(5));
    await mensagem(haMinutos(4), { type: "text", direction: "outbound", status: "failed" });
    expect(await pendente()).toBe(true);
  });

  it("passagem depois do áudio ⇒ o mesmo áudio não pausa de novo", async () => {
    await audio(haMinutos(5));
    await passagem(haMinutos(4));
    expect(await pendente()).toBe(false);
  });

  it("áudio que chega com a conversa já pausada, equipe devolve sem responder ⇒ o texto seguinte NÃO pausa de novo", async () => {
    await audio(haMinutos(10));
    await passagem(haMinutos(9));
    // O segundo áudio é mais NOVO que a passagem: o corte pela hora da passagem
    // não o alcança. Quem o alcança é a devolução.
    await audio(haMinutos(8));
    await devolucao(haMinutos(5));
    await mensagem(haMinutos(1), { type: "text", direction: "inbound" });
    expect(
      await pendente(),
      "a equipe já devolveu a conversa depois deste áudio: pausar de novo deixa o cliente sem resposta por um áudio que ela já viu",
    ).toBe(false);
  });

  it("áudio NOVO depois da devolução ⇒ pausa de novo", async () => {
    await audio(haMinutos(10));
    await passagem(haMinutos(9));
    await devolucao(haMinutos(5));
    await audio(haMinutos(1));
    expect(await pendente()).toBe(true);
  });

  it("marca de devolução torta no metadata não derruba a consulta: valem os outros dois cortes", async () => {
    await audio(haMinutos(5));
    await pool.query(
      `update conversations set metadata = $3::jsonb where organization_id = $1 and id = $2`,
      [ORG, CONV, JSON.stringify({ [CHAVE_DA_RETOMADA_DA_IA]: { em: "ontem à tarde", por: "pessoa" } })],
    );
    expect(await pendente()).toBe(true);
  });

  it("REGISTRO do comportamento: áudio antigo que nunca teve resposta ainda pausa quando o cliente volta a escrever", async () => {
    // Não há corte por tempo (a mesma régua de "pendente" do turno). Se o produto
    // ganhar um, este caso muda junto — de propósito.
    await audio(haMinutos(10 * 24 * 60));
    await mensagem(haMinutos(1), { type: "text", direction: "inbound" });
    expect(await pendente()).toBe(true);
  });

  it("áudio de OUTRA conversa ou de OUTRA organização não pausa esta", async () => {
    const vizinha: Onde = { ...AQUI, conv: CONV_VIZINHA, contact: CONTACT_VIZINHO };
    const outraOrg: Onde = { org: ORG_B, conv: CONV_B, session: SESSION_B, contact: CONTACT_B };
    await audio(haMinutos(5), vizinha);
    await audio(haMinutos(5), outraOrg);
    expect(await pendente()).toBe(false);
    // CONTROLE: os dois áudios existem e pausam a conversa DELES.
    expect(await pendente(CONV_VIZINHA)).toBe(true);
    expect(await pendente(CONV_B, ORG_B)).toBe(true);
    // E a conversa de B consultada com a organização A não aparece.
    expect(await pendente(CONV_B, ORG)).toBe(false);
  });
});
