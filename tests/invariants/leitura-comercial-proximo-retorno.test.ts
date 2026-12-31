import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Db } from "@/lib/db";
import { carregaLeiturasComerciais } from "@/lib/leads/leitura-comercial";

/**
 * O `proximo_retorno` DA LEITURA COMERCIAL ORDENA POR DATA, NÃO POR TEXTO
 * (#4088) — medido contra Postgres de verdade (`pnpm test:db`).
 *
 * ─── O defeito ───────────────────────────────────────────────────────────────
 * A CTE selecionava `em::text as em` e o `SELECT DISTINCT ON (contact_id)`
 * ordenava por `contact_id, em asc`. No Postgres, o nome no ORDER BY resolve
 * para a coluna de SAÍDA (o alias `em`), que é TEXTO — então o "primeiro"
 * retorno era o primeiro na ordem lexicográfica da data renderizada, não na
 * ordem cronológica.
 *
 * Em UTC os dois coincidem (e por isso o defeito passa despercebido). Num fuso
 * com horário de verão, não: em `Europe/Lisbon` o fim do horário de verão de
 * 2026-10-25 repete 01:30 em dois offsets:
 *
 *   A = 2026-10-25 00:30 UTC → texto "2026-10-25 01:30:00+01" (mais CEDO)
 *   B = 2026-10-25 01:30 UTC → texto "2026-10-25 01:30:00+00" (mais TARDE)
 *
 * O texto de B é menor que o de A (`+00` < `+01`), então o `DISTINCT ON` antigo
 * escolhia B. Com `em` em timestamptz no DISTINCT e o cast só na saída, a ordem
 * é cronológica e o retorno escolhido é A.
 */

const PORTA_TESTE = Number(process.env.TEST_DB_PORT ?? 54329);

const ORG = "40880000-0000-4000-8000-000000000001";
const CONTATO = "40880000-3333-4000-8000-000000000001";
const PIPELINE = "40880000-4444-4000-8000-000000000001";
const ETAPA = "40880000-5555-4000-8000-000000000001";
const LEAD = "40880000-6666-4000-8000-000000000001";
const JOB_CEDO = "40880000-7777-4000-8000-000000000001";
const JOB_TARDE = "40880000-7777-4000-8000-000000000002";

const AGORA = new Date("2026-10-20T00:00:00.000Z");
const RETORNO_CEDO = "2026-10-25 00:30:00+00";
const RETORNO_TARDE = "2026-10-25 01:30:00+00";
const TEXTO_EM_LISBOA_DO_CEDO = "2026-10-25 01:30:00+01";

const cliente = new pg.Client({
  host: "127.0.0.1",
  port: PORTA_TESTE,
  user: "postgres",
  password: "postgres",
  database: "postgres",
});

/** A porta que o produto usa, ligada no MESMO cliente — e no fuso de Lisboa. */
const porta: Db = {
  async query<T>(sql: string, parametros: readonly unknown[] = []): Promise<T[]> {
    const r = await cliente.query(sql, parametros as unknown[]);
    return r.rows as T[];
  },
  async queryOne<T>(sql: string, parametros: readonly unknown[] = []): Promise<T | null> {
    const r = await cliente.query(sql, parametros as unknown[]);
    if (r.rows.length > 1) {
      throw new Error(`queryOne devolveu ${r.rows.length} linhas — o SQL precisa de limit 1`);
    }
    return (r.rows[0] as T | undefined) ?? null;
  },
};

beforeAll(async () => {
  await cliente.connect();
  // O fuso em que a ordem lexicográfica de `em::text` diverge da cronológica.
  await cliente.query("set time zone 'Europe/Lisbon'");

  await cliente.query(
    `insert into organizations (id, slug, legal_name, display_name, locale)
     values ($1, 'leitura-comercial-ordem', 'Leitura Ordem', 'Leitura Ordem', 'pt-BR')`,
    [ORG],
  );
  await cliente.query(
    `insert into contacts (id, organization_id, display_name)
     values ($1, $2, 'Contato da Ordem')`,
    [CONTATO, ORG],
  );
  await cliente.query(
    `insert into crm_pipelines (id, organization_id, name, slug)
     values ($1, $2, 'Funil da Ordem', 'funil-ordem')`,
    [PIPELINE, ORG],
  );
  await cliente.query(
    `insert into crm_stages (id, organization_id, pipeline_id, name, slug, position)
     values ($1, $2, $3, 'Novo', 'novo-ordem', 1000)`,
    [ETAPA, ORG, PIPELINE],
  );
  await cliente.query(
    `insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status, last_activity_at)
     values ($1, $2, $3, $4, $5, 'Negócio da Ordem', 'open', $6)`,
    [LEAD, ORG, PIPELINE, ETAPA, CONTATO, "2026-10-19T12:00:00Z"],
  );
  await cliente.query(
    `insert into cron_jobs (id, organization_id, contact_id, kind, next_run_at, enabled)
     values ($1, $2, $3, 'at', $4::timestamptz, true),
            ($5, $2, $3, 'at', $6::timestamptz, true)`,
    [JOB_CEDO, ORG, CONTATO, RETORNO_CEDO, JOB_TARDE, RETORNO_TARDE],
  );
});

afterAll(async () => {
  await cliente.end();
});

describe("proximo_retorno — o distinct on escolhe o retorno mais CEDO pela DATA", () => {
  it("⭐ em Europe/Lisbon (fim do horário de verão), o retorno é o 00:30 UTC, não o 01:30 UTC", async () => {
    const leituras = await carregaLeiturasComerciais(porta, {
      organizationId: ORG,
      agora: AGORA,
      idioma: "pt-BR",
    });

    expect(leituras).toHaveLength(1);
    expect(leituras[0]!.retorno_agendado_em).toBe(TEXTO_EM_LISBOA_DO_CEDO);
  });
});
