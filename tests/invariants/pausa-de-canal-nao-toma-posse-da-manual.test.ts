import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

/**
 * A ESCRITA DA JANELA DE PAUSA NÃO TOMA POSSE DA PAUSA MANUAL (issue #6121).
 *
 * A rodada do `channel-pause-scheduler` lê `id, metadata` de todos os canais
 * UMA vez e decide a elegibilidade sobre essa cópia. `fn_definir_pausa_de_canal`
 * (0626) grava conferindo só organização, canal e `archived_at` — quem escreve
 * por último vence. Se o operador pausa à mão entre a leitura e a escrita:
 *
 *   (a) na pausa que ABRE a janela, a pausa manual vira `schedule` da agenda;
 *   (b) na retomada que FECHA a janela, o `p_disativado: false` a sobrescreve;
 *   (c) na PASSAGEM DE POSSE para outra janela aberta, ela vira `schedule` da
 *       herdeira e o fim dela religa o canal.
 *
 * A 9711 põe um invólucro na frente da peça de escrita: trava a linha, confere
 * o estado de AGORA contra o esperado pela rodada e devolve -1 quando mudou.
 * Aqui se mede o efeito no Postgres real, nos três caminhos, com o controle
 * positivo de cada um e o caminho manual intacto.
 *
 *   1  = gravou (delegou para a 0626);
 *   0  = canal não existe ou foi arquivado;
 *  -1  = o estado mudou desde a leitura — nada foi escrito.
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

const ORG = "ca610000-0000-4000-8000-0000000000aa";
const CANAL = "ca610000-0000-4000-8000-0000000000c1";
const JANELA = "ca610000-0000-4000-8000-0000000000a1";
const HERDEIRA = "ca610000-0000-4000-8000-0000000000a2";
const CANAL_INEXISTENTE = "ca610000-0000-4000-8000-0000000000ff";

type Estado = { disabled?: unknown; disabled_by?: unknown; disabled_schedule_id?: unknown };

/** A escrita da agenda, com o estado que a rodada leu (a 9711). */
async function escritaDaAgenda(opts: {
  canal?: string;
  desativado: boolean;
  origem: string;
  agenda: string | null;
  esperado: boolean;
  origemEsperada: string | null;
  agendaEsperada: string | null;
}): Promise<number> {
  const { rows } = await pool.query<{ r: number }>(
    `select public.fn_definir_pausa_de_canal_condicional($1,$2,$3,$4,$5,$6,$7,$8) as r`,
    [
      ORG,
      opts.canal ?? CANAL,
      opts.desativado,
      opts.origem,
      opts.agenda,
      opts.esperado,
      opts.origemEsperada,
      opts.agendaEsperada,
    ],
  );
  return rows[0]!.r;
}

/** O clique do operador: mesma peça, sem condição (é o que não pode mudar). */
async function pausaManual(desativado: boolean, canal = CANAL): Promise<number> {
  const { rows } = await pool.query<{ r: number }>(
    `select public.fn_definir_canal_desativado($1,$2,$3) as r`,
    [ORG, canal, desativado],
  );
  return rows[0]!.r;
}

async function estadoDoCanal(canal = CANAL): Promise<Estado> {
  const { rows } = await pool.query<{ metadata: Estado | null }>(
    `select metadata from public.channel_sessions where id = $1`,
    [canal],
  );
  return rows[0]?.metadata ?? {};
}

async function zerarCanal(metadata: unknown = {}): Promise<void> {
  await pool.query(
    `update public.channel_sessions set metadata = $2::jsonb, archived_at = null where id = $1`,
    [CANAL, JSON.stringify(metadata)],
  );
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'pausa-manual-6121', 'Pausa Manual 6121', 'Pausa Manual 6121')`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1, $2, 'pausa-manual-6121', 'WORKING', '\\x00'::bytea)`,
    [CANAL, ORG],
  );
});

beforeEach(async () => {
  await zerarCanal({});
});

afterAll(async () => {
  await pool.query(`delete from channel_sessions where organization_id = $1`, [ORG]);
  await pool.query(`delete from organizations where id = $1`, [ORG]);
  await pool.end();
});

describe("a pausa da agenda não toma posse da pausa manual", () => {
  it("caminho (a): pausa manual no meio da rodada que abre — devolve -1 e a pausa segue manual", async () => {
    // A rodada leu o canal LIGADO; o operador pausa à mão antes da escrita.
    expect(await pausaManual(true)).toBe(1);
    expect(await estadoDoCanal()).toMatchObject({ disabled: true, disabled_by: "manual" });

    const r = await escritaDaAgenda({
      desativado: true,
      origem: "schedule",
      agenda: JANELA,
      esperado: false,
      origemEsperada: null,
      agendaEsperada: null,
    });

    expect(r, "a agenda sobrescreveu a pausa manual feita depois da leitura").toBe(-1);
    expect(await estadoDoCanal()).toMatchObject({ disabled: true, disabled_by: "manual" });
  });

  it("caminho (a), controle: sem pausa manual, a mesma escrita grava 1 e assina a janela", async () => {
    const r = await escritaDaAgenda({
      desativado: true,
      origem: "schedule",
      agenda: JANELA,
      esperado: false,
      origemEsperada: null,
      agendaEsperada: null,
    });

    expect(r).toBe(1);
    expect(await estadoDoCanal()).toMatchObject({
      disabled: true,
      disabled_by: "schedule",
      disabled_schedule_id: JANELA,
    });
  });

  it("caminho (b): pausa manual no meio da rodada que fecha — devolve -1 e o canal NÃO é religado", async () => {
    // A janela pausou o canal; a rodada de fim leu "pausado POR esta janela".
    expect(
      await escritaDaAgenda({
        desativado: true,
        origem: "schedule",
        agenda: JANELA,
        esperado: false,
        origemEsperada: null,
        agendaEsperada: null,
      }),
    ).toBe(1);
    // No meio, o operador pausa à mão (a posse deixa de ser da janela).
    expect(await pausaManual(true)).toBe(1);

    const r = await escritaDaAgenda({
      desativado: false,
      origem: "schedule",
      agenda: JANELA,
      esperado: true,
      origemEsperada: "schedule",
      agendaEsperada: JANELA,
    });

    expect(r, "a retomada religou um canal que o operador pausou à mão").toBe(-1);
    expect(await estadoDoCanal()).toMatchObject({ disabled: true, disabled_by: "manual" });
  });

  it("caminho (b), controle: sem pausa manual, a retomada grava 1 e religa", async () => {
    await escritaDaAgenda({
      desativado: true,
      origem: "schedule",
      agenda: JANELA,
      esperado: false,
      origemEsperada: null,
      agendaEsperada: null,
    });

    const r = await escritaDaAgenda({
      desativado: false,
      origem: "schedule",
      agenda: JANELA,
      esperado: true,
      origemEsperada: "schedule",
      agendaEsperada: JANELA,
    });

    expect(r).toBe(1);
    expect(await estadoDoCanal()).toMatchObject({ disabled: false, disabled_by: null });
  });

  it("caminho (c): pausa manual no meio da passagem de posse — devolve -1 e a herdeira não assume", async () => {
    await escritaDaAgenda({
      desativado: true,
      origem: "schedule",
      agenda: JANELA,
      esperado: false,
      origemEsperada: null,
      agendaEsperada: null,
    });
    expect(await pausaManual(true)).toBe(1);

    const r = await escritaDaAgenda({
      desativado: true,
      origem: "schedule",
      agenda: HERDEIRA,
      esperado: true,
      origemEsperada: "schedule",
      agendaEsperada: JANELA,
    });

    expect(r, "a posse passou para a herdeira por cima da pausa manual").toBe(-1);
    expect(await estadoDoCanal()).toMatchObject({ disabled: true, disabled_by: "manual" });
    expect((await estadoDoCanal()).disabled_schedule_id ?? null).toBeNull();
  });

  it("caminho (c), controle: sem pausa manual, a posse passa para a herdeira", async () => {
    await escritaDaAgenda({
      desativado: true,
      origem: "schedule",
      agenda: JANELA,
      esperado: false,
      origemEsperada: null,
      agendaEsperada: null,
    });

    const r = await escritaDaAgenda({
      desativado: true,
      origem: "schedule",
      agenda: HERDEIRA,
      esperado: true,
      origemEsperada: "schedule",
      agendaEsperada: JANELA,
    });

    expect(r).toBe(1);
    expect(await estadoDoCanal()).toMatchObject({
      disabled: true,
      disabled_by: "schedule",
      disabled_schedule_id: HERDEIRA,
    });
  });
});

describe("o retorno 0 e o caminho manual seguem como estavam", () => {
  it("canal inexistente e canal arquivado devolvem 0, sem gravar", async () => {
    expect(
      await escritaDaAgenda({
        canal: CANAL_INEXISTENTE,
        desativado: true,
        origem: "schedule",
        agenda: JANELA,
        esperado: false,
        origemEsperada: null,
        agendaEsperada: null,
      }),
    ).toBe(0);

    await pool.query(`update public.channel_sessions set archived_at = now() where id = $1`, [CANAL]);
    expect(
      await escritaDaAgenda({
        desativado: true,
        origem: "schedule",
        agenda: JANELA,
        esperado: false,
        origemEsperada: null,
        agendaEsperada: null,
      }),
    ).toBe(0);
    expect(await estadoDoCanal()).toEqual({});
  });

  it("a pausa manual continua gravando sem condição — inclusive por cima da agenda", async () => {
    await escritaDaAgenda({
      desativado: true,
      origem: "schedule",
      agenda: JANELA,
      esperado: false,
      origemEsperada: null,
      agendaEsperada: null,
    });

    expect(await pausaManual(true), "o clique do operador deixou de valer").toBe(1);
    expect(await estadoDoCanal()).toMatchObject({ disabled: true, disabled_by: "manual" });

    // E retomar à mão também vale sempre.
    expect(await pausaManual(false)).toBe(1);
    expect(await estadoDoCanal()).toMatchObject({ disabled: false, disabled_by: null });
  });
});
