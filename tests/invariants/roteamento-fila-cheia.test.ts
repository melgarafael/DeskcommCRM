/**
 * FILA DE ROTEAMENTO MAIOR QUE A RODADA — invariante de banco, worker REAL.
 *
 * `lib/routing/fila-da-rodada.test.ts` prova a escolha sobre um `event_log` em
 * memória, por vários minutos. Aqui a prova é a do Postgres: as três ordens
 * (inclusive `next_attempt_at` com nulos primeiro) saem do banco, e a conversa
 * nova termina com dono pela RPC canônica.
 *
 * Seis pedidos antigos, lote de três: pela ordem de chegada, a conversa nova só
 * seria lida na terceira rodada.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Pool } from "pg";

import { runRoutingWorker } from "@/lib/routing/worker";
import { createAdminClient } from "@/lib/supabase/admin";

import { routingPgSupabase } from "../support/routing-pg-supabase";
import { GOV_AGENT_A as ana, GOV_ORG as org, GOV_SESSION as channel, seedGov } from "./gov-helpers";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 5,
});
const query = (text: string, args: unknown[] = []) => pool.query(text, args);

const ANTIGAS = 6;
const contato = (n: number) => `dddddddd-3333-4000-8000-0000000007${String(n).padStart(2, "0")}`;
const conversa = (n: number) => `dddddddd-4444-4000-8000-0000000007${String(n).padStart(2, "0")}`;
const NOVA = 99;

beforeAll(async () => {
  seedGov();
  await query(
    `update organizations set settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{routing}','{"mode":"round_robin"}') where id=$1`,
    [org],
  );
  await query("delete from channel_routing_policies where organization_id=$1", [org]);
  await query(
    `insert into attendant_availability(organization_id,user_id,is_available,capacity,schedule)
       values($1,$2,true,4,'{}') on conflict(organization_id,user_id) do update set is_available=true,capacity=4,schedule='{}'`,
    [org, ana],
  );
  // As antigas são de fornecedor: fecham sem dono, e a capacidade não entra na conta.
  for (const n of [...Array(ANTIGAS).keys(), NOVA]) {
    await query("insert into contacts(id,organization_id,display_name,contact_type) values($1,$2,$3,$4)", [
      contato(n),
      org,
      `Fila cheia ${n}`,
      n === NOVA ? "cliente" : "fornecedor",
    ]);
    await query(
      "insert into conversations(id,organization_id,contact_id,channel_session_id,status) values($1,$2,$3,$4,'open')",
      [conversa(n), org, contato(n), channel],
    );
  }
  // O preparo enfileira por gatilho; a fila medida é só a que se pede abaixo.
  await query("delete from event_log where event_type='conversation.routing_requested'");
  for (let n = 0; n < ANTIGAS; n += 1) {
    await query("select public.fn_request_channel_routing($1,$2)", [org, conversa(n)]);
  }
  await query(
    `update event_log set created_at=now()-interval '1 day', next_attempt_at=now()-interval '1 hour'
      where organization_id=$1 and event_type='conversation.routing_requested'`,
    [org],
  );
  await query("select public.fn_request_channel_routing($1,$2)", [org, conversa(NOVA)]);
});
afterAll(() => pool.end());

it("com a fila maior que o lote, a conversa nova ganha dono na primeira rodada", async () => {
  const adapter = routingPgSupabase(pool);
  vi.mocked(createAdminClient).mockReturnValue(adapter.client as never);

  // Um segundo à frente: o `now()` do Postgres tem microssegundos, o do Node não.
  const resumo = await runRoutingWorker({ now: new Date(Date.now() + 1000), batchSize: 3 });

  expect(adapter.errors).toEqual([]);
  expect(resumo.errors).toEqual([]);
  expect(resumo).toMatchObject({ batch_size: 3, queue_saturated: true, time_budget_exhausted: false });
  // As outras vagas continuam sendo das antigas.
  expect(resumo.outcomes).toMatchObject({ assigned: 1, skipped_contato_fornecedor: 2 });
  const { rows } = await query(
    "select assigned_to_user_id from conversations where organization_id=$1 and id=$2",
    [org, conversa(NOVA)],
  );
  expect(rows[0]?.assigned_to_user_id).toBe(ana);
});
