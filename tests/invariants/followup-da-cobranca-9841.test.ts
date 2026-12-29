/**
 * O FOLLOW-UP DA COBRANÇA (migration 9841) contra o Postgres real: a cobrança
 * enviada abre, o pagamento fecha. O que só o banco prova: o evento chega com a
 * origem do atendimento, a inscrição guarda de qual cobrança nasceu, a dormente é
 * alcançada e o pago de uma cobrança não encerra o fluxo aberto por outra.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { aplicaGatilhoDePagamento } from "@/lib/followup/gatilho-pagamento";
import { pagamentoDoContato, pagamentoDoContatoPg } from "@/lib/pagamentos/variaveis";

import { pgComoSupabase } from "../pg-como-supabase";
import { isolarFixtureDeFollowup } from "./followup-isolamento";
import { criarOrigemDeFollowup } from "./followup-service-origin";

vi.mock("@/lib/instalacao/modulos", async (original) => ({ ...(await original<object>()), moduloLigado: async () => true }));

if (!process.env.TEST_DB_CONTAINER) throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
const pool = new pg.Pool({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`, max: 4 });
const admin = pgComoSupabase(pool);

let org = "";
let contato = "";
let conversa = "";
let fluxo = "";

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await isolarFixtureDeFollowup(pool);
  org = randomUUID();
  await pool.query(`insert into organizations (id, slug, legal_name, display_name) values ($1::uuid, $2, 'Org 9841', 'Org 9841')`, [org, `org-9841-${org.slice(0, 8)}`]);
  contato = (await pool.query(`insert into contacts (organization_id, display_name) values ($1, 'Contato') returning id`, [org])).rows[0].id;
  conversa = (await criarOrigemDeFollowup(pool, org, contato)).conversation_id;
  fluxo = (await pool.query(`insert into followup_flow_pointers (organization_id, name, status, trigger_config) values ($1, 'Cobrança 9841', 'draft', '{"kind":"payment_link_sent","cancel_on_reply":true}') returning id`, [org])).rows[0].id;
  const grafo = {
    nodes: [
      { id: "t1", type: "trigger", label: "Início", position: { x: 0, y: 0 }, config: {} },
      { id: "e1", type: "end", label: "Fim", position: { x: 0, y: 0 }, config: { outcome: "exhausted" } },
    ],
    edges: [{ id: "t1-e1", source: "t1", target: "e1", priority: 0, condition: { type: "always" } }],
  };
  const versao = (await pool.query(`insert into followup_flow_versions (organization_id, pointer_id, version_number, graph) values ($1, $2, 1, $3) returning id`, [org, fluxo, JSON.stringify(grafo)])).rows[0].id;
  await pool.query(`update followup_flow_pointers set active_version_id = $2, status = 'active' where id = $1`, [fluxo, versao]);
});

/** Só cobrança com conta abre fluxo: sem ela ninguém avisa que o cliente pagou. */
async function cobranca(comConta = true): Promise<string> {
  const conta = randomUUID();
  if (comConta) {
    await pool.query(
      `insert into organization_payment_gateways (id, organization_id, webhook_locator, provider, mode, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, is_active)
       values ($1::uuid, $2, $1::text, 'asaas', 'teste', decode('01','hex'), decode('02','hex'), decode('03','hex'), '1111', false)`,
      [conta, org],
    );
  }
  const { rows } = await pool.query(
    `insert into pagamento_recebimentos (organization_id, gateway_id, conversation_id, contact_id, provedor, aviso_token_hash, valor_cents, descricao, vence_em, status, enviado_em)
     values ($1, $5, $2, $3, 'asaas', encode(sha256($4::bytea), 'hex'), 15000, 'Sinal', '2026-12-31', 'pendente', now()) returning id`,
    [org, conversa, contato, randomUUID(), comConta ? conta : null],
  );
  return rows[0].id;
}
async function evento(tipo: string, recebimento: string): Promise<EventRow> {
  const { rows } = await pool.query(`select emit_event($1, 'contact', $4::uuid, jsonb_build_object('recebimento_id', $2::text), '{}'::jsonb, $3::uuid) as id`, [tipo, recebimento, org, contato]);
  return (await pool.query(`select * from event_log where id = $1`, [rows[0].id])).rows[0] as EventRow;
}
const aplicar = async (tipo: string, recebimento: string) => aplicaGatilhoDePagamento(admin, await evento(tipo, recebimento));
const inscricoes = async () => (await pool.query(`select status, outcome, cancel_reason, recebimento_id, conversation_id from followup_enrollments where organization_id = $1`, [org])).rows;

describe("9841 — a cobrança abre e fecha o follow-up", () => {
  it("enviada abre uma inscrição só, ligada à cobrança; paga encerra como convertida", async () => {
    const c = await cobranca();
    expect(await aplicar("pagamento.link_enviado", c)).toMatchObject({ efeito: 1 });
    expect(await aplicar("pagamento.link_enviado", c)).toMatchObject({ efeito: 0 });
    expect(await inscricoes()).toMatchObject([{ status: "active", recebimento_id: c, conversation_id: conversa }]);
    expect(await aplicar("pagamento.pago", c)).toMatchObject({ efeito: 1 });
    expect(await inscricoes()).toMatchObject([{ status: "cancelled", outcome: "converted", cancel_reason: "pagamento_pago" }]);
  });

  it("alcança a dormente, e o pago de outra cobrança não encerra nada", async () => {
    const [a, b] = [await cobranca(), await cobranca()];
    await aplicar("pagamento.link_enviado", a);
    await pool.query(`update followup_enrollments set status = 'dormente' where organization_id = $1`, [org]);
    expect(await aplicar("pagamento.pago", b)).toMatchObject({ efeito: 0 });
    expect(await inscricoes()).toMatchObject([{ status: "dormente" }]);
    expect(await aplicar("pagamento.expirado", a)).toMatchObject({ efeito: 1 });
    expect(await inscricoes()).toMatchObject([{ status: "cancelled", outcome: null, cancel_reason: "pagamento_expirado" }]);
  });

  it("evento atrasado de cobrança já paga não abre", async () => {
    const c = await cobranca();
    const atrasado = await evento("pagamento.link_enviado", c);
    await pool.query(`update pagamento_recebimentos set status = 'paga', pago_em = now() where id = $1`, [c]);
    expect(await aplicaGatilhoDePagamento(admin, atrasado)).toEqual({ efeito: 0, detalhe: "cobranca_encerrada" });
    expect(await inscricoes()).toEqual([]);
  });

  it("Pix da empresa, sem conta: ninguém avisa que pagou, então não abre", async () => {
    expect(await aplicar("pagamento.link_enviado", await cobranca(false))).toEqual({ efeito: 0, detalhe: "sem_conferencia" });
    expect(await inscricoes()).toEqual([]);
  });

  it("as variáveis falam da cobrança que abriu o fluxo, nos dois caminhos", async () => {
    const c = await cobranca();
    await aplicar("pagamento.link_enviado", c);
    await pool.query(`update pagamento_recebimentos set valor_cents = 9900 where id = $1`, [await cobranca()]);
    const esperado = { valor: "R$ 150,00", vencimento: "2026-12-31", descricao: "Sinal" };
    const semEspacoDuro = (v: { valor: string } | null) => v && { ...v, valor: v.valor.replace(/\s/g, " ") };
    expect(semEspacoDuro(await pagamentoDoContatoPg(pool, org, contato))).toEqual(esperado);
    expect(semEspacoDuro(await pagamentoDoContato(admin, org, contato))).toMatchObject({ valor: "R$ 150,00", descricao: "Sinal" });
  });
});
