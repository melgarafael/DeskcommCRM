import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, expect, it, vi } from "vitest";
import { consultarCliquesDeAnuncioDoPeriodo } from "@/lib/relatorios/cliques-de-anuncio";
import { janelaDoRelatorio } from "@/lib/relatorios/janela";

const pool = new pg.Pool({
  connectionString: process.env.TEST_DATABASE_URL ??
    `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
});
let cliente: pg.PoolClient;
vi.mock("@/lib/db", () => ({
  queryOne: async (sql: string, parametros: unknown[]) => (await cliente.query(sql, parametros)).rows[0],
}));
afterAll(() => pool.end());

async function semearDezembro() {
  const org = randomUUID();
  const outraOrg = randomUUID();
  const canal = randomUUID();
  const antigo = randomUUID();
  const novo = randomUUID();
  const googleAntigo = randomUUID();
  const alheio = randomUUID();
  const vAntigo = randomUUID();
  const vNovo = randomUUID();
  const vGoogle = randomUUID();
  const mAntigo = randomUUID();
  const mNovo = randomUUID();

  await cliente.query(`insert into public.organizations (id, slug, display_name, legal_name, status, currency)
    values ($1::uuid, $1::uuid::text, 'Entradas QA', 'Entradas QA', 'active', 'MXN'),
      ($2::uuid, $2::uuid::text, 'Outra Entradas QA', 'Outra Entradas QA', 'active', 'MXN')`, [org, outraOrg]);
  await cliente.query(`insert into public.contacts
    (id, organization_id, name, created_at, source_metadata) values
    ($1, $4, 'Contato Antigo', '2026-11-10T12:00:00Z', '{}'),
    ($2, $4, 'Contato Novo', '2026-12-05T10:00:00Z',
      '{"ad_platform":"meta_ads","ad_captured_at":"2026-12-05T10:00:00.000Z","ad_title":"Anúncio Novo"}'),
    ($3, $4, 'Google Antigo', '2026-10-01T12:00:00Z', '{}'),
    ($5, $6, 'Contato de outra org', '2026-11-01T12:00:00Z', '{}')`,
  [antigo, novo, googleAntigo, org, alheio, outraOrg]);
  await cliente.query(`insert into public.channel_sessions
    (id, organization_id, provider, webchat_public_key, webhook_secret_encrypted)
    values ($1::uuid, $2, 'webchat', $1::uuid::text, 'qa')`, [canal, org]);
  await cliente.query(`insert into public.conversations
    (id, organization_id, channel_session_id, contact_id, channel, created_at) values
    ($1, $4, $5, $6, 'webchat', '2026-11-10T12:00:00Z'),
    ($2, $4, $5, $7, 'webchat', '2026-12-05T10:00:00Z'),
    ($3, $4, $5, $8, 'webchat', '2026-10-01T12:00:00Z')`,
  [vAntigo, vNovo, vGoogle, org, canal, antigo, novo, googleAntigo]);
  await cliente.query(`insert into public.messages
    (id, organization_id, contact_id, conversation_id, channel_session_id, external_id,
     type, direction, status, created_at, metadata) values
    ($1, $3, $4, $5, $6, 'ext-antigo', 'text', 'inbound', 'received', '2026-12-15T18:00:00Z',
      '{"anuncio":{"titulo":"Anúncio de Dezembro","ad_id":"ad-dez"}}'),
    ($2, $3, $7, $8, $6, 'ext-novo', 'text', 'inbound', 'received', '2026-12-05T10:00:00.200Z',
      '{"anuncio":{"titulo":"Anúncio Novo","ad_id":"ad-novo"}}')`,
  [mAntigo, mNovo, org, antigo, vAntigo, canal, novo, vNovo]);
  await cliente.query(`insert into public.meta_ctwa_click_dispatches
    (organization_id, contact_id, first_message_id, ctwa_clid, captured_at, event_id) values
    ($1, $2, $3, 'ctwa-antigo', '2026-12-15T18:00:00Z', 'evt-antigo'),
    ($1, $4, $5, 'ctwa-novo', '2026-12-05T10:00:00.300Z', 'evt-novo'),
    ($6, $7, $8, 'ctwa-outra-org', '2026-12-15T18:00:00Z', 'evt-outra-org')`,
  [org, antigo, mAntigo, novo, mNovo, outraOrg, alheio, randomUUID()]);
  await cliente.query(`insert into public.google_ads_click_refs
    (organization_id, token, gclid, query_raw, created_at, matched_at, contact_id) values
    ($1, 'TOKEN1', 'gclid-1',
      '{"utm_campaign":"Campanha Google","google_ad_id":"555","utm_adset":"Conjunto G"}'::jsonb,
      '2026-12-03T12:00:00Z', '2026-12-03T12:05:00Z', $2),
    ($1, 'TOKEN2', 'gclid-2', '{}'::jsonb, '2026-12-04T12:00:00Z', null, $2)`,
  [org, googleAntigo]);
  return { org, antigo, novo, googleAntigo, vAntigo };
}

it("conta contato antigo e novo no mês do clique, por origem, com o selo já era contato", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const { org } = await semearDezembro();
    const dezembro = janelaDoRelatorio("2026-12-01", "2026-12-31", "America/Mexico_City");
    const resultado = await consultarCliquesDeAnuncioDoPeriodo(org, dezembro);
    expect(resultado.totais).toEqual({ meta: 2, google: 1, outras: 0 });
    expect(resultado.linhas).toHaveLength(3);
    expect(resultado.linhas.find((l) => l.nome === "Contato Antigo")).toMatchObject({
      origem: "meta",
      ja_era_contato: true,
      anuncio: "Anúncio de Dezembro",
    });
    expect(resultado.linhas.find((l) => l.nome === "Contato Novo")).toMatchObject({
      origem: "meta",
      ja_era_contato: false,
      anuncio: "Anúncio Novo",
    });
    expect(resultado.linhas.find((l) => l.nome === "Google Antigo")).toMatchObject({
      origem: "google",
      ja_era_contato: true,
      anuncio: "555",
      campanha: "Campanha Google",
      conjunto: "Conjunto G",
    });
    expect(resultado.linhas.some((l) => l.nome === "Contato de outra org")).toBe(false);
    // O clique não aparece no mês de entrada do contato antigo: a data é a do clique.
    const novembro = janelaDoRelatorio("2026-11-01", "2026-11-30", "America/Mexico_City");
    const emNovembro = await consultarCliquesDeAnuncioDoPeriodo(org, novembro);
    expect(emNovembro.totais).toEqual({ meta: 0, google: 0, outras: 0 });
    expect(emNovembro.linhas).toEqual([]);
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});

it("anonimizar o contato apaga o clique e o mês fechado diminui", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const { org, antigo } = await semearDezembro();
    const dezembro = janelaDoRelatorio("2026-12-01", "2026-12-31", "America/Mexico_City");
    const antes = await consultarCliquesDeAnuncioDoPeriodo(org, dezembro);
    expect(antes.totais).toEqual({ meta: 2, google: 1, outras: 0 });

    await cliente.query(
      "update public.contacts set is_anonymized = true, anonymized_at = now() where id = $1",
      [antigo],
    );

    const depois = await consultarCliquesDeAnuncioDoPeriodo(org, dezembro);
    expect(depois.totais).toEqual({ meta: 1, google: 1, outras: 0 });
    expect(depois.linhas.some((l) => l.nome === "Contato Antigo")).toBe(false);
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});

it("caminho de reserva conta mensagem com anúncio uma vez por conversa por dia, sem duplicar clique rastreado", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const org = randomUUID();
    const canal = randomUUID();
    const contatoA = randomUUID();
    const contatoB = randomUUID();
    const convA = randomUUID();
    const convB = randomUUID();
    const m1 = randomUUID();
    const m2 = randomUUID();
    const m3 = randomUUID();
    const m4 = randomUUID();
    const m5 = randomUUID();

    await cliente.query(`insert into public.organizations (id, slug, display_name, legal_name, status, currency)
      values ($1::uuid, $1::uuid::text, 'Reserva QA', 'Reserva QA', 'active', 'BRL')`, [org]);
    await cliente.query(`insert into public.contacts (id, organization_id, name, created_at, source_metadata) values
      ($1, $3, 'Reserva A', '2026-12-10T09:00:00Z', '{}'),
      ($2, $3, 'Reserva B', '2026-12-10T10:00:00Z', '{}')`, [contatoA, contatoB, org]);
    await cliente.query(`insert into public.channel_sessions
      (id, organization_id, provider, webchat_public_key, webhook_secret_encrypted)
      values ($1::uuid, $2, 'webchat', $1::uuid::text, 'qa')`, [canal, org]);
    await cliente.query(`insert into public.conversations
      (id, organization_id, channel_session_id, contact_id, channel, created_at) values
      ($1, $3, $4, $5, 'webchat', '2026-12-10T09:00:00Z'),
      ($2, $3, $4, $6, 'webchat', '2026-12-10T10:00:00Z')`,
    [convA, convB, org, canal, contatoA, contatoB]);
    const anuncio = (titulo: string) => JSON.stringify({ anuncio: { titulo, ad_id: "123" } });
    await cliente.query(`insert into public.messages
      (id, organization_id, contact_id, conversation_id, channel_session_id, external_id,
       type, direction, status, created_at, metadata) values
      ($1, $6, $7, $8, $9, 'r1', 'text', 'inbound', 'received', '2026-12-10T09:00:01Z', $10::jsonb),
      ($2, $6, $7, $8, $9, 'r2', 'text', 'inbound', 'received', '2026-12-10T09:05:00Z', $10::jsonb),
      ($3, $6, $7, $8, $9, 'r3', 'text', 'inbound', 'received', '2026-12-11T09:00:00Z', $10::jsonb),
      ($4, $6, $11, $12, $9, 'r4', 'text', 'inbound', 'received', '2026-12-10T10:00:00Z', $10::jsonb),
      ($5, $6, $11, $12, $9, 'r5', 'text', 'inbound', 'received', '2026-12-10T10:05:00Z', $10::jsonb)`,
    [m1, m2, m3, m4, m5, org, contatoA, convA, canal, anuncio("Anúncio WA"), contatoB, convB]);
    await cliente.query(`insert into public.meta_ctwa_click_dispatches
      (organization_id, contact_id, first_message_id, ctwa_clid, captured_at, event_id)
      values ($1, $2, $3, 'ctwa-reserva', '2026-12-10T10:00:00Z', 'evt-reserva')`,
    [org, contatoB, m4]);
    const dezembro = janelaDoRelatorio("2026-12-01", "2026-12-31", "America/Mexico_City");
    const resultado = await consultarCliquesDeAnuncioDoPeriodo(org, dezembro);
    expect(resultado.totais).toEqual({ meta: 1, google: 0, outras: 2 });
    expect(resultado.linhas.filter((l) => l.origem === "outras")).toHaveLength(2);
    expect(resultado.linhas.filter((l) => l.origem === "meta")).toHaveLength(1);
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});

it("clique do Google conta no mês do consumo (matched_at), não no mês do clique", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const org = randomUUID();
    const contato = randomUUID();
    await cliente.query(`insert into public.organizations (id, slug, display_name, legal_name, status, currency)
      values ($1::uuid, $1::uuid::text, 'Google Virada QA', 'Google Virada QA', 'active', 'MXN')`, [org]);
    await cliente.query(`insert into public.contacts (id, organization_id, name, created_at, source_metadata)
      values ($1, $2, 'Clique de Novembro', '2026-10-01T12:00:00Z', '{}')`, [contato, org]);
    await cliente.query(`insert into public.google_ads_click_refs
      (organization_id, token, gclid, query_raw, created_at, matched_at, contact_id) values
      ($1, 'TOKEN-VIRADA', 'gclid-virada', '{}'::jsonb,
       '2026-11-30T12:00:00Z', '2026-12-01T12:00:00Z', $2)`, [org, contato]);

    const novembro = janelaDoRelatorio("2026-11-01", "2026-11-30", "America/Mexico_City");
    const emNovembro = await consultarCliquesDeAnuncioDoPeriodo(org, novembro);
    expect(emNovembro.totais).toEqual({ meta: 0, google: 0, outras: 0 });
    expect(emNovembro.linhas).toEqual([]);

    const dezembro = janelaDoRelatorio("2026-12-01", "2026-12-31", "America/Mexico_City");
    const emDezembro = await consultarCliquesDeAnuncioDoPeriodo(org, dezembro);
    expect(emDezembro.totais).toEqual({ meta: 0, google: 1, outras: 0 });
    const linha = emDezembro.linhas.find((l) => l.contato_id === contato);
    expect(linha).toMatchObject({ origem: "google" });
    expect(linha?.clique_em).toMatch(/^2026-11-30T12:00:00/);
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});

it("caminho de reserva: reentrada de contato antigo não herda a origem do nascimento", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const org = randomUUID();
    const canal = randomUUID();
    const contatoAntigo = randomUUID();
    const contatoNovo = randomUUID();
    const convAntigo = randomUUID();
    const convNovo = randomUUID();
    const mAntigo = randomUUID();
    const mNovo = randomUUID();
    const carimboMeta = (quando: string) =>
      JSON.stringify({ ad_platform: "meta_ads", ad_captured_at: quando });

    await cliente.query(`insert into public.organizations (id, slug, display_name, legal_name, status, currency)
      values ($1::uuid, $1::uuid::text, 'Reserva Origem QA', 'Reserva Origem QA', 'active', 'MXN')`, [org]);
    await cliente.query(`insert into public.contacts (id, organization_id, name, created_at, source_metadata) values
      ($1, $3, 'Contato Antigo de Anúncio', '2026-10-01T12:00:00Z', $4::jsonb),
      ($2, $3, 'Contato Novo de Anúncio', '2026-12-10T10:00:00Z', $5::jsonb)`,
    [contatoAntigo, contatoNovo, org, carimboMeta("2026-10-01T12:00:00.000Z"), carimboMeta("2026-12-10T10:00:00.000Z")]);
    await cliente.query(`insert into public.channel_sessions
      (id, organization_id, provider, webchat_public_key, webhook_secret_encrypted)
      values ($1::uuid, $2, 'webchat', $1::uuid::text, 'qa')`, [canal, org]);
    await cliente.query(`insert into public.conversations
      (id, organization_id, channel_session_id, contact_id, channel, created_at) values
      ($1, $3, $4, $5, 'webchat', '2026-12-10T12:00:00Z'),
      ($2, $3, $4, $6, 'webchat', '2026-12-10T10:00:00Z')`,
    [convAntigo, convNovo, org, canal, contatoAntigo, contatoNovo]);
    const anuncio = JSON.stringify({ anuncio: { titulo: "Anúncio de Retorno", ad_id: "ad-retorno" } });
    await cliente.query(`insert into public.messages
      (id, organization_id, contact_id, conversation_id, channel_session_id, external_id,
       type, direction, status, created_at, metadata) values
      ($1, $3, $4, $5, $6, 'ret-antigo', 'text', 'inbound', 'received', '2026-12-10T12:00:00Z', $7::jsonb),
      ($2, $3, $8, $9, $6, 'ret-novo', 'text', 'inbound', 'received', '2026-12-10T10:00:01Z', $7::jsonb)`,
    [mAntigo, mNovo, org, contatoAntigo, convAntigo, canal, anuncio, contatoNovo, convNovo]);

    const dezembro = janelaDoRelatorio("2026-12-01", "2026-12-31", "America/Mexico_City");
    const resultado = await consultarCliquesDeAnuncioDoPeriodo(org, dezembro);
    expect(resultado.totais).toEqual({ meta: 1, google: 0, outras: 1 });
    expect(resultado.linhas.find((l) => l.contato_id === contatoAntigo)).toMatchObject({
      origem: "outras",
      ja_era_contato: true,
    });
    expect(resultado.linhas.find((l) => l.contato_id === contatoNovo)).toMatchObject({
      origem: "meta",
      ja_era_contato: false,
    });
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});

it("respeita o teto de linhas e o filtro de origem sem mexer nos totais", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const { org } = await semearDezembro();
    const dezembro = janelaDoRelatorio("2026-12-01", "2026-12-31", "America/Mexico_City");
    const limitadas = await consultarCliquesDeAnuncioDoPeriodo(org, dezembro, "todas", 2);
    expect(limitadas.totais).toEqual({ meta: 2, google: 1, outras: 0 });
    expect(limitadas.linhas).toHaveLength(2);
    expect(limitadas.linhas.map((l) => l.origem)).toEqual(["meta", "meta"]);

    const soGoogle = await consultarCliquesDeAnuncioDoPeriodo(org, dezembro, "google");
    expect(soGoogle.totais).toEqual({ meta: 2, google: 1, outras: 0 });
    expect(soGoogle.linhas).toHaveLength(1);
    expect(soGoogle.linhas[0]).toMatchObject({ origem: "google", nome: "Google Antigo" });
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});

it("contato pessoal fica fora das três fontes: linhas e totais", async () => {
  cliente = await pool.connect();
  try {
    await cliente.query("begin");
    const { org, antigo, novo, googleAntigo, vAntigo } = await semearDezembro();
    // Outro dia, sem clique rastreado: entra pelo caminho de reserva, como "outras".
    await cliente.query(`insert into public.messages
      (organization_id, contact_id, conversation_id, channel_session_id, external_id,
       type, direction, status, created_at, metadata)
      select v.organization_id, v.contact_id, v.id, v.channel_session_id, 'ext-reserva-pessoal',
        'text', 'inbound', 'received', '2026-12-20T18:00:00Z',
        '{"anuncio":{"titulo":"Anúncio da Reserva","ad_id":"ad-reserva"}}'::jsonb
      from public.conversations v where v.id = $1`, [vAntigo]);
    const dezembro = janelaDoRelatorio("2026-12-01", "2026-12-31", "America/Mexico_City");
    const antes = await consultarCliquesDeAnuncioDoPeriodo(org, dezembro);
    expect(antes.totais).toEqual({ meta: 2, google: 1, outras: 1 });

    await cliente.query(
      "update public.contacts set is_personal = true where organization_id = $1 and id = any($2::uuid[])",
      [org, [antigo, googleAntigo]],
    );

    const depois = await consultarCliquesDeAnuncioDoPeriodo(org, dezembro);
    expect(depois.totais).toEqual({ meta: 1, google: 0, outras: 0 });
    expect(depois.linhas.map((l) => l.contato_id)).toEqual([novo]);
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
});
