/**
 * #6117 — A MARCA DA DEVOLUÇÃO ENTRA ANTES DE A TRAVA DO CONTATO CAIR.
 *
 * ─── O defeito, medido na issue ─────────────────────────────────────────────
 *
 * `devolverAtendimentoAoAgente` tira a vez de um turno que já está `running` por
 * dois sinais diferentes, e eles vivem em tabelas diferentes:
 *
 *   · `contacts.force_human` — a trava dura, lida pelo worker nativo, pelo
 *     harness e pelo `before-send`;
 *   · `conversations.metadata.ia_retomada.em` — a marca que
 *     `requireCurrentAutonomousTurn` compara com o claim do job.
 *
 * A ordem das duas escritas era: solta `force_human` primeiro, grava a marca
 * depois (no passo que devolve o comando, ao fim de várias idas ao banco). Entre
 * uma e outra NENHUM dos dois sinais protege: o contato já não está travado e a
 * conversa ainda não tem a marca nova. O turno antigo — que passou pela guarda
 * antes da devolução — segue autorizado nessa janela e pode gravar
 * `force_human = true` por cima da decisão de quem devolveu.
 *
 * ─── O que este arquivo mede, e como ───────────────────────────────────────
 *
 * Nada de dublê de regra: a função REAL da devolução roda contra o Postgres do
 * harness (transporte traduzido por `tests/pg-como-supabase.ts`) e a guarda que
 * recusa o turno é a REAL (`requireCurrentAutonomousTurn`, com o SQL do
 * `baseline.sql`).
 *
 * A janela é capturada por PAUSA, não por sorte: o pool pausa o comando da
 * devolução (a escrita que traz `assignee_kind`) — ou seja, exatamente o passo
 * que vem DEPOIS de soltar a trava e ANTES de a devolução terminar. Parado ali,
 * o estado do banco é lido e a guarda é chamada. O controle positivo é a própria
 * janela: `force_human` tem de estar `false` nesse instante, senão o teste não
 * mediu o intervalo que a issue descreve.
 *
 * ANTES do conserto: parado ali, `force_human` é `false` e a guarda PASSA — o
 * turno antigo continua com a vez, e o caso fica vermelho.
 * DEPOIS: a marca já está gravada quando a trava cai, a guarda recusa
 * (`service_boundary_stale`) e o caso fica verde.
 *
 * O caso de controle (“sem devolução, o mesmo turno segue autorizado”) existe
 * para que um `requireCurrentAutonomousTurn` que recusasse SEMPRE não deixasse
 * este arquivo verde pelo motivo errado.
 */
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/audit", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

import { requireCurrentAutonomousTurn } from "@/lib/atendimento/fronteira-server";
import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import type { JobRow } from "@/lib/agent-engine/queue/queue";
import type { Actor } from "@/lib/api/handlers/types";

const ORG = "61170001-0000-4000-8000-000000000001";
const CONTACT = "61170001-0000-4000-8000-000000000002";
const SESSION = "61170001-0000-4000-8000-000000000003";
const CONVERSATION = "61170001-0000-4000-8000-000000000004";
const ATENDENTE = "61170001-0000-4000-8000-000000000005";

const ATOR: Actor = { type: "user", id: ATENDENTE, role: "manager" };

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
afterAll(() => pool.end());

/**
 * Uma pausa com dois lados: quem pausa avisa que chegou (`chegou`) e espera o
 * `soltar()`. É o que transforma uma janela de milissegundos em estado legível.
 */
function barreira() {
  let soltar!: () => void;
  let avisar!: () => void;
  const aberta = new Promise<void>((resolver) => (soltar = resolver));
  const chegou = new Promise<void>((resolver) => (avisar = resolver));
  return {
    chegou,
    soltar: () => soltar(),
    esperar: async () => {
      avisar();
      await aberta;
    },
  };
}

/**
 * O pool que pausa A ESCRITA QUE DEVOLVE O COMANDO — a que traz `assignee_kind`.
 *
 * Pausar aí e não na soltura da trava é o ponto: o instante que a issue mede é
 * DEPOIS da soltura e ANTES do fim da devolução. Pausar antes da soltura mediria
 * um estado onde `force_human` ainda protege, e o caso passaria nos dois lados.
 */
function poolQuePausaNoComando(pausa: ReturnType<typeof barreira>): pg.Pool {
  let jaPausou = false;
  return new Proxy(pool, {
    get(alvo, propriedade) {
      if (propriedade === "query") {
        return async (texto: unknown, valores?: unknown[]) => {
          if (
            !jaPausou &&
            typeof texto === "string" &&
            /update public\."conversations"/.test(texto) &&
            texto.includes('"assignee_kind"')
          ) {
            jaPausou = true;
            await pausa.esperar();
          }
          return alvo.query(texto as string, valores);
        };
      }
      const valor = Reflect.get(alvo, propriedade);
      return typeof valor === "function" ? valor.bind(alvo) : valor;
    },
  }) as pg.Pool;
}

/** O turno do agente já em `running` — o claim é o relógio de referência. */
function seedTurno() {
  return pool.query(
    `insert into public.job_queue (organization_id, contact_id, kind, status, payload, locked_by, locked_at)
     values ($1::uuid, $2::uuid, 'inbound_turn', 'running',
       jsonb_build_object('service_boundary', jsonb_build_object(
         'organization_id', $1::uuid, 'contact_id', $2::uuid, 'conversation_id', $3::uuid,
         'service_revision', 1, 'demanda_id', null, 'demanda_revision', null)),
       'worker-6117', now())`,
    [ORG, CONTACT, CONVERSATION],
  );
}

async function turnoAtual(): Promise<JobRow> {
  const { rows } = await pool.query<JobRow>(
    `select *, locked_at::text as claim_acquired_at from job_queue
      where organization_id = $1 and status = 'running' order by created_at limit 1`,
    [ORG],
  );
  return rows[0]!;
}

async function estado(): Promise<{ forceHuman: boolean; retomadaEm: string | null }> {
  const { rows } = await pool.query<{ force_human: boolean; retomada_em: string | null }>(
    `select c.force_human, conv.metadata -> 'ia_retomada' ->> 'em' as retomada_em
       from public.contacts c join public.conversations conv on conv.contact_id = c.id
      where c.organization_id = $1 and c.id = $2`,
    [ORG, CONTACT],
  );
  return { forceHuman: rows[0]!.force_human, retomadaEm: rows[0]!.retomada_em };
}

function devolver(supabase: ReturnType<typeof pgComoSupabase>) {
  return devolverAtendimentoAoAgente(
    { supabase, organizationId: ORG, actor: ATOR, requestId: "req-6117" },
    { conversationId: CONVERSATION },
  );
}

beforeAll(async () => {
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
       values ($1, 'devolucao-6117', 'Devolução', 'Devolução') on conflict do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into public.contacts (id, organization_id, display_name, force_human)
       values ($1, $2, 'Cliente fictício', true) on conflict do nothing`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
       values ($1, $2, 'devolucao-6117', '\\x00'::bytea) on conflict do nothing`,
    [SESSION, ORG],
  );
  await pool.query(
    `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
       values ($1, $2, $3, $4, 'pending') on conflict do nothing`,
    [CONVERSATION, ORG, CONTACT, SESSION],
  );
});

beforeEach(async () => {
  // O estado de entrada de TODA devolução: humano atendendo, silêncio ligado.
  await pool.query(`delete from public.job_queue where organization_id = $1`, [ORG]);
  await pool.query(`update public.contacts set force_human = true where organization_id = $1 and id = $2`, [
    ORG,
    CONTACT,
  ]);
  await pool.query(
    `update public.conversations
        set status = 'pending', assigned_to_user_id = null, assignee_kind = null,
            bot_silenced_until = 'infinity', last_handoff_at = null, last_handoff_reason = null,
            metadata = '{}'::jsonb
      where organization_id = $1 and id = $2`,
    [ORG, CONVERSATION],
  );
});

describe("#6117 — a trava do contato não cai antes da marca da devolução", () => {
  it("no instante em que `force_human` é solto, o turno antigo já perdeu a vez", async () => {
    await seedTurno();
    const job = await turnoAtual();

    const pausa = barreira();
    const devolucao = devolver(pgComoSupabase(poolQuePausaNoComando(pausa)));

    // A devolução parou no comando, depois de soltar a trava.
    await pausa.chegou;

    // CONTROLE POSITIVO da janela: é ESTE o intervalo que a issue descreve.
    // Se a trava ainda estivesse de pé, a medição abaixo não diria nada.
    expect((await estado()).forceHuman, "a devolução soltou a trava antes do comando").toBe(false);

    // A propriedade: nenhum instante com a trava solta e o turno autorizado.
    // Antes do conserto a guarda passava aqui — o turno antigo agia na janela.
    await expect(requireCurrentAutonomousTurn(pool, job)).rejects.toThrow("service_boundary_stale");

    pausa.soltar();
    // E a devolução que estávamos medindo termina inteira: o caso mediu a função
    // de verdade, não uma execução interrompida.
    await expect(devolucao).resolves.toMatchObject({ ok: true });
    expect(await estado()).toMatchObject({ forceHuman: false });
    expect((await estado()).retomadaEm).not.toBeNull();
  });

  it("controle: sem devolução, o MESMO turno segue autorizado", async () => {
    await seedTurno();
    const job = await turnoAtual();

    expect(await estado()).toMatchObject({ forceHuman: true, retomadaEm: null });
    // A guarda não recusa por esporte — ela recusa a devolução que tirou a vez.
    await expect(requireCurrentAutonomousTurn(pool, job)).resolves.toBeUndefined();
  });
});
