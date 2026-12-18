/**
 * O INTERRUPTOR DO FORNECEDOR NO RODÍZIO (#3937, o RESTO da issue) — invariante
 * de banco, worker REAL.
 *
 * ## O que faltava
 *
 * A #3942 tirou o contato `fornecedor` do rodízio, e a recusa ficou
 * INCONDICIONAL: não havia chave em `routingConfigSchema` para a organização
 * dizer o contrário. Quem trata operadora como parceira — e quer a conversa
 * dela na fila da equipe — não tinha caminho no produto, só `UPDATE` à mão.
 *
 * ## O que este arquivo prende
 *
 * A chave nova nasceu com o padrão DESLIGADO, e é isso que precisa continuar
 * verdadeiro sem ninguém pedir:
 *
 *   1. `distribuir_contato_fornecedor: true` → o fornecedor recebe dono, como
 *      qualquer cliente (é o comportamento novo, e o que a tela liga);
 *   2. `false` e chave AUSENTE → sem dono, pedido fechado em
 *      `skipped_contato_fornecedor` (o comportamento de quem já está em
 *      produção — a prova de que ligar a chave nova não "ligou" ninguém);
 *   3. `pessoal` continua fora nas DUAS posições: a régua do pessoal é a mais
 *      forte e não pode depender do interruptor do fornecedor.
 *
 * O arquivo irmão (`rodizio-sem-fornecedor.test.ts`) mede o padrão de fábrica e
 * NÃO foi tocado: se o interruptor mudasse o comportamento sem pedir, ele
 * reprovaria lá — e é assim que a mudança de comportamento involuntária é
 * pega, não por um caso escrito para combinar com o código novo.
 *
 * ## Por que BANCO e não unidade pura
 *
 * A distribuição mora em duas pontas do Postgres: o gatilho
 * `trg_routing_assignment_changed` (baseline) reenfileira a conversa sem dono, e
 * quem dá o dono é `fn_channel_routing_claim`, com carga, capacidade, jornada e
 * fila. Um dublê de `{ data: [...] }` provaria que o objeto foi lido — não que a
 * conversa ficou com alguém de verdade. Aqui o `runRoutingWorker` roda contra o
 * Postgres efêmero do `pnpm test:db` (ponte `tests/support/routing-pg-supabase`),
 * com as réguas, RPCs e gatilhos reais.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

import { runRoutingWorker } from "@/lib/routing/worker";
import { createAdminClient } from "@/lib/supabase/admin";

import { routingPgSupabase } from "../support/routing-pg-supabase";
import {
  GOV_AGENT_A as ana,
  GOV_MANAGER as manager,
  GOV_ORG as org,
  GOV_SESSION as channel,
  seedGov,
} from "./gov-helpers";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 5,
});
const query = (text: string, args: unknown[] = []) => pool.query(text, args);

/** RPC que exige papel de gestor: mesma sessão JWT que a rota usa (RLS real). */
async function asUser(user: string, text: string, args: unknown[] = []) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: user, aal: "aal1" })]);
    const result = await c.query(text, args);
    await c.query("commit");
    return result;
  } catch (error) {
    await c.query("rollback");
    throw error;
  } finally {
    c.release();
  }
}

const FORNECEDOR = "ffffffff-3333-4000-8000-000000000001";
const FORNECEDOR_PESSOAL = "ffffffff-3333-4000-8000-000000000003";
const CONV_FORNECEDOR = "ffffffff-4444-4000-8000-000000000001";
const CONV_FORNECEDOR_PESSOAL = "ffffffff-4444-4000-8000-000000000003";

const conversa = async (id: string) =>
  (
    await query(
      "select assigned_to_user_id, assignee_kind, status from conversations where organization_id=$1 and id=$2",
      [org, id],
    )
  ).rows[0] as { assigned_to_user_id: string | null; assignee_kind: string | null; status: string };

const eventoDo = async (id: string) =>
  (
    await query(
      "select status, metadata from event_log where organization_id=$1 and entity_id=$2 and event_type='conversation.routing_requested' order by created_at desc limit 1",
      [org, id],
    )
  ).rows[0] as { status: string; metadata: Record<string, unknown> } | undefined;

/** Roda o worker REAL contra o Postgres do harness; falha se a ponte engolir erro. */
async function rodarWorker() {
  const adapter = routingPgSupabase(pool);
  vi.mocked(createAdminClient).mockReturnValue(adapter.client as never);
  const resultado = await runRoutingWorker({ now: new Date() });
  expect(adapter.errors).toEqual([]);
  return resultado;
}

/**
 * A configuração da organização, gravada no MESMO caminho que a tela usa
 * (`settings.routing`). `routing` é o objeto inteiro: o worker o parseia por
 * `routingConfigSchema`, e o que não vier nele é ausência — não default da tela.
 */
async function configurar(routing: Record<string, unknown>) {
  await query("update organizations set settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{routing}',$2::jsonb) where id=$1", [
    org,
    JSON.stringify(routing),
  ]);
}

beforeAll(() => seedGov());
afterAll(() => pool.end());

beforeEach(async () => {
  // Mesmo estado de partida do arquivo irmão (rodizio-sem-fornecedor.test.ts):
  // elegibilidade resolvida, para o único motivo de recusa possível ser a régua
  // do contato.
  await query("update user_organizations set revoked_at=null, role='agent' where organization_id=$1 and user_id=$2", [
    org,
    ana,
  ]);
  await query("delete from channel_routing_policies where organization_id=$1", [org]);
  await query(
    `insert into attendant_availability(organization_id,user_id,is_available,capacity,schedule)
       values($1,$2,true,4,'{}') on conflict(organization_id,user_id) do update set is_available=true,capacity=4,schedule='{}'`,
    [org, ana],
  );
  await asUser(manager, "select public.fn_set_channel_routing($1,$2,$3,false)", [org, channel, [ana]]);

  await query(
    `insert into public.contacts (id, organization_id, display_name, contact_type, is_personal) values
       ($1,$3,'Rodizio Fornecedor Distribuido','fornecedor',false),
       ($2,$3,'Rodizio Fornecedor Pessoal Distribuido','fornecedor',true)
     on conflict (id) do update set contact_type=excluded.contact_type, is_personal=excluded.is_personal`,
    [FORNECEDOR, FORNECEDOR_PESSOAL, org],
  );
  await query(
    `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status) values
       ($1,$3,$4,$6,'open'),
       ($2,$3,$5,$6,'open')
     on conflict (id) do update set contact_id=excluded.contact_id, assigned_to_user_id=null,
       assigned_at=null, assignee_kind=null, status='open', metadata='{}'::jsonb`,
    [CONV_FORNECEDOR, CONV_FORNECEDOR_PESSOAL, org, FORNECEDOR, FORNECEDOR_PESSOAL, channel],
  );

  // A disponibilidade acima dispara `fn_wake_channel_routing` e enfileira tudo
  // que está sem dono na organização. O arquivo mede uma conversa por vez: a
  // fila é zerada e o pedido é explícito em cada caso.
  await query("delete from event_log where organization_id=$1 and event_type='conversation.routing_requested'", [org]);
});

describe("rodízio distribui fornecedor quando a organização liga (#3937)", () => {
  it("chave LIGADA: o fornecedor recebe dono, como qualquer cliente", async () => {
    await configurar({ mode: "round_robin", distribuir_contato_fornecedor: true });
    await query("select public.fn_request_channel_routing($1,$2)", [org, CONV_FORNECEDOR]);

    const resultado = await rodarWorker();

    // A asserção do comportamento NOVO vem primeiro: com o filtro incondicional
    // de antes, a conversa ficava sem dono e a reprovação aparecia aqui.
    expect(await conversa(CONV_FORNECEDOR)).toMatchObject({
      assigned_to_user_id: ana,
      assignee_kind: "user",
      status: "claimed",
    });
    expect(resultado.outcomes.assigned).toBe(1);
    expect(resultado.outcomes.skipped_contato_fornecedor).toBe(0);
    expect((await eventoDo(CONV_FORNECEDOR))?.metadata.outcome).toBe("assigned");
  });

  /**
   * O PADRÃO É DESLIGADO — e é isto que impede a chave nova de mexer em quem já
   * está em produção. `false` explícito e chave AUSENTE são o mesmo resultado
   * (o de hoje): sem dono, pedido fechado em `skipped_contato_fornecedor`.
   */
  it("chave DESLIGADA (`false`): fornecedor continua sem dono", async () => {
    await configurar({ mode: "round_robin", distribuir_contato_fornecedor: false });
    await query("select public.fn_request_channel_routing($1,$2)", [org, CONV_FORNECEDOR]);

    const resultado = await rodarWorker();

    expect(await conversa(CONV_FORNECEDOR)).toMatchObject({
      assigned_to_user_id: null,
      assignee_kind: null,
      status: "open",
    });
    expect(resultado.outcomes.skipped_contato_fornecedor).toBe(1);
    expect(resultado.outcomes.assigned).toBe(0);
    expect((await eventoDo(CONV_FORNECEDOR))?.metadata.outcome).toBe("skipped_contato_fornecedor");
  });

  it("chave AUSENTE (organização que nunca abriu a tela): fornecedor continua sem dono", async () => {
    await configurar({ mode: "round_robin" });
    await query("select public.fn_request_channel_routing($1,$2)", [org, CONV_FORNECEDOR]);

    const resultado = await rodarWorker();

    expect(await conversa(CONV_FORNECEDOR)).toMatchObject({ assigned_to_user_id: null, status: "open" });
    expect(resultado.outcomes.skipped_contato_fornecedor).toBe(1);
    expect((await eventoDo(CONV_FORNECEDOR))?.status).toBe("done");
  });

  it("pessoal continua fora com a chave LIGADA — a régua mais forte não depende do interruptor", async () => {
    await configurar({ mode: "round_robin", distribuir_contato_fornecedor: true });
    await query("select public.fn_request_channel_routing($1,$2)", [org, CONV_FORNECEDOR_PESSOAL]);

    const resultado = await rodarWorker();

    expect(resultado.outcomes.skipped_contato_pessoal).toBe(1);
    expect(resultado.outcomes.skipped_contato_fornecedor).toBe(0);
    expect(resultado.outcomes.assigned).toBe(0);
    expect(await conversa(CONV_FORNECEDOR_PESSOAL)).toMatchObject({ assigned_to_user_id: null });
    expect((await eventoDo(CONV_FORNECEDOR_PESSOAL))?.metadata.outcome).toBe("skipped_contato_pessoal");
  });
});
