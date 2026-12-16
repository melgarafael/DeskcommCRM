import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";

import { createSupabaseAdminClient } from "@/lib/followup/engine";
import { createPgAdminClient } from "@/lib/followup/turn-bridge";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * A NOTA DE CHANCE DE COMPRA CHEGA AO MOTOR PELOS DOIS ADAPTADORES (#5410).
 *
 * A condição «Nota de chance de compra» / «Faixa da nota de compra» é pura
 * (`condicao-por-nota.ts`) e responde `false` para lead sem nota. Isso torna
 * silencioso o defeito de um adaptador que não entrega o número: a regra nunca
 * erra, só nunca dispara. Foram dois, medidos no head do PR:
 *
 * 1. `createSupabaseAdminClient` (cron, entrada, relógio) não lia
 *    `crm_lead_scores` — a nota chegava `undefined`;
 * 2. `createPgAdminClient` (agent-worker) lia `numeric(5,2)` pelo `pg`, que sem
 *    parser do OID 1700 devolve "72.50" como texto — e `normalizarNota` só
 *    aceita número.
 *
 * Por isso o teste lê pelos adaptadores, com a nota gravada no banco, e não
 * injeta fatos no avaliador.
 */

if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 4,
});

afterAll(async () => {
  await pool.end();
});

async function seedLead(nota: { valor: number; faixa: "frio" | "morno" | "quente" } | null) {
  const org = randomUUID();
  const marca = `${Date.now()}${Math.floor(Math.random() * 10_000)}`;
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1, $2, $3, $4)`,
    [org, `nota-5410-${org.slice(0, 8)}`, `Nota 5410 ${marca}`, `Nota 5410 ${marca}`],
  );
  const { rows: contato } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, display_name) values ($1, 'Lead com nota') returning id`,
    [org],
  );
  const { rows: funil } = await pool.query<{ id: string }>(
    `insert into crm_pipelines (organization_id, name, slug) values ($1, 'Vendas', $2) returning id`,
    [org, `vendas-${marca}`.slice(0, 40)],
  );
  const { rows: etapa } = await pool.query<{ id: string }>(
    `insert into crm_stages (organization_id, pipeline_id, name, slug, position) values ($1, $2, 'Novo', $3, 1000) returning id`,
    [org, funil[0]!.id, `novo-${marca}`.slice(0, 40)],
  );
  const { rows: negocio } = await pool.query<{ id: string }>(
    `insert into crm_leads (organization_id, pipeline_id, stage_id, contact_id, title, source)
     values ($1, $2, $3, $4, 'Negócio com nota', 'prospecting') returning id`,
    [org, funil[0]!.id, etapa[0]!.id, contato[0]!.id],
  );
  if (nota) {
    await pool.query(
      `insert into crm_lead_scores
         (lead_id, organization_id, ai_probability, ai_probability_band, ai_probability_reason, ai_probability_evidence, ai_probability_at)
       values ($1, $2, $3, $4, 'Respondeu rápido', $5::jsonb, now())`,
      [
        negocio[0]!.id,
        org,
        nota.valor,
        nota.faixa,
        JSON.stringify({
          factors: [{ pontos: 20, frase: "Respondeu rápido", ancora: { kind: "message", id: randomUUID() } }],
        }),
      ],
    );
  }
  return { org, contactId: contato[0]!.id, pipelineId: funil[0]!.id };
}

describe("#5410 — a nota de chance de compra chega ao motor pelos dois adaptadores", () => {
  it("nota gravada → número e faixa legíveis no adaptador REST e no pg", async () => {
    const f = await seedLead({ valor: 72.5, faixa: "quente" });

    const pelaREST = await createSupabaseAdminClient(pgComoSupabase(pool)).loadLeadFacts(
      f.org,
      f.contactId,
      f.pipelineId,
    );
    const peloPg = await createPgAdminClient(pool).loadLeadFacts(f.org, f.contactId);

    for (const fatos of [pelaREST, peloPg]) {
      expect(fatos.ai_probability).toBe(72.5);
      expect(fatos.ai_probability_band).toBe("quente");
    }
  });

  it("lead sem linha de nota → os dois adaptadores devolvem null, sem quebrar", async () => {
    const f = await seedLead(null);

    const pelaREST = await createSupabaseAdminClient(pgComoSupabase(pool)).loadLeadFacts(
      f.org,
      f.contactId,
      f.pipelineId,
    );
    const peloPg = await createPgAdminClient(pool).loadLeadFacts(f.org, f.contactId);

    for (const fatos of [pelaREST, peloPg]) {
      expect(fatos.ai_probability).toBeNull();
      expect(fatos.ai_probability_band).toBeNull();
    }
  });
});
