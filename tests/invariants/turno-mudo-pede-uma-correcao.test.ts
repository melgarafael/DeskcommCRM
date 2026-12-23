import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type * as ObsLogger from "@/lib/agent-engine/obs/logger";
import type * as ServiceBoundaryServer from "@/lib/atendimento/fronteira-server";
import type * as ServiceBoundary from "@/lib/atendimento/fronteira";

/**
 * TURNO MUDO — o turno de resposta que terminou sem mensagem ao cliente pede
 * UMA correção, pelo turno real (handler de `inbound_turn`) e o Postgres do
 * baseline.
 *
 * O caso medido (06/10/2026): o cliente mandou os dados de entrega, o agente
 * gravou o pedido e perguntou o sobrenome em TEXTO SOLTO — sem `send_message`.
 * `messages_sent: 0`, sem veto, sem descarte: o cliente ficou sem resposta.
 *
 * O modelo é um dublê roteirizado por chamada (mesmo desenho de
 * `resposta-descartada-tem-quem-responda.test.ts`); o que se mede é o motor:
 * - texto solto → a 2ª chamada leva a correção, o envio sai pela cadeia;
 * - controle: quem já enviou não recebe correção (nenhuma chamada a mais);
 * - quem insiste no silêncio recebe UMA correção, nunca um laço.
 *
 * #2938 — CASO HUMANO SÓ COM SINAL DE FALHA (decisão (b) do mantenedor): o
 * CORRECAO_DO_TURNO_MUDO autoriza o modelo a escolher o silêncio ("nada a
 * dizer") com finish_without_reply, então silêncio deliberado NÃO abre caso humano;
 * a omissão sem tentativa anterior é falha de correção, inclusive com stop normal.
 * Veto anterior + silêncio na correção preserva o controle da main. Abre quando a
 * SAÍDA veio truncada (length), quando a PRÓPRIA correção também truncou, ou
 * quando a correção TENTOU responder e a cadeia barrou de novo.
 * Esses três cenários rodam numa sessão com agente publicado e
 * `cases_enabled=true` (a coluna vem false por padrão e a régua
 * `casesEnabled` gateia o `openCase`), contando casos por conversa.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service";

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});

const ORG = "ee0d0601-0000-4000-8000-000000000001";
const CONTACT = "ee0d0601-0000-4000-8000-000000000002";
const SESSION = "ee0d0601-0000-4000-8000-000000000003";
const CONV = "ee0d0601-0000-4000-8000-000000000004";
// Sessão COM casos humanos ligados (agente publicado `cases_enabled=true`) — os
// cenários de falha medem se o caso abre; a sessão base fica sem agente nenhum.
const SESSION_CASOS = "ee0d0601-0000-4000-8000-000000000005";
const AGENT_CASOS = "ee0d0601-0000-4000-8000-000000000006";
const VERSION_CASOS = "ee0d0601-0000-4000-8000-000000000007";
// Sessão COM agente que tem ferramenta de agenda — é o que ARMA o agenda_stall
// para o cenário de veto (teste 10 do aceite: send_message confirmado sem a
// ferramenta, veto, texto solto, e o turno precisava se recuperar).
const SESSION_VETO = "ee0d0601-0000-4000-8000-000000000008";
const AGENT_VETO = "ee0d0601-0000-4000-8000-000000000009";
const VERSION_VETO = "ee0d0601-0000-4000-8000-00000000000a";
// Agenda armada E casos ligados: o veto de ensino que se repete na correção
// precisa de um lugar para virar caso (a régua `casesEnabled`).
const SESSION_VETO_CASOS = "ee0d0601-0000-4000-8000-00000000000b";
const AGENT_VETO_CASOS = "ee0d0601-0000-4000-8000-00000000000c";
const VERSION_VETO_CASOS = "ee0d0601-0000-4000-8000-00000000000d";
const OWNER = "ee0d0601-0000-4000-8000-00000000000e";
const MARCA_DA_CORRECAO = "Este turno terminou SEM nenhuma mensagem ao cliente";

type Modules = {
  createInboundTurnHandler: typeof InboundTurn.createInboundTurnHandler;
  queue: typeof Queue;
  createLogger: typeof ObsLogger.createLogger;
  createFakeRegistry: typeof Providers.createFakeRegistry;
  withServiceJob: typeof ServiceBoundaryServer.withServiceJob;
  readCurrentServiceBoundary: typeof ServiceBoundaryServer.readCurrentServiceBoundary;
  StaleServiceBoundaryError: typeof ServiceBoundary.StaleServiceBoundaryError;
};
let m: Modules;

let enviados: string[] = [];

const USO = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const texto = (t: string) => ({
  content: [{ type: "text" as const, text: t }],
  finishReason: { unified: "stop" as const, raw: undefined },
  usage: USO,
  warnings: [],
});
const enviar = (body: string) => ({
  content: [
    { type: "tool-call" as const, toolCallId: `c-${Math.random()}`, toolName: "send_message", input: JSON.stringify({ body }) },
  ],
  finishReason: { unified: "tool-calls" as const, raw: undefined },
  usage: USO,
  warnings: [],
});
const naoResponder = () => ({
  ...enviar(""),
  content: [{ type: "tool-call" as const, toolCallId: "silencio", toolName: "finish_without_reply", input: JSON.stringify({ reason: "acknowledgement_only" }) }],
});
/** Resposta cortada no teto de tokens — o seam devolve `finishReason: 'length'`. */
const cortado = (t: string, comDeclaracao = false) => ({
  content: comDeclaracao ? naoResponder().content : [{ type: "text" as const, text: t }],
  finishReason: { unified: "length" as const, raw: undefined },
  usage: USO,
  warnings: [],
});
const FECHAMENTO = JSON.stringify({ commitments: [], objections: [], next_action: null, rolling_summary: "t" });

/** Texto solto precedido de raciocínio assinado, como a Anthropic devolve com raciocínio ligado. */
const ASSINATURA_DO_RACIOCINIO = "assinatura-do-turno-6925";
const TEXTO_DO_RACIOCINIO = "raciocinio-do-turno-6925";
const textoComRaciocinio = (t: string) => ({
  ...texto(t),
  content: [
    {
      type: "reasoning" as const,
      text: TEXTO_DO_RACIOCINIO,
      providerMetadata: { anthropic: { signature: ASSINATURA_DO_RACIOCINIO } },
    },
    { type: "text" as const, text: t },
  ],
});

type Resposta =
  | ReturnType<typeof texto>
  | ReturnType<typeof enviar>
  | ReturnType<typeof cortado>
  | ReturnType<typeof textoComRaciocinio>;

/** Roteiro por chamada; guarda o prompt de cada uma para conferir a correção. */
function modelo(roteiro: Resposta[], aoGerar?: (chamada: number) => Promise<void>) {
  const prompts: string[] = [];
  const escolhas: unknown[] = [];
  const fake = async (options: { prompt: unknown; toolChoice?: unknown }) => {
    prompts.push(JSON.stringify(options.prompt));
    escolhas.push(options.toolChoice);
    await aoGerar?.(prompts.length);
    return roteiro[prompts.length - 1] ?? texto(FECHAMENTO);
  };
  return { fake, prompts, escolhas };
}

async function turno(
  fake: ReturnType<typeof modelo>["fake"],
  opts: { sessao?: string; conversa?: string; fronteiraReal?: boolean } = {},
): Promise<void> {
  const sessao = opts.sessao ?? SESSION;
  const conversa = opts.conversa ?? CONV;
  if (conversa !== CONV) {
    // Conversa própria de cenário: mesma org/contato, sessão com casos ligados.
    await pool.query(
      `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
       values ($1,$2,$3,$4,'ai_handling',false) on conflict (id) do nothing`,
      [conversa, ORG, CONTACT, sessao],
    );
  }
  const msg = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at, created_at)
     values ($1,$2,$3,$4,$5,'text','inbound','delivered',$6,'external_device',now(),now())`,
    [msg, ORG, conversa, sessao, CONTACT, "Juan Pérez, barrio Centro, portón verde, a las 12"],
  );
  const fronteira = opts.fronteiraReal
    ? await m.readCurrentServiceBoundary(pool, ORG, conversa)
    : null;
  if (opts.fronteiraReal) expect(fronteira).not.toBeNull();
  const { job } = await m.queue.enqueueJob(pool, ORG, {
    kind: "inbound_turn",
    leadId: CONTACT,
    payload: {
      conversation_id: conversa,
      contact_id: CONTACT,
      channel_session_id: sessao,
      inbound_message_id: msg,
      crm_event_id: crypto.randomUUID(),
      ...(fronteira === null ? {} : {
        service_boundary: {
          organization_id: fronteira.organization_id,
          contact_id: fronteira.contact_id,
          conversation_id: fronteira.conversation_id,
          service_revision: fronteira.service_revision,
          demanda_id: fronteira.demanda_id,
          demanda_revision: fronteira.demanda_revision,
        },
      }),
    },
    maxAttempts: 1,
  });
  const [claimed] = await m.queue.claimJobs(pool, { workerId: "mudo", maxConcurrency: 1 });
  expect(claimed?.id).toBe(job.id);
  const handler = m.createInboundTurnHandler({
    crmCfg: { supabase: {} as never },
    llmCfg: { anthropicApiKey: "fake" } as never,
    knobs: {
      historyLimit: 10,
      maxContextTokens: 1000,
      notesIndexMaxTokens: 500,
      maxSteps: 12,
      queuedRetryDelayMs: 1000,
      breaker: {
        exactFailureWarn: 2,
        exactFailureBlock: 5,
        sameToolFailureWarn: 3,
        sameToolFailureHalt: 8,
        noProgressWarn: 3,
        noProgressBlock: 5,
      },
    },
    log: m.createLogger(),
    registry: m.createFakeRegistry(fake as never),
    channel: () =>
      ({
        channel: "captura",
        send: async (input: { body: string }) => {
          enviados.push(input.body);
          return { kind: "sent" as const, idempotencyKey: `k${enviados.length}`, messageId: `m${enviados.length}` };
        },
        sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
        capabilities: () => ({ freeform: true, media: true, audio: true }),
        costPerMessage: () => ({ currency: "BRL", cents: 0 }),
      }) as never,
    clock: () => new Date("2026-07-28T18:00:00Z"),
    sleep: async () => {},
  });
  if (opts.fronteiraReal) {
    await m.withServiceJob(pool, claimed!, () => handler(claimed!, pool, { workerId: "mudo" }));
  } else {
    await handler(claimed!, pool, { workerId: "mudo" });
  }
  await m.queue.completeJob(pool, claimed!.id, "mudo");
}

/** Casos humanos abertos na conversa — o que os cenários de falha medem. */
async function contarCasos(conversa: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from agent_cases where organization_id = $1 and conversation_id = $2`,
    [ORG, conversa],
  );
  return rows[0]?.n ?? 0;
}

/**
 * Avisos `other` da Central que apontam para a conversa — o rastro do desfecho
 * terminal quando os casos estão desligados (#4665). Só `other`: o agente com
 * agenda destes fixtures também abre `capabilities_missing` na mesma conversa.
 */
async function avisosDaConversa(
  conversa: string,
): Promise<Array<{ kind: string; severity: string; title: string; body: string | null }>> {
  const { rows } = await pool.query<{ kind: string; severity: string; title: string; body: string | null }>(
    `select kind, severity, title, body from agent_inbox_items
      where organization_id = $1 and kind = 'other' and ref_kind = 'conversation' and ref_id = $2
        and status = 'open'`,
    [ORG, conversa],
  );
  return rows;
}

beforeAll(async () => {
  m = {
    createInboundTurnHandler: (await import("@/lib/agent-engine/agent/inbound-turn")).createInboundTurnHandler,
    queue: await import("@/lib/agent-engine/queue/queue"),
    createLogger: (await import("@/lib/agent-engine/obs/logger")).createLogger,
    createFakeRegistry: (await import("@/lib/agent-engine/edge/llm/providers")).createFakeRegistry,
    withServiceJob: (await import("@/lib/atendimento/fronteira-server")).withServiceJob,
    readCurrentServiceBoundary: (await import("@/lib/atendimento/fronteira-server")).readCurrentServiceBoundary,
    StaleServiceBoundaryError: (await import("@/lib/atendimento/fronteira")).StaleServiceBoundaryError,
  };
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'turno-mudo','Turno Mudo','Turno Mudo') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    "insert into auth.users(id,email) values($1,'turno-mudo-humano@invariant.test') on conflict (id) do nothing",
    [OWNER],
  );
  await pool.query(
    "insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,'agent',now()) on conflict do nothing",
    [OWNER, ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'turno-mudo-session','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG],
  );
  // Sessão COM casos humanos ligados: `cases_enabled` vem false por padrão e a
  // régua `casesEnabled` gateia o openCase do desfecho terminal — sem este
  // agente publicado nenhum cenário de falha abre caso (mesmo fixture do
  // agent-config-cases.test.ts).
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'turno-mudo-casos-session','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION_CASOS, ORG],
  );
  await pool.query(
    `insert into ai_agents (id, organization_id, name, system_prompt)
     values ($1, $2, 'Agente com casos', 'system') on conflict (id) do nothing`,
    [AGENT_CASOS, ORG],
  );
  await pool.query(
    `insert into ai_agent_versions
       (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status, cases_enabled)
     values ($1, $2, $3, 1, 'system', 'anthropic', 'claude-sonnet-4-6', $4, 'published', true)
     on conflict (id) do nothing`,
    [VERSION_CASOS, ORG, AGENT_CASOS, SESSION_CASOS],
  );
  await pool.query(`update ai_agents set published_version_id = $1 where id = $2`, [
    VERSION_CASOS,
    AGENT_CASOS,
  ]);
  // Agente COM ferramenta de agenda: sem ela o agenda_stallGate fica desarmado
  // e o send_message confirmatório passa — aí não há veto para reproduzir.
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'turno-mudo-veto-session','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION_VETO, ORG],
  );
  await pool.query(
    `insert into ai_agents (id, organization_id, name, system_prompt)
     values ($1, $2, 'Agente com agenda', 'system') on conflict (id) do nothing`,
    [AGENT_VETO, ORG],
  );
  await pool.query(
    `insert into ai_agent_versions
       (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status, tool_ids)
     values ($1, $2, $3, 1, 'system', 'anthropic', 'claude-sonnet-4-6', $4, 'published', array['crm_reschedule_appointment'])`,
    [VERSION_VETO, ORG, AGENT_VETO, SESSION_VETO],
  );
  await pool.query(`update ai_agents set published_version_id = $1 where id = $2`, [
    VERSION_VETO,
    AGENT_VETO,
  ]);
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'turno-mudo-veto-casos-session','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION_VETO_CASOS, ORG],
  );
  await pool.query(
    `insert into ai_agents (id, organization_id, name, system_prompt)
     values ($1, $2, 'Agente com agenda e casos', 'system') on conflict (id) do nothing`,
    [AGENT_VETO_CASOS, ORG],
  );
  await pool.query(
    `insert into ai_agent_versions
       (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status, tool_ids, cases_enabled)
     values ($1, $2, $3, 1, 'system', 'anthropic', 'claude-sonnet-4-6', $4, 'published', array['crm_reschedule_appointment'], true)`,
    [VERSION_VETO_CASOS, ORG, AGENT_VETO_CASOS, SESSION_VETO_CASOS],
  );
  await pool.query(`update ai_agents set published_version_id = $1 where id = $2`, [
    VERSION_VETO_CASOS,
    AGENT_VETO_CASOS,
  ]);
  await pool.query(
    `with v as (
       insert into playbook_versions (organization_id, layer, content)
       select null, 'platform', E'## Identidade\nAssistente de teste.'
       where not exists (select 1 from playbook_pointers where organization_id is null and layer = 'platform')
       returning id)
     insert into playbook_pointers (organization_id, layer, version_id)
     select null, 'platform', id from v`,
  );
});

beforeEach(async () => {
  enviados = [];
  await pool.query("delete from send_ledger where organization_id = $1", [ORG]);
  await pool.query("delete from messages where organization_id = $1", [ORG]);
  await pool.query("delete from job_queue where organization_id = $1", [ORG]);
  await pool.query("delete from event_log where organization_id = $1", [ORG]);
  await pool.query("delete from agent_inbox_items where organization_id = $1", [ORG]);
  await pool.query("delete from conversations where organization_id = $1", [ORG]);
  await pool.query("delete from contacts where organization_id = $1", [ORG]);
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number) values ($1,$2,'Cliente de teste','+5511900000601')`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false)`,
    [CONV, ORG, CONTACT, SESSION],
  );
});

afterAll(async () => {
  await pool.query("delete from job_queue where organization_id = $1", [ORG]);
  await pool.query("delete from event_log where organization_id = $1", [ORG]);
  await pool.end();
});

describe("o turno de resposta que terminou sem mensagem ao cliente", () => {
  it("⭐ texto solto: a 2ª chamada leva a correção e a resposta SAI para o cliente", async () => {
    const { fake, prompts, escolhas } = modelo([
      texto("¿Me pasás tu apellido completo?"), // o caso medido: pergunta fora de send_message
      enviar("¿Me pasás tu apellido completo? 😊"), // a correção
      texto("listo"),
    ]);
    await turno(fake);

    expect(enviados, "o cliente ficou sem resposta depois de mandar os dados").toEqual([
      "¿Me pasás tu apellido completo? 😊",
    ]);
    expect(prompts[1], "a 2ª chamada não levou o pedido de correção").toContain(MARCA_DA_CORRECAO);
    expect(prompts[0]).not.toContain(MARCA_DA_CORRECAO);
    expect(escolhas[0]).toEqual({ type: "auto" });
    expect(escolhas[1]).toEqual({ type: "auto" });
    expect(escolhas[2]).toEqual({ type: "auto" });
  });

  it("#6925: a correção sai SEM o raciocínio assinado do turno (outra lista de tools invalida a assinatura)", async () => {
    // A correção acrescenta finish_without_reply às ferramentas. A Anthropic assina o
    // raciocínio contra system + tools + prefixo: reenviado com outra lista, devolve 400
    // e o job repete o turno até o teto. Vigia a fiação de `semRaciocinio` em inbound-turn.ts.
    const { fake, prompts } = modelo([
      textoComRaciocinio("¿Me pasás tu apellido completo?"),
      enviar("¿Me pasás tu apellido completo? 😊"),
      texto("listo"),
    ]);
    await turno(fake);

    expect(enviados).toEqual(["¿Me pasás tu apellido completo? 😊"]);
    expect(prompts[1], "a 2ª chamada não levou o pedido de correção").toContain(MARCA_DA_CORRECAO);
    // O texto solto do turno continua na fita: só o raciocínio sai.
    expect(prompts[1]).toContain("¿Me pasás tu apellido completo?");
    expect(prompts[1], "a correção reenviou a assinatura do raciocínio").not.toContain(ASSINATURA_DO_RACIOCINIO);
    expect(prompts[1], "a correção reenviou o texto do raciocínio").not.toContain(TEXTO_DO_RACIOCINIO);
  });

  it("controle: o turno que já enviou não recebe correção nem chamada a mais", async () => {
    const { fake, prompts } = modelo([enviar("¡Listo! Tu pedido quedó confirmado ✅"), texto("ok")]);
    await turno(fake);

    expect(enviados).toEqual(["¡Listo! Tu pedido quedó confirmado ✅"]);
    // turno (2 passos: envio + encerramento) + fechamento = 3, sem correção.
    expect(prompts).toHaveLength(3);
    expect(prompts.some((p) => p.includes(MARCA_DA_CORRECAO))).toBe(false);
  });

  it.each([false, true])(
    "provider sem ferramenta recebe UMA correção e gera falha visível sem lançar (casos=%s)",
    async (casosLigados) => {
      const conversa = casosLigados ? crypto.randomUUID() : CONV;
      const sessao = casosLigados ? SESSION_CASOS : SESSION;
      const { fake, prompts, escolhas } = modelo([
        texto("(nada a dizer)"), texto("(continuo sem nada a dizer)"),
      ]);
      await expect(turno(fake, { sessao, conversa })).resolves.toBeUndefined();

      expect(enviados).toEqual([]);
      // Turno + UMA correção + fechamento: a omissão não interrompe o handler.
      expect(prompts).toHaveLength(3);
      expect(prompts[1]).toContain(MARCA_DA_CORRECAO);
      expect(escolhas[1]).toEqual({ type: "auto" });
      // Doc 556: nem com casos ligados o texto solto abre caso (o "obrigado 👍"
      // do #2938 não move o lead nem chama a equipe); vira só aviso na Central.
      expect(await contarCasos(conversa), "texto solto na correção abriu caso humano").toBe(0);
      const avisos = await avisosDaConversa(conversa);
      expect(avisos).toHaveLength(1);
      expect(avisos[0]?.body).toContain("sem declarar uma decisão válida");
    },
  );

  it.each([
    { casosLigados: false, devolver: false },
    { casosLigados: true, devolver: false },
    { casosLigados: false, devolver: true },
    { casosLigados: true, devolver: true },
  ])(
    "Assumir durante a correção invalida o turno antigo (casos=$casosLigados, devolver=$devolver)",
    async ({ casosLigados, devolver }) => {
      // A RPC usada pela Inbox revoga o claim original; não simulamos a tomada
      // com UPDATE de assigned_to_user_id, que deixaria a autoridade intacta.
      const conversa = casosLigados ? crypto.randomUUID() : CONV;
      const sessao = casosLigados ? SESSION_CASOS : SESSION;
      const { fake, prompts } = modelo(
        [texto("(primeiro texto sem envio)"), texto("(correção sem ferramenta)")],
        async (chamada) => {
          if (chamada === 2) {
            const tomada = await pool.query("select assigned_to_user_id from fn_conversation_assign($1,$2,$3,'claim',null,false)", [
              ORG, conversa, OWNER,
            ]);
            expect(tomada.rows).toEqual([{ assigned_to_user_id: OWNER }]);
            if (devolver) {
              const devolucao = await pool.query(
                "select assigned_to_user_id from fn_conversation_assign($1,$2,null,'release',$3,true)",
                [ORG, conversa, OWNER],
              );
              expect(devolucao.rows).toEqual([{ assigned_to_user_id: null }]);
            }
          }
        },
      );

      await expect(
        turno(fake, { sessao, conversa, fronteiraReal: true }),
      ).rejects.toBeInstanceOf(m.StaleServiceBoundaryError);

      expect(prompts).toHaveLength(2);
      expect(prompts[1]).toContain(MARCA_DA_CORRECAO);
      expect(enviados).toEqual([]);
      expect(await contarCasos(conversa)).toBe(0);
      expect(await avisosDaConversa(conversa)).toEqual([]);
      const { rows } = await pool.query<{ n: number }>(
        "select count(*)::int as n from lead_state_transitions where organization_id=$1 and contact_id=$2",
        [ORG, CONTACT],
      );
      expect(rows[0]?.n).toBe(0);
    },
  );

  it("⭐ veto + texto solto: tentativa vetada, nada entregue, a correção recupera", async () => {
    // Teste 10 do aceite (medido 2026-10-25, job 217c6925): o modelo chamou
    // send_message com confirmação de agenda SEM ter chamado a ferramenta, o
    // agenda_stall vetou (o erro de ensino voltou DENTRO do loop) e ele encerrou
    // o turno em TEXTO SOLTO. Com a regra antiga (`tentativasDeEnvio === 0`) a
    // correção era suprimida e o cliente ficava sem resposta.
    const { fake, prompts } = modelo([
      enviar("Seu agendamento está confirmado para amanhã às 9h"),
      texto("(reformulo mas acabo em texto solto)"),
      enviar("Combinado! Até logo 😊"),
    ]);
    await turno(fake, { sessao: SESSION_VETO, conversa: crypto.randomUUID() });

    expect(
      enviados,
      "a confirmação passou sem veto — o agenda_stall não estava armado (fixture de agente com agenda)",
    ).toEqual(["Combinado! Até logo 😊"]);
    // O veto ensinou DENTRO do loop: a 2ª chamada do 1º run já carrega o erro.
    expect(prompts[1], "o veto não voltou como ensino na chamada seguinte").toContain(
      "NESTE turno",
    );
    // …e mesmo assim o turno terminou mudo — é aí que a correção precisa rodar.
    expect(
      prompts[2],
      "tentativa vetada não entregou nada: a correção do turno mudo não foi pedida",
    ).toContain(MARCA_DA_CORRECAO);
  });

  it("⭐ veto irrevogável (opt-out) + texto solto: NÃO pede correção nem chamada extra de modelo", async () => {
    // O contraponto do caso acima: o cliente pediu para sair (is_blocked=true) e o
    // gate `stop` vetou com "encerre o turno sem tentar de novo". Pedir a correção
    // aqui mandaria o modelo chamar send_message de novo, contra o veto, e pagaria
    // uma chamada de modelo (até PASSOS_DA_CORRECAO passos, com as ferramentas de
    // escrita) por toda mensagem de opt-out.
    await pool.query(`update contacts set is_blocked = true where organization_id = $1 and id = $2`, [
      ORG,
      CONTACT,
    ]);
    const { fake, prompts } = modelo([
      enviar("Ok, você foi removido da nossa lista."),
      texto("(o envio foi vetado; encerro)"),
      // sem 3ª resposta roteirizada: a 3ª chamada é o fechamento (JSON padrão do
      // dublê); se a correção fosse pedida, ela consumiria esse lugar.
    ]);
    await turno(fake);

    expect(enviados, "mensagem saiu para um contato que pediu para sair").toEqual([]);
    expect(
      prompts.some((p) => p.includes(MARCA_DA_CORRECAO)),
      "veto irrevogável pediu a correção do turno mudo — o motor mandou tentar de novo o que o stop proíbe",
    ).toBe(false);
    // turno (2 chamadas: envio vetado + encerramento) + fechamento = 3, sem correção.
    expect(prompts).toHaveLength(3);
  });

  it("⭐ silêncio deliberado NÃO abre caso humano (#2938)", async () => {
    // Mantenedor: o modelo escolheu não responder (autorizado pela correção) —
    // isso é resposta, não defeito. Antes disto o caso abria à toa.
    const { fake } = modelo([texto("(nada a dizer)"), naoResponder()]);
    const conversa = crypto.randomUUID();
    await turno(fake, { sessao: SESSION_CASOS, conversa });

    expect(enviados).toEqual([]);
    expect(
      await contarCasos(conversa),
      "silêncio autorizado pela correção virou caso humano à toa",
    ).toBe(0);
  });

  it("⭐ saída truncada (length) sem envio abre caso para o time", async () => {
    // Mantenedor: a 1ª chamada cortou no teto de tokens, a correção tentou e
    // nada saiu → sinal de falha → UM caso humano.
    const { fake } = modelo([cortado("Claro, o seu pedido fica"), naoResponder()]);
    const conversa = crypto.randomUUID();
    await turno(fake, { sessao: SESSION_CASOS, conversa });

    expect(enviados).toEqual([]);
    expect(await contarCasos(conversa), "truncamento sem envio não virou caso").toBe(1);
  });

  it("declaração de silêncio não apaga length já detectado no turno", async () => {
    const { fake } = modelo([cortado("Claro, o seu pedido fica"), naoResponder()]);
    const conversa = crypto.randomUUID();
    await turno(fake, { sessao: SESSION_CASOS, conversa });
    expect(enviados).toEqual([]);
    expect(await contarCasos(conversa)).toBe(1);
  });

  it("saída truncada numa sessão SEM casos ligados não abre caso (régua casesEnabled)", async () => {
    // Controle do gate: a sessão base não tem agente com `cases_enabled=true`
    // (e a conversa é a 1:1 do contato nela, a CONV).
    const { fake } = modelo([cortado("Claro, o seu pedido fica"), naoResponder()]);
    await turno(fake);

    expect(enviados).toEqual([]);
    expect(await contarCasos(CONV), "caso abriu com casos desligados").toBe(0);
  });

  it("⭐ veto que se repete na correção: o modelo quis responder, nada saiu — abre caso", async () => {
    // A 1ª chamada confirma agenda sem ferramenta (agenda_stall veta) e encerra; a
    // correção tenta de novo e leva o mesmo veto. Nenhuma mensagem saiu e o modelo
    // não escolheu o silêncio — com a régua antiga (`tentativasDeEnvio === 0`) o
    // turno terminava calado, sem caso e sem nada na tela do time.
    const { fake, prompts } = modelo([
      enviar("Seu agendamento está confirmado para amanhã às 9h"),
      texto("(o envio foi barrado; encerro)"),
      enviar("Pronto, confirmado para amanhã às 9h!"),
      texto("(barrado de novo)"),
    ]);
    const conversa = crypto.randomUUID();
    await turno(fake, { sessao: SESSION_VETO_CASOS, conversa });

    expect(enviados, "a confirmação passou sem veto — o agenda_stall não estava armado").toEqual([]);
    expect(prompts[2], "a correção do turno mudo não foi pedida").toContain(MARCA_DA_CORRECAO);
    expect(await contarCasos(conversa), "o cliente ficou sem resposta e ninguém do time soube").toBe(1);
  });

  it("controle: veto e depois silêncio ESCOLHIDO na correção não abre caso (#2938)", async () => {
    const { fake, prompts } = modelo([
      enviar("Seu agendamento está confirmado para amanhã às 9h"),
      texto("(o envio foi barrado; encerro)"),
      texto("(decidi não responder)"),
    ]);
    const conversa = crypto.randomUUID();
    await turno(fake, { sessao: SESSION_VETO_CASOS, conversa });

    expect(enviados).toEqual([]);
    expect(prompts[2]).toContain(MARCA_DA_CORRECAO);
    expect(
      await contarCasos(conversa),
      "a correção não tentou enviar: o silêncio foi escolha, não falha",
    ).toBe(0);
  });

  it("a correção que TAMBÉM trunca é sinal de falha — abre caso", async () => {
    // Decisão (b): a 1ª chamada parou em silêncio normal, mas a correção
    // limitada bateu no mesmo teto (length) → a recuperação falhou → caso.
    const { fake } = modelo([texto("(nada a dizer)"), cortado("(tentei corrigir mas a resposta cortou", true)]);
    const conversa = crypto.randomUUID();
    await turno(fake, { sessao: SESSION_CASOS, conversa });

    expect(enviados).toEqual([]);
    expect(await contarCasos(conversa), "correção truncada não virou caso").toBe(1);
  });

  it("⭐ #6470 casos LIGADOS e a abertura do caso lança: a Central é avisada", async () => {
    // O gatilho faz o INSERT do caso falhar, que é o que o `catch` do bloco
    // terminal recebe; o motivo real varia (fronteira obsoleta, erro de banco).
    const conversa = crypto.randomUUID();
    await pool.query(
      `create or replace function public.teste_6470_recusa_caso() returns trigger language plpgsql as
         $$ begin raise exception 'service_boundary_stale'; end $$`,
    );
    await pool.query(
      `create trigger teste_6470_recusa_caso before insert on agent_cases
         for each row execute function public.teste_6470_recusa_caso()`,
    );
    try {
      const { fake } = modelo([texto("(nada a dizer)"), cortado("(tentei corrigir mas a resposta cortou")]);
      await turno(fake, { sessao: SESSION_CASOS, conversa });
    } finally {
      await pool.query("drop trigger teste_6470_recusa_caso on agent_cases");
      await pool.query("drop function public.teste_6470_recusa_caso()");
    }

    expect(await contarCasos(conversa)).toBe(0);
    const avisos = await avisosDaConversa(conversa);
    expect(avisos, "o caso não abriu e nada apareceu na Central").toHaveLength(1);
    expect(avisos[0]).toMatchObject({ kind: "other", severity: "critical" });
    expect(avisos[0]!.body).toContain("O cliente ficou sem resposta neste turno");
  });

  it("⭐ #4665 veto que se repete na correção, casos DESLIGADOS: abre aviso na Central", async () => {
    // O mesmo turno do cenário acima, numa sessão cujo agente tem a agenda armada
    // e `cases_enabled` no padrão (false). Antes, o único rastro era o log de erro
    // do turno: o cliente sem resposta e ninguém na Central sabendo.
    const { fake, prompts } = modelo([
      enviar("Seu agendamento está confirmado para amanhã às 9h"),
      texto("(o envio foi barrado; encerro)"),
      enviar("Pronto, confirmado para amanhã às 9h!"),
      texto("(barrado de novo)"),
    ]);
    const conversa = crypto.randomUUID();
    await turno(fake, { sessao: SESSION_VETO, conversa });

    expect(enviados, "a confirmação passou sem veto — o agenda_stall não estava armado").toEqual([]);
    expect(prompts[2], "a correção do turno mudo não foi pedida").toContain(MARCA_DA_CORRECAO);
    expect(await contarCasos(conversa), "caso abriu com casos desligados").toBe(0);
    const avisos = await avisosDaConversa(conversa);
    expect(avisos, "o cliente ficou sem resposta e nada apareceu na Central").toHaveLength(1);
    expect(avisos[0]).toMatchObject({
      kind: "other",
      severity: "critical",
      title: "A correção automática da IA também falhou — nenhuma mensagem saiu",
    });
    // O mesmo texto do caso: o que aconteceu com o cliente e por que a IA travou.
    expect(avisos[0]!.body).toContain("O cliente ficou sem resposta neste turno");
    expect(avisos[0]!.body).toContain("as regras de segurança barraram a mensagem");
  });

  it("#4665 saída truncada numa sessão SEM casos ligados também avisa a Central", async () => {
    const { fake } = modelo([cortado("Claro, o seu pedido fica"), naoResponder()]);
    await turno(fake);

    expect(enviados).toEqual([]);
    const avisos = await avisosDaConversa(CONV);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]!.title).toBe("Resposta do agente truncada — nenhuma mensagem saiu");
    expect(avisos[0]!.body).toContain("veio cortada no limite de tamanho");
  });

  it("#4665 controle: com casos ligados o caso abre e a Central não ganha aviso duplicado", async () => {
    const { fake } = modelo([
      enviar("Seu agendamento está confirmado para amanhã às 9h"),
      texto("(o envio foi barrado; encerro)"),
      enviar("Pronto, confirmado para amanhã às 9h!"),
      texto("(barrado de novo)"),
    ]);
    const conversa = crypto.randomUUID();
    await turno(fake, { sessao: SESSION_VETO_CASOS, conversa });

    expect(await contarCasos(conversa)).toBe(1);
    expect(
      await avisosDaConversa(conversa),
      "o caso já avisa o time — um aviso a mais seria duplicado",
    ).toEqual([]);
  });

  it("#4665 controle: silêncio ESCOLHIDO na correção, casos desligados, não avisa a Central", async () => {
    const { fake, prompts } = modelo([
      enviar("Seu agendamento está confirmado para amanhã às 9h"),
      texto("(o envio foi barrado; encerro)"),
      texto("(decidi não responder)"),
    ]);
    const conversa = crypto.randomUUID();
    await turno(fake, { sessao: SESSION_VETO, conversa });

    expect(prompts[2]).toContain(MARCA_DA_CORRECAO);
    expect(await avisosDaConversa(conversa), "silêncio escolhido virou aviso à toa").toEqual([]);
  });

  it("#4665 o mesmo turno de novo na mesma conversa não empilha um segundo aviso", async () => {
    const roteiro = () =>
      modelo([cortado("Claro, o seu pedido fica"), naoResponder()]).fake;
    await turno(roteiro());
    await turno(roteiro());

    expect(await avisosDaConversa(CONV)).toHaveLength(1);
  });
});
