import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Db } from "@/lib/db";
import { carregaLeiturasComerciais } from "@/lib/leads/leitura-comercial";

/**
 * A LEITURA DE UM NEGÓCIO SÓ NÃO DEPENDE DOS 200 DA LISTA (#4088), medido
 * contra Postgres de verdade (`pnpm test:db`).
 *
 * A lista ordena pelo negócio mais PARADO e corta em 200. O dossiê procurava o
 * próprio negócio nela: numa organização maior, o que teve atividade recente
 * ficava de fora e o bloco sumia sem aviso.
 */

const ORG = "40880000-0000-4000-8000-000000000011";
const OUTRA_ORG = "40880000-0000-4000-8000-000000000012";
const PIPELINE = "40880000-4444-4000-8000-000000000011";
const ETAPA = "40880000-5555-4000-8000-000000000011";
const LEAD_RECENTE = "40880000-6666-4000-8000-000000000011";
const AGORA = new Date("2026-10-20T00:00:00.000Z");

const cliente = new pg.Client({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
});

const porta: Db = {
  async query<T>(sql: string, parametros: readonly unknown[] = []): Promise<T[]> {
    return (await cliente.query(sql, parametros as unknown[])).rows as T[];
  },
  async queryOne<T>(sql: string, parametros: readonly unknown[] = []): Promise<T | null> {
    return ((await cliente.query(sql, parametros as unknown[])).rows[0] as T | undefined) ?? null;
  },
};

beforeAll(async () => {
  await cliente.connect();
  await cliente.query(
    `insert into organizations (id, slug, legal_name, display_name, locale)
     values ($1, 'leitura-um-negocio', 'Leitura Um', 'Leitura Um', 'pt-BR'),
            ($2, 'leitura-um-negocio-outra', 'Leitura Outra', 'Leitura Outra', 'pt-BR')`,
    [ORG, OUTRA_ORG],
  );
  await cliente.query(
    `insert into crm_pipelines (id, organization_id, name, slug)
     values ($1, $2, 'Funil Um', 'funil-um-negocio')`,
    [PIPELINE, ORG],
  );
  await cliente.query(
    `insert into crm_stages (id, organization_id, pipeline_id, name, slug, position)
     values ($1, $2, $3, 'Novo', 'novo-um-negocio', 1000)`,
    [ETAPA, ORG, PIPELINE],
  );
  const contato = await cliente.query<{ id: string }>(
    `insert into contacts (organization_id, display_name) values ($1, 'Contato Um') returning id`,
    [ORG],
  );
  // 200 negócios parados há mais tempo, que enchem a lista inteira…
  await cliente.query(
    `insert into crm_leads (organization_id, pipeline_id, stage_id, contact_id, title, status, last_activity_at)
     select $1, $2, $3, $4, 'Parado ' || i, 'open', '2026-09-01T00:00:00Z'::timestamptz + i * interval '1 minute'
       from generate_series(1, 200) i`,
    [ORG, PIPELINE, ETAPA, contato.rows[0]!.id],
  );
  // …e o que está sendo trabalhado agora.
  await cliente.query(
    `insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status, last_activity_at)
     values ($1, $2, $3, $4, $5, 'Recente', 'open', '2026-10-19T23:00:00Z')`,
    [LEAD_RECENTE, ORG, PIPELINE, ETAPA, contato.rows[0]!.id],
  );
});

afterAll(async () => {
  await cliente.end();
});

describe("leitura comercial de um negócio só", () => {
  it("a lista de 200 deixa o negócio recente de fora (o motivo do filtro)", async () => {
    const lista = await carregaLeiturasComerciais(porta, {
      organizationId: ORG,
      limite: 200,
      agora: AGORA,
    });
    expect(lista).toHaveLength(200);
    expect(lista.map((l) => l.lead_id)).not.toContain(LEAD_RECENTE);
  });

  it("⭐ com leadId a leitura dele vem, e só ela", async () => {
    const leituras = await carregaLeiturasComerciais(porta, {
      organizationId: ORG,
      agora: AGORA,
      leadId: LEAD_RECENTE,
    });
    expect(leituras.map((l) => l.lead_id)).toEqual([LEAD_RECENTE]);
  });

  it("o leadId de outra organização não devolve nada", async () => {
    const leituras = await carregaLeiturasComerciais(porta, {
      organizationId: OUTRA_ORG,
      agora: AGORA,
      leadId: LEAD_RECENTE,
    });
    expect(leituras).toEqual([]);
  });

  it("negócio de contato pessoal fica fora da lista e da leitura por leadId", async () => {
    const contato = await cliente.query<{ id: string }>(
      `insert into contacts (organization_id, display_name) values ($1, 'Contato Dois') returning id`,
      [ORG],
    );
    // O mais parado de todos: sem o recorte, seria o primeiro da lista.
    const lead = await cliente.query<{ id: string }>(
      `insert into crm_leads (organization_id, pipeline_id, stage_id, contact_id, title, status, last_activity_at)
       values ($1, $2, $3, $4, 'Mais parado', 'open', '2026-08-01T00:00:00Z') returning id`,
      [ORG, PIPELINE, ETAPA, contato.rows[0]!.id],
    );
    const leadId = lead.rows[0]!.id;
    const ler = async (filtro: { leadId?: string }) =>
      (
        await carregaLeiturasComerciais(porta, {
          organizationId: ORG,
          limite: 200,
          agora: AGORA,
          ...filtro,
        })
      ).map((l) => l.lead_id);

    expect(await ler({})).toContain(leadId);
    expect(await ler({ leadId })).toEqual([leadId]);

    await cliente.query("update contacts set is_personal = true where id = $1", [
      contato.rows[0]!.id,
    ]);

    const lista = await ler({});
    expect(lista).toHaveLength(200);
    expect(lista).not.toContain(leadId);
    expect(await ler({ leadId })).toEqual([]);
  });
});
