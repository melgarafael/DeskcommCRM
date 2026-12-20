import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { marcarConversaIniciadaPeloCelular } from "@/lib/channels/conversa-iniciada-pelo-celular";
import {
  conversaAbreNegocio,
  lerOpcoesDoCanal,
  salvarModoDoCelularDoCanal,
} from "@/lib/channels/negocio-da-conversa";
import { ORIGEM_DO_WHATSAPP, ORIGEM_DO_WHATSAPP_OPERADOR } from "@/lib/channels/origem-do-negocio";
import { garantirLeadDaConversa } from "@/lib/leads/nascimento-do-lead";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * A CONEXÃO DECIDE SE A CONVERSA INICIADA PELO CELULAR CRIA NEGÓCIO AGORA OU
 * QUANDO O CONTATO RESPONDER (#6462) — contra o SCHEMA real.
 *
 * O DEFAULT é o que faz a atualização ser invisível (`na_hora`, o comportamento
 * desde a #2448), e o CHECK fecha o vocabulário em `na_hora` e
 * `quando_responder`. Aqui a decisão que roda é a de produção
 * (`garantirLeadDaConversa`), pelo `pgComoSupabase`.
 *
 * Congela: (1) `quando_responder` + fala do operador NÃO cria `crm_leads` e
 * devolve `aguardando_resposta_do_contato`; (2) a marca gravada na conversa
 * pela porta única de metadata faz o card nascer na resposta do contato, com
 * origem `whatsapp_operador`; (3) `na_hora` cria na hora, como hoje; (4) a
 * conversa RECEBIDA (sem a marca) cria com origem `whatsapp` nos dois modos;
 * (5) a linha antiga nasce `na_hora` pelo DEFAULT; (6) o CHECK recusa valor
 * fora do vocabulário; (7) a organização B não lê nem grava a opção da A; (8) a
 * porta do cartão (ler/salvar) muda a decisão de verdade.
 *
 * Comando:
 *     pnpm test:db tests/invariants/conversa-pelo-celular-quando-responder.test.ts
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 3,
});
const db = pgComoSupabase(pool);

const ORG_A = "6462c000-0000-4000-8000-00000000000a";
const ORG_B = "6462c000-0000-4000-8000-00000000000b";

const SESSAO_QUANDO = "6462c000-1111-4000-8000-000000000001";
const SESSAO_NA_HORA = "6462c000-1111-4000-8000-000000000002";
const SESSAO_ANTIGA = "6462c000-1111-4000-8000-000000000003";
const SESSAO_DO_CARTAO = "6462c000-1111-4000-8000-000000000004";
const SESSAO_B = "6462c000-1111-4000-8000-00000000000b";

const CONVERSA_OPERADOR_QUANDO = "6462c000-2222-4000-8000-000000000001";
const CONVERSA_OPERADOR_NA_HORA = "6462c000-2222-4000-8000-000000000002";
const CONVERSA_ANTIGA = "6462c000-2222-4000-8000-000000000003";
const CONVERSA_DO_CARTAO = "6462c000-2222-4000-8000-000000000004";
const CONVERSA_RECEBIDA = "6462c000-2222-4000-8000-000000000005";
const CONVERSA_B = "6462c000-2222-4000-8000-00000000000b";

async function criarOrg(id: string, slug: string): Promise<void> {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, $2, 'Conexão 6462 LTDA', 'Conexão 6462') on conflict (id) do nothing`,
    [id, slug],
  );
}

async function criarContato(org: string, nome: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, display_name, source) values ($1, $2, 'whatsapp') returning id`,
    [org, nome],
  );
  return rows[0]!.id;
}

async function criarConversa(org: string, contato: string, sessao: string, id: string): Promise<void> {
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id)
     values ($1, $2, $3, $4)`,
    [id, org, contato, sessao],
  );
}

async function cardsDoContato(contato: string): Promise<Array<{ source: string | null; stage_id: string | null }>> {
  const { rows } = await pool.query<{ source: string | null; stage_id: string | null }>(
    "select source, stage_id from crm_leads where contact_id = $1 order by created_at",
    [contato],
  );
  return rows;
}

let contatoOperadorQuando: string;
let contatoOperadorNaHora: string;
let contatoAntigo: string;
let contatoDoCartao: string;
let contatoRecebida: string;
let contatoB: string;

beforeAll(async () => {
  await criarOrg(ORG_A, "org-6462-a");
  await criarOrg(ORG_B, "org-6462-b");

  await pool.query(
    `insert into channel_sessions
       (id, organization_id, waha_session_name, webhook_secret_encrypted, conversa_pelo_celular_cria_negocio)
     values ($1, $4, '6462-quando',    '\\x00'::bytea, 'quando_responder'),
            ($2, $4, '6462-na-hora',   '\\x00'::bytea, 'na_hora'),
            ($3, $4, '6462-cartao',    '\\x00'::bytea, 'na_hora')`,
    [SESSAO_QUANDO, SESSAO_NA_HORA, SESSAO_DO_CARTAO, ORG_A],
  );
  // Linha anterior à migration: não nomeia a coluna nova — é a instalação antiga.
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
     values ($1, $2, '6462-antiga', '\\x00'::bytea)`,
    [SESSAO_ANTIGA, ORG_A],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
     values ($1, $2, '6462-vizinha', '\\x00'::bytea)`,
    [SESSAO_B, ORG_B],
  );

  contatoOperadorQuando = await criarContato(ORG_A, "Operador Quando");
  contatoOperadorNaHora = await criarContato(ORG_A, "Operador Na Hora");
  contatoAntigo = await criarContato(ORG_A, "Instalação Antiga 6462");
  contatoDoCartao = await criarContato(ORG_A, "Cartão 6462");
  contatoRecebida = await criarContato(ORG_A, "Recebida 6462");
  contatoB = await criarContato(ORG_B, "Vizinha 6462");

  await criarConversa(ORG_A, contatoOperadorQuando, SESSAO_QUANDO, CONVERSA_OPERADOR_QUANDO);
  await criarConversa(ORG_A, contatoOperadorNaHora, SESSAO_NA_HORA, CONVERSA_OPERADOR_NA_HORA);
  await criarConversa(ORG_A, contatoAntigo, SESSAO_ANTIGA, CONVERSA_ANTIGA);
  await criarConversa(ORG_A, contatoDoCartao, SESSAO_DO_CARTAO, CONVERSA_DO_CARTAO);
  await criarConversa(ORG_A, contatoRecebida, SESSAO_QUANDO, CONVERSA_RECEBIDA);
  await criarConversa(ORG_B, contatoB, SESSAO_B, CONVERSA_B);
});

afterAll(async () => {
  await pool.query("delete from organizations where id = any($1)", [[ORG_A, ORG_B]]);
  await pool.end();
});

describe("#6462 · a porta do celular, e o banco prova", () => {
  it("⭐ `quando_responder`: a fala do operador NÃO cria card; a resposta do contato cria, com origem `whatsapp_operador`", async () => {
    const recusado = await garantirLeadDaConversa(db, {
      organizationId: ORG_A,
      contactId: contatoOperadorQuando,
      conversationId: CONVERSA_OPERADOR_QUANDO,
      nomeDoContato: "Operador Quando",
      origem: ORIGEM_DO_WHATSAPP_OPERADOR,
    });
    expect(recusado).toEqual({ criado: false, motivo: "aguardando_resposta_do_contato" });
    expect(await cardsDoContato(contatoOperadorQuando), "a fala do operador não pode criar card").toHaveLength(0);

    // A conversa guarda a marca de que começou pelo operador (porta única de metadata).
    expect(
      await marcarConversaIniciadaPeloCelular(db, ORG_A, CONVERSA_OPERADOR_QUANDO),
    ).toBe(true);
    const { rows: marca } = await pool.query<{ metadata: Record<string, unknown> }>(
      "select metadata from conversations where id = $1",
      [CONVERSA_OPERADOR_QUANDO],
    );
    expect(marca[0]?.metadata?.iniciada_pelo_celular).toBe(true);

    // Agora quem fala é o CONTATO (porta de entrada).
    const respondido = await garantirLeadDaConversa(db, {
      organizationId: ORG_A,
      contactId: contatoOperadorQuando,
      conversationId: CONVERSA_OPERADOR_QUANDO,
      nomeDoContato: "Operador Quando",
      origem: ORIGEM_DO_WHATSAPP,
    });
    expect(respondido).toMatchObject({ criado: true });
    const cards = await cardsDoContato(contatoOperadorQuando);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.source, "o card tem de dizer que a conversa começou pelo operador").toBe(
      "whatsapp_operador",
    );
    expect(cards[0]?.stage_id, "nasce na etapa de entrada, pelo caminho normal").toBeTruthy();
  });

  it("CONTROLE: `na_hora` cria na hora, com origem `whatsapp_operador` — como hoje", async () => {
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_A,
      contactId: contatoOperadorNaHora,
      conversationId: CONVERSA_OPERADOR_NA_HORA,
      nomeDoContato: "Operador Na Hora",
      origem: ORIGEM_DO_WHATSAPP_OPERADOR,
    });
    expect(r).toMatchObject({ criado: true });
    const cards = await cardsDoContato(contatoOperadorNaHora);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.source).toBe("whatsapp_operador");
  });

  it("a conversa RECEBIDA (sem a marca) não é afetada por `quando_responder`: cria com origem `whatsapp`", async () => {
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_A,
      contactId: contatoRecebida,
      conversationId: CONVERSA_RECEBIDA,
      nomeDoContato: "Recebida 6462",
      origem: ORIGEM_DO_WHATSAPP,
    });
    expect(r).toMatchObject({ criado: true });
    const cards = await cardsDoContato(contatoRecebida);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.source).toBe("whatsapp");
  });

  it("CONTROLE · instalação antiga: o DEFAULT é `na_hora`, e a linha sem a coluna nasce nesse valor", async () => {
    const { rows } = await pool.query<{ column_default: string | null }>(
      `select column_default from information_schema.columns
        where table_schema = 'public' and table_name = 'channel_sessions'
          and column_name = 'conversa_pelo_celular_cria_negocio'`,
    );
    expect(rows[0]?.column_default, "o DEFAULT tem de ser na_hora").toContain("na_hora");

    const { rows: daLinhaAntiga } = await pool.query<{ modo: string }>(
      "select conversa_pelo_celular_cria_negocio as modo from channel_sessions where id = $1",
      [SESSAO_ANTIGA],
    );
    expect(daLinhaAntiga[0]?.modo, "linha que não nomeia a coluna nasce em na_hora").toBe("na_hora");

    // E o comportamento da conversa antiga é o de hoje: card na hora.
    const r = await garantirLeadDaConversa(db, {
      organizationId: ORG_A,
      contactId: contatoAntigo,
      conversationId: CONVERSA_ANTIGA,
      nomeDoContato: "Instalação Antiga 6462",
      origem: ORIGEM_DO_WHATSAPP_OPERADOR,
    });
    expect(r).toMatchObject({ criado: true });
  });

  it("o CHECK recusa valor fora do vocabulário", async () => {
    await expect(
      pool.query(
        "update channel_sessions set conversa_pelo_celular_cria_negocio = 'depois' where id = $1",
        [SESSAO_NA_HORA],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("a organização B não lê nem grava a opção da A", async () => {
    expect(await lerOpcoesDoCanal(db, ORG_A, SESSAO_QUANDO)).toEqual({
      ligado: true,
      modoDoCelular: "quando_responder",
    });
    expect(await lerOpcoesDoCanal(db, ORG_B, SESSAO_QUANDO)).toBeNull();
    expect(await salvarModoDoCelularDoCanal(db, ORG_B, SESSAO_QUANDO, "na_hora")).toBeNull();
    // O valor da A continua o que era.
    expect((await lerOpcoesDoCanal(db, ORG_A, SESSAO_QUANDO))?.modoDoCelular).toBe("quando_responder");

    // E a decisão tomada pela organização errada não alcança a conversa da A:
    // `conversaAbreNegocio` filtra pela organização e devolve o comportamento de hoje.
    expect(await conversaAbreNegocio(db, ORG_B, CONVERSA_OPERADOR_QUANDO, { porta: "celular" })).toEqual({
      cria: true,
    });
  });

  it("a porta do cartão muda a decisão de verdade: gravar `quando_responder` adia, gravar `na_hora` volta a criar", async () => {
    expect(await salvarModoDoCelularDoCanal(db, ORG_A, SESSAO_DO_CARTAO, "quando_responder")).toBe(
      "quando_responder",
    );
    expect(await lerOpcoesDoCanal(db, ORG_A, SESSAO_DO_CARTAO)).toEqual({
      ligado: true,
      modoDoCelular: "quando_responder",
    });

    const adiado = await garantirLeadDaConversa(db, {
      organizationId: ORG_A,
      contactId: contatoDoCartao,
      conversationId: CONVERSA_DO_CARTAO,
      nomeDoContato: "Cartão 6462",
      origem: ORIGEM_DO_WHATSAPP_OPERADOR,
    });
    expect(adiado).toEqual({ criado: false, motivo: "aguardando_resposta_do_contato" });
    expect(await cardsDoContato(contatoDoCartao)).toHaveLength(0);

    expect(await salvarModoDoCelularDoCanal(db, ORG_A, SESSAO_DO_CARTAO, "na_hora")).toBe("na_hora");
    const depois = await garantirLeadDaConversa(db, {
      organizationId: ORG_A,
      contactId: contatoDoCartao,
      conversationId: CONVERSA_DO_CARTAO,
      nomeDoContato: "Cartão 6462",
      origem: ORIGEM_DO_WHATSAPP_OPERADOR,
    });
    expect(depois).toMatchObject({ criado: true });
    expect(await cardsDoContato(contatoDoCartao)).toHaveLength(1);
  });
});
