/**
 * O UNIQUE DE `messages` É POR SESSÃO DE CANAL (#5612).
 *
 * Dois números da mesma empresa no mesmo grupo recebem a mensagem de um
 * terceiro com o MESMO id composto (`false_<grupo>@g.us_<id>_<participante>`).
 * A conversa de grupo é por (org, sessão, grupo) — `lib/grupos/ingest.ts` —, e
 * a chave antiga `(organization_id, external_id)` recusava a segunda cópia: o
 * ingest de grupo lia o 23505 como "duplicada" e o segundo número perdia a
 * mensagem calado.
 *
 * Aqui o banco responde as duas perguntas:
 *   1. o mesmo `external_id` em DUAS sessões da mesma org entra duas vezes;
 *   2. na MESMA sessão, a segunda cópia continua recusada (23505), agora pela
 *      `messages_org_session_external_id_unique`.
 *
 * Sabotagem: recriar a constraint antiga (`unique (organization_id,
 * external_id)`) deixa o caso 1 vermelho.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 3,
});

const ORG = "e5612000-0000-4000-8000-000000000001";
const SESSAO_1 = "e5612000-0000-4000-8000-000000000011";
const SESSAO_2 = "e5612000-0000-4000-8000-000000000012";
const CONTATO_GRUPO = "e5612000-0000-4000-8000-000000000021";
const CONVERSA_1 = "e5612000-0000-4000-8000-000000000031";
const CONVERSA_2 = "e5612000-0000-4000-8000-000000000032";
const GRUPO = "120363000005612@g.us";
const ID_DO_TERCEIRO = `false_${GRUPO}_3EB05612ABCDEF_5511990005612@c.us`;

const COLUNAS = `(organization_id, conversation_id, contact_id, channel_session_id, external_id,
                  direction, sent_via, status, type, body, metadata, sent_at)`;
const VALORES = `($1, $2, $3, $4, $5, 'inbound', 'crm', 'received', 'text',
                  'mensagem do terceiro no grupo', '{}'::jsonb, now())`;

async function contar(): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "select count(*)::text as n from messages where organization_id = $1 and external_id = $2",
    [ORG, ID_DO_TERCEIRO],
  );
  return Number(rows[0]!.n);
}

/**
 * A constraint é DEFERRABLE INITIALLY DEFERRED: a violação sai no COMMIT, não
 * no INSERT. Cada inserção vai numa transação própria.
 */
async function inserir(
  sessao: string,
  conversa: string,
): Promise<{ code?: string; constraint?: string; message?: string } | null> {
  const cliente = await pool.connect();
  try {
    await cliente.query("begin");
    await cliente.query(`insert into messages ${COLUNAS} values ${VALORES}`, [
      ORG,
      conversa,
      CONTATO_GRUPO,
      sessao,
      ID_DO_TERCEIRO,
    ]);
    await cliente.query("commit");
    return null;
  } catch (e) {
    await cliente.query("rollback").catch(() => undefined);
    return e as { code?: string; constraint?: string; message?: string };
  } finally {
    cliente.release();
  }
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'unique-por-sessao-5612', 'Dois Números LTDA', 'Dois Números')
     on conflict (id) do nothing`,
    [ORG],
  );
  for (const [sessao, nome] of [
    [SESSAO_1, "numero-1-5612"],
    [SESSAO_2, "numero-2-5612"],
  ] as const) {
    await pool.query(
      `insert into channel_sessions (id, organization_id, provider, waha_session_name, status, webhook_secret_encrypted)
       values ($1, $2, 'waha', $3, 'WORKING', '\\x00'::bytea)
       on conflict (id) do nothing`,
      [sessao, ORG, nome],
    );
  }
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number)
     values ($1, $2, 'Grupo dos dois números', null) on conflict (id) do nothing`,
    [CONTATO_GRUPO, ORG],
  );
  for (const [conversa, sessao] of [
    [CONVERSA_1, SESSAO_1],
    [CONVERSA_2, SESSAO_2],
  ] as const) {
    await pool.query(
      `insert into conversations
         (id, organization_id, contact_id, channel_session_id, channel, status, is_group, group_chat_id)
       values ($1, $2, $3, $4, 'whatsapp', 'open', true, $5) on conflict (id) do nothing`,
      [conversa, ORG, CONTATO_GRUPO, sessao, GRUPO],
    );
  }
});

afterAll(async () => {
  await pool.end();
});

describe("unique de messages por sessão de canal (#5612)", () => {
  it("o mesmo external_id em duas sessões da mesma org entra nas duas", async () => {
    expect(await inserir(SESSAO_1, CONVERSA_1)).toBeNull();
    expect(await inserir(SESSAO_2, CONVERSA_2)).toBeNull();

    const { rows } = await pool.query<{ channel_session_id: string }>(
      `select channel_session_id from messages
        where organization_id = $1 and external_id = $2 order by channel_session_id`,
      [ORG, ID_DO_TERCEIRO],
    );
    expect(rows.map((r) => r.channel_session_id)).toEqual([SESSAO_1, SESSAO_2]);
  });

  it("na mesma sessão a segunda cópia segue recusada pela chave nova", async () => {
    const antes = await contar();
    const erro = await inserir(SESSAO_1, CONVERSA_1);

    expect(erro?.code).toBe("23505");
    expect(erro?.constraint ?? erro?.message ?? "").toContain("messages_org_session_external_id_unique");
    expect(await contar()).toBe(antes);
  });
});
