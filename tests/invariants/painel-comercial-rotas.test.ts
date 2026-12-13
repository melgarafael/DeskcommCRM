/**
 * AS PORTAS DAS ROTAS DO PAINEL COMERCIAL, contra o Postgres do harness.
 *
 *  - capacidade desligada → 404 nas três rotas (a rota "não existe");
 *  - PUT com funil de outra organização → 422 (fronteira de confiança);
 *  - papel abaixo do `papel_minimo` → 403; zerar ciclo por atendente → 403;
 *  - atribuir pela roleta num lead que já tem corretor → 409; a via manual
 *    continua e não conta ponto;
 *  - o nascimento do lead conta como entrada na etapa inicial (`lerBase`).
 *
 * Dublês só da sessão (`requireRole`, suporte), do audit e da leitura de
 * capacidades (que vai pelo cliente do Supabase): esta última usa a régua de
 * verdade (`capacidadesLigadas`) sobre o `settings` lido do banco. O resto —
 * configuração, roleta, funis, gravação — é o código de verdade no pool do harness.
 *
 * Roda só no CI e em `pnpm test:db` (precisa de Postgres).
 */
import { randomUUID } from "node:crypto";

import pg from "pg";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type * as Capacidades from "@/lib/organizacao/capacidades";

const sessao = vi.hoisted(() => ({ org: "", papel: "manager" }));

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: async () => null,
  readSupportContext: async () => null,
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "00000000-0000-4000-8000-0000000000aa", idioma: "pt-BR" },
    org: { orgId: sessao.org, role: sessao.papel },
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => pool }));
vi.mock("@/lib/organizacao/capacidades", async (original) => {
  const real = await original<typeof Capacidades>();
  return {
    ...real,
    capacidadesDaOrganizacao: async (_db: unknown, org: string) => {
      const { rows } = await pool.query("select settings from organizations where id = $1", [org]);
      return real.capacidadesLigadas(rows[0]?.settings, []);
    },
  };
});

import { PUT as salvarConfig } from "@/app/api/v1/painel-comercial/config/route";
import { GET as filaDoLead } from "@/app/api/v1/painel-comercial/roleta/lead/[id]/route";
import { POST as roleta } from "@/app/api/v1/painel-comercial/roleta/route";
import { criarPorta } from "@/lib/db";
import { lerBase } from "@/lib/painel-comercial/leitura";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
afterAll(() => pool.end());

interface Org {
  org: string;
  pipeline: string;
  etapas: string[];
  leads: string[];
}

async function organizacao(painel: Record<string, unknown> | null): Promise<Org> {
  const org = randomUUID();
  const pipeline = randomUUID();
  const etapas = [randomUUID(), randomUUID()];
  const leads = [randomUUID(), randomUUID()];
  const settings = painel
    ? {
        painel_comercial: {
          ...painel,
          filas: [
            {
              id: "fila-a",
              nome: "Fila A",
              empreendimentos: [{ pipeline_id: pipeline }],
              ciclo_desde: "2026-01-01T00:00:00.000Z",
              membros: [
                { id: "p1", nome: "Corretor 1", ordem: 0 },
                { id: "p2", nome: "Corretor 2", ordem: 1 },
              ],
            },
          ],
        },
      }
    : {};
  await pool.query(
    "insert into organizations(id,slug,legal_name,display_name,settings) values($1::uuid,$1::text,'Painel','Painel',$2::jsonb)",
    [org, JSON.stringify(settings)],
  );
  await pool.query("insert into crm_pipelines(id,organization_id,name,slug) values($1::uuid,$2,'Funil',$1::text)", [
    pipeline,
    org,
  ]);
  for (const [i, etapa] of etapas.entries()) {
    await pool.query(
      "insert into crm_stages(id,organization_id,pipeline_id,name,slug,position) values($1,$2,$3,$4,$4,$5)",
      [etapa, org, pipeline, `etapa-${i}`, i + 1],
    );
  }
  for (const lead of leads) {
    await pool.query(
      "insert into crm_leads(id,organization_id,pipeline_id,stage_id,title) values($1,$2,$3,$4,'Negócio')",
      [lead, org, pipeline, etapas[0]],
    );
  }
  return { org, pipeline, etapas, leads };
}

const json = (corpo: unknown) =>
  new NextRequest("http://local/api", {
    method: "POST",
    body: JSON.stringify(corpo),
    headers: { "content-type": "application/json" },
  });
const put = (corpo: unknown) =>
  new NextRequest("http://local/api", {
    method: "PUT",
    body: JSON.stringify(corpo),
    headers: { "content-type": "application/json" },
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const como = (org: string, papel: string) => {
  sessao.org = org;
  sessao.papel = papel;
};

let desligada: Org;
let ligada: Org;
let paraAgente: Org;
let outra: Org;

beforeAll(async () => {
  desligada = await organizacao(null);
  ligada = await organizacao({ enabled: true });
  paraAgente = await organizacao({ enabled: true, papel_minimo: "agent" });
  outra = await organizacao({ enabled: true });
});

describe("capacidade desligada: as três rotas respondem 404", () => {
  it("GET da fila do lead, POST da roleta e PUT da configuração", async () => {
    como(desligada.org, "admin");
    expect((await filaDoLead(new NextRequest("http://local/api"), ctx(desligada.leads[0]!))).status).toBe(404);
    expect((await roleta(json({ acao: "atribuir", fila_id: "fila-a", lead_id: desligada.leads[0] }))).status).toBe(404);
    expect((await salvarConfig(put({ filas: [] }))).status).toBe(404);
  });
});

describe("as portas por papel e por organização", () => {
  it("PUT com funil de outra organização → 422, e nada é gravado", async () => {
    como(ligada.org, "manager");
    const antes = (await pool.query("select settings from organizations where id=$1", [ligada.org])).rows[0].settings;
    const r = await salvarConfig(
      put({ filas: [{ id: "x", nome: "X", empreendimentos: [{ pipeline_id: outra.pipeline }] }] }),
    );
    expect(r.status).toBe(422);
    const depois = (await pool.query("select settings from organizations where id=$1", [ligada.org])).rows[0].settings;
    expect(depois).toEqual(antes);
  });

  it("atendente abaixo do papel mínimo (padrão gestor) → 403", async () => {
    como(ligada.org, "agent");
    expect((await filaDoLead(new NextRequest("http://local/api"), ctx(ligada.leads[0]!))).status).toBe(403);
    expect((await roleta(json({ acao: "atribuir", fila_id: "fila-a", lead_id: ligada.leads[0] }))).status).toBe(403);
    expect((await salvarConfig(put({ filas: [] }))).status).toBe(403);
  });

  it("com papel mínimo atendente, o atendente usa a roleta mas não zera o ciclo (403)", async () => {
    como(paraAgente.org, "agent");
    expect((await filaDoLead(new NextRequest("http://local/api"), ctx(paraAgente.leads[0]!))).status).toBe(200);
    expect((await roleta(json({ acao: "zerar_ciclo", fila_id: "fila-a" }))).status).toBe(403);
  });
});

describe("reatribuição", () => {
  it("atribuir pela roleta num lead que já tem corretor → 409; manual passa e não conta ponto", async () => {
    como(ligada.org, "manager");
    const [lead] = ligada.leads;
    const primeira = await roleta(json({ acao: "atribuir", fila_id: "fila-a", lead_id: lead }));
    expect(primeira.status).toBe(200);

    const segunda = await roleta(json({ acao: "atribuir", fila_id: "fila-a", lead_id: lead }));
    expect(segunda.status).toBe(409);
    expect(JSON.stringify(await segunda.json())).toContain("ja_tem_corretor");

    const manual = await roleta(
      json({ acao: "manual", fila_id: "fila-a", lead_id: lead, corretor_id: "p2", motivo: "pedido do cliente" }),
    );
    expect(manual.status).toBe(200);

    const { rows } = await pool.query(
      `select payload->>'tipo' as tipo from crm_lead_activities
        where organization_id=$1 and lead_id=$2 and type='commercial_roulette' order by performed_at`,
      [ligada.org, lead],
    );
    expect(rows.map((r) => r.tipo)).toEqual(["roleta", "manual"]);
    const campos = (await pool.query("select custom_fields from crm_leads where id=$1", [lead])).rows[0].custom_fields;
    expect(campos.corretor_nome).toBe("Corretor 2");
  });
});

describe("entrada em etapa", () => {
  it("o nascimento do lead conta como entrada na etapa inicial (a de origem da primeira mudança)", async () => {
    const [, lead] = ligada.leads;
    const [inicial, segunda] = ligada.etapas;
    await pool.query("update crm_leads set stage_id=$1 where id=$2", [segunda, lead]);
    await pool.query(
      `insert into crm_lead_activities (organization_id, lead_id, type, source_module, actor_kind, payload, performed_at)
       values ($1, $2, 'stage_changed', 'teste', 'system', $3::jsonb, now())`,
      [ligada.org, lead, JSON.stringify({ from_stage_id: inicial, to_stage_id: segunda })],
    );
    const agora = Date.now();
    const base = await lerBase(criarPorta(pool), ligada.org, {
      inicio: new Date(agora - 3_600_000),
      fim: new Date(agora + 3_600_000),
    });
    const doLead = [...new Set(base.entradas.filter((e) => e.lead_id === lead).map((e) => e.stage_id))].sort();
    expect(doLead).toEqual([inicial, segunda].sort());
  });
});
