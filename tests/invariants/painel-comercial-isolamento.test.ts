/**
 * O painel comercial NÃO atravessa organização.
 *
 * As leituras do painel usam o pool do servidor (não passam pela RLS), então o
 * isolamento é o filtro por `organization_id` em cada consulta. Este teste
 * semeia duas organizações num Postgres real e prova que:
 *  - as ligações de uma não aparecem na outra (nem com a mesma campanha);
 *  - a roleta de uma não alcança negócio da outra (lead_inexistente, nada gravado);
 *  - a chave do link público (TV) de uma só acha ela, a troca e a revogação valem na hora,
 *    e gravar o link não apaga a configuração do painel.
 *
 * Roda só no CI e em `pnpm test:db` (precisa de Postgres).
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { criarPorta } from "@/lib/db";
import { consultarLigacoes, EVENTO_DE_LIGACAO } from "@/lib/painel-comercial/ligacoes";
import { novoLinkPublico } from "@/lib/painel-comercial/link-publico";
import { gravarLinkPublico, organizacaoPelaChave } from "@/lib/painel-comercial/link-publico-servidor";
import { executarAcaoDaRoleta } from "@/lib/painel-comercial/roleta-servidor";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 5,
});
afterAll(() => pool.end());

const CAMPANHA = 348218;

async function organizacao(nome: string) {
  const org = randomUUID();
  const pipeline = randomUUID();
  const stage = randomUUID();
  const lead = randomUUID();
  const fila = {
    id: "fila-a",
    nome: "Fila",
    empreendimentos: [{ pipeline_id: pipeline }],
    membros: [{ id: "p1", nome: "Corretor 1", ordem: 0 }],
  };
  await pool.query(
    "insert into organizations(id,slug,legal_name,display_name,settings) values($1::uuid,$1::text,$2,$2,$3::jsonb)",
    [org, nome, JSON.stringify({ painel_comercial: { filas: [fila] } })],
  );
  await pool.query("insert into crm_pipelines(id,organization_id,name,slug) values($1::uuid,$2,'Funil',$1::text)", [
    pipeline,
    org,
  ]);
  await pool.query(
    "insert into crm_stages(id,organization_id,pipeline_id,name,slug,position) values($1,$2,$3,'Entrada','entrada',1)",
    [stage, org, pipeline],
  );
  await pool.query(
    "insert into crm_leads(id,organization_id,pipeline_id,stage_id,title) values($1,$2,$3,$4,'Negócio')",
    [lead, org, pipeline, stage],
  );
  return { org, lead };
}

async function ligacao(org: string, agente: string | null) {
  const payload = {
    "call-history-was-created": {
      callHistory: {
        campaign: { id: CAMPANHA, name: "Campanha" },
        // Sem agente, o 3C manda { id: 0, name: null } (caixa postal/URA no discador).
        agent: agente === null ? { id: 0, name: null } : { name: agente },
        speaking_time: 60,
        call_date: "2026-12-10T13:00:00Z",
        qualification: { name: "Conectou" },
        mailing_data: { identifier: `id-${randomUUID()}` },
      },
    },
  };
  await pool.query(
    `insert into public.webhook_events_log (organization_id, provider, raw_body, payload_parsed, event_type, status, received_at)
     values ($1, 'generic', '{}', $2::jsonb, $3, 'received', '2026-12-10T13:00:05Z')`,
    [org, JSON.stringify(payload), EVENTO_DE_LIGACAO],
  );
}

let a: { org: string; lead: string };
let b: { org: string; lead: string };

beforeAll(async () => {
  a = await organizacao("Painel A");
  b = await organizacao("Painel B");
  await ligacao(a.org, "SDR A");
  await ligacao(b.org, "SDR B");
  await ligacao(b.org, "SDR B");
});

it("as ligações de uma organização não aparecem na outra", async () => {
  const janela = { inicio: new Date("2026-12-10T00:00:00Z"), fim: new Date("2026-12-11T00:00:00Z") };
  const db = criarPorta(pool);
  const daA = await consultarLigacoes(db, a.org, [CAMPANHA], janela, "America/Sao_Paulo");
  const daB = await consultarLigacoes(db, b.org, [CAMPANHA], janela, "America/Sao_Paulo");
  expect(daA.tentativas).toBe(1);
  expect(daA.por_agente.map((x) => x.agente)).toEqual(["SDR A"]);
  expect(daB.tentativas).toBe(2);
  // Campanha fora da lista configurada: nada, mesmo na própria organização.
  expect((await consultarLigacoes(db, a.org, [1], janela, "America/Sao_Paulo")).tentativas).toBe(0);
});

it("a roleta de uma organização não alcança negócio da outra", async () => {
  await expect(
    executarAcaoDaRoleta(pool, {
      organizationId: a.org,
      actorUserId: randomUUID(),
      agora: new Date(),
      acao: "atribuir",
      fila_id: "fila-a",
      lead_id: b.lead,
    }),
  ).rejects.toMatchObject({ codigo: "lead_inexistente" });

  const lead = (await pool.query("select custom_fields from crm_leads where id=$1", [b.lead])).rows[0];
  expect(lead.custom_fields?.corretor_nome).toBeUndefined();
  const atividades = await pool.query(
    "select count(*)::int n from crm_lead_activities where lead_id=$1 and type='commercial_roulette'",
    [b.lead],
  );
  expect(atividades.rows[0].n).toBe(0);
});

it("fala sem agente (agent { id: 0, name: null }) não vira conversa da SDR", async () => {
  const c = await organizacao("Painel C");
  await ligacao(c.org, "SDR C");
  await ligacao(c.org, null);
  const janela = { inicio: new Date("2026-12-10T00:00:00Z"), fim: new Date("2026-12-11T00:00:00Z") };
  const r = await consultarLigacoes(criarPorta(pool), c.org, [CAMPANHA], janela, "America/Sao_Paulo");
  expect(r.tentativas).toBe(2);
  expect(r.conversas).toBe(1);
  expect(r.por_agente.map((x) => x.agente)).toEqual(["SDR C"]);
});

it("o link público acha só a própria organização; trocar e revogar valem na hora", async () => {
  const db = criarPorta(pool);
  const primeiro = novoLinkPublico(null, new Date());
  await gravarLinkPublico(pool, a.org, primeiro.link);
  const deB = novoLinkPublico(null, new Date());
  await gravarLinkPublico(pool, b.org, deB.link);

  expect((await organizacaoPelaChave(db, primeiro.chave))?.organizationId).toBe(a.org);
  expect((await organizacaoPelaChave(db, deB.chave))?.organizationId).toBe(b.org);
  // Gravar o link não apaga a configuração do painel (as filas semeadas continuam).
  expect((await organizacaoPelaChave(db, primeiro.chave))?.config.filas.map((f) => f.id)).toEqual(["fila-a"]);
  const { rows } = await pool.query("select settings from organizations where id = $1", [a.org]);
  expect(JSON.stringify(rows[0].settings)).not.toContain(primeiro.chave);

  const segundo = novoLinkPublico(null, new Date());
  expect(await gravarLinkPublico(pool, a.org, segundo.link)).toEqual({ havia: true });
  expect(await organizacaoPelaChave(db, primeiro.chave)).toBeNull();
  expect((await organizacaoPelaChave(db, segundo.chave))?.organizationId).toBe(a.org);

  expect(await gravarLinkPublico(pool, a.org, null)).toEqual({ havia: true });
  expect(await organizacaoPelaChave(db, segundo.chave)).toBeNull();
  expect(await gravarLinkPublico(pool, a.org, null)).toEqual({ havia: false });
  const depois = await pool.query("select settings from organizations where id = $1", [a.org]);
  expect(depois.rows[0].settings.painel_comercial.filas).toHaveLength(1);
  // A da B segue de pé.
  expect((await organizacaoPelaChave(db, deB.chave))?.organizationId).toBe(b.org);
});
