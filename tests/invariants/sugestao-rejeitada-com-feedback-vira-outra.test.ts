/**
 * REJEITAR COM FEEDBACK E PEDIR OUTRA SUGESTÃO GERA RASCUNHO NOVO (#6095).
 *
 * ─── o defeito medido ───────────────────────────────────────────────────────
 *
 * No modo assistido, "Rejeitar" grava `dismissed` e NÃO mexe na revisão de
 * contexto (`fn_reply_action`). O "Sugerir resposta" seguinte chama
 * `fn_reply_begin`, que só regerava o rascunho da mesma
 * `(context_revision, operation_revision)` quando ele estava `failed` ou
 * `generating` havia mais de 10 minutos — `dismissed` ficava de fora, a função
 * devolvia o próprio rascunho recusado, e a tela (que não mostra `dismissed`)
 * ficava vazia. Só saía sugestão nova quando o contexto mudava (mensagem nova,
 * alguém assumir).
 *
 * ─── o que este arquivo prova ───────────────────────────────────────────────
 *
 * Com o Postgres real e um modelo falso, o caminho inteiro do produto: gera,
 * rejeita com feedback, gera de novo. A segunda geração tem de (1) acontecer,
 * (2) sair na MESMA linha (a chave única continua sendo uma sugestão por
 * contexto), (3) chegar ao modelo com o feedback que o "Rejeitar" gravou.
 *
 * E o outro lado da régua, que uma correção apressada quebraria: com sugestão
 * `pending` na tela, pedir de novo NÃO gera — o botão é o mesmo, e regerar de
 * graça gastaria uma chamada de modelo por clique e apagaria o texto que a
 * pessoa estava editando.
 *
 * Arquivo próprio porque `pnpm test:db` roda cada arquivo num banco seu: o
 * caminho da geração é longo e não cabe ensanduichado nos casos de autonomia.
 */
import pg from "pg";
import { createClient } from "@supabase/supabase-js";
import { beforeAll, afterAll, it, expect } from "vitest";
import { seedGov, GOV_AGENT_A } from "./gov-helpers";
import { replyFixture } from "../support/autonomia-fixture";
import { generateReplyDraft } from "@/lib/agent-engine/agent/reply-drafts";
import { createFakeRegistry } from "@/lib/agent-engine/edge/llm/providers";
import { createLogger } from "@/lib/agent-engine/obs/logger";
import { loadEnv } from "@/lib/agent-engine/env";
import { turnKnobsFromEnv } from "@/lib/agent-engine/agent/turn-knobs";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
beforeAll(async () => {
  await seedGov();
  await pool.query(
    `with v as(insert into playbook_versions(organization_id,layer,content) select null,'platform','## Identidade: Assistente de teste.' where not exists(select 1 from playbook_pointers where organization_id is null and layer='platform') returning id) insert into playbook_pointers(organization_id,layer,version_id) select null,'platform',id from v`,
  );
});
afterAll(() => pool.end());

const FEEDBACK = "prefira horario da manha e nao cite valores";

/**
 * Modelo falso que manda `corpos[n]` no n-ésimo `send_message`. Devolve também
 * os prompts vistos, porque "a sugestão nova usa o feedback" só se prova
 * olhando o que o modelo recebeu — o corpo sozinho não diz de onde veio.
 */
function deps(corpos: string[], prompts: string[]) {
  const knobs = turnKnobsFromEnv(
    loadEnv({
      NODE_ENV: "test",
      SUPABASE_DB_URL: "postgresql://postgres:postgres@localhost/postgres",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1",
      SUPABASE_SERVICE_ROLE_KEY: "test-key",
    }),
  );
  delete knobs.stageClassifier;
  delete knobs.jailbreak;
  delete knobs.promiseSemantic;
  delete knobs.compaction;
  return {
    crmCfg: { supabase: createClient("http://127.0.0.1:1", "test-key") },
    llmCfg: { anthropicApiKey: "fake-local" },
    knobs,
    log: createLogger(),
    clock: () => new Date("2026-09-07T15:00:00Z"),
    embed: async () => ({
      embedding: Array(1536).fill(0.1),
      promptTokens: 0,
      model: "text-embedding-3-small",
    }),
    registry: createFakeRegistry(async (options) => {
      prompts.push(JSON.stringify(options.prompt));
      const enviados = options.prompt
        .filter((m) => m.role === "tool")
        .flatMap((m) => m.content)
        .filter((r) => "toolName" in r && r.toolName === "send_message").length;
      let content: Array<
        | { type: "text"; text: string }
        | { type: "tool-call"; toolCallId: string; toolName: string; input: string }
      >;
      if (!options.tools?.length) {
        content = [
          {
            type: "text",
            text: JSON.stringify({
              rolling_summary: "Fim",
              commitments: [],
              objections: [],
              next_action: null,
            }),
          },
        ];
      } else if (enviados < corpos.length) {
        content = [
          {
            type: "tool-call",
            toolCallId: `envio-${enviados}`,
            toolName: "send_message",
            input: JSON.stringify({ body: corpos[enviados] }),
          },
        ];
      } else {
        content = [{ type: "text", text: "Concluído." }];
      }
      return {
        content,
        finishReason: {
          unified: content[0]?.type === "tool-call" ? "tool-calls" : "stop",
          raw: undefined,
        },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      };
    }),
  };
}

async function asUser(user: string, sql: string, args: unknown[]) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ sub: user, role: "authenticated", aal: "aal1" }),
    ]);
    const r = await c.query(sql, args);
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

it("rejeitar com feedback e pedir outra gera sugestão NOVA na mesma revisão, já com o feedback", async () => {
  const f = await replyFixture(pool);
  await pool.query(
    "insert into messages(organization_id,contact_id,conversation_id,channel_session_id,direction,type,status,body,sent_at) values($1,$2,$3,$4,'inbound','text','received','Qual o horário?','2026-09-07T14:00:00Z')",
    [f.org, f.contact, f.conversation, f.channel],
  );
  const prompts: string[] = [],
    contexto = {
      organizationId: f.org,
      conversationId: f.conversation,
      contactId: f.contact,
      channelId: f.channel,
    };

  const primeira = await generateReplyDraft(
    pool,
    deps(["O atendimento começa às oito.", "O atendimento começa às nove da manhã."], prompts),
    contexto,
  );
  expect(primeira.status).toBe("pending");
  expect(primeira.original_body).toContain("oito");

  await asUser(GOV_AGENT_A, "select fn_reply_action($1,$2,$3,'reject',null,$4)", [
    f.org,
    primeira.id,
    primeira.revision,
    FEEDBACK,
  ]);
  const recusada = (
    await pool.query("select status,feedback from ai_reply_drafts where organization_id=$1 and id=$2", [
      f.org,
      primeira.id,
    ])
  ).rows[0];
  expect(recusada.status).toBe("dismissed");
  expect(recusada.feedback).toMatchObject({ decision: "rejected", reason: FEEDBACK });

  // A segunda sugestão sai: mesma linha (uma por contexto), geração nova.
  const segunda = await generateReplyDraft(
    pool,
    deps(["O atendimento começa às nove da manhã."], prompts),
    contexto,
  );
  expect(segunda.id).toBe(primeira.id);
  expect(segunda.generation_token).not.toBe(primeira.generation_token);
  expect(segunda.status).toBe("pending");
  expect(segunda.original_body).toContain("nove da manhã");
  // O que o modelo recebeu na segunda geração carrega o feedback do "Rejeitar".
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain(FEEDBACK);

  // Com sugestão ATIVA, pedir de novo não regera: mesmo corpo, mesma geração.
  const terceira = await generateReplyDraft(
    pool,
    deps(["Texto que não deveria ser gerado."], prompts),
    contexto,
  );
  expect(prompts).toHaveLength(2);
  expect(terceira.status).toBe("pending");
  expect(terceira.generation_token).toBe(segunda.generation_token);
  expect(terceira.original_body).toContain("nove da manhã");
});
