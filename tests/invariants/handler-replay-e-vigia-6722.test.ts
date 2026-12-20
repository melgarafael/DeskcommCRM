import http from "node:http";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { redriveQueued, type WatchdogConfig } from "@/lib/agent-engine/edge/crm/session-reconciler";
import { createLogger } from "@/lib/agent-engine/obs/logger";
import { AgendaDeferredError } from "@/lib/agenda/protecao-followup";
import type * as Canais from "@/lib/channels";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SendMessageInput } from "@/lib/schemas";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * #6722 (segunda porta) — o REPLAY do handler e o vigia não mandam a mesma
 * linha duas vezes.
 *
 * O #6723 travou o vigia (`redriveQueued`): ele tira `queued_reason` num UPDATE
 * atômico e só a linha que ele travou sai. O handler de envio
 * (`app/api/v1/messages/_handler.ts`), quando chamado de novo com o MESMO id
 * (`internalMessageId` — o replay do agente pelo `send-ledger`, do follow-up,
 * da campanha), achava a linha `queued` pelo `23505` e seguia para o provedor
 * sem travar nada. Vigia e replay sobre a mesma linha, no mesmo minuto: dois
 * envios.
 *
 * Postgres real com o handler de verdade (`pgComoSupabase`) e o vigia de
 * verdade (`pg`). Só o transporte do canal é dublê, e ele fala com o MESMO
 * WAHA-mock que o vigia chama: a contagem é de `/api/sendText` com o texto da
 * mensagem, que é o que o cliente recebe.
 */

const canal = vi.hoisted(() => ({
  /** Lançado no lugar do envio, como o corte `beforeSend` faz com a agenda. */
  adiar: null as Error | null,
  url: "",
}));

vi.mock("@/lib/audit", async (original) => ({ ...(await original<object>()), audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/channels", async (original) => {
  const real = await original<typeof Canais>();
  return {
    ...real,
    getAdapter: (provider: Parameters<typeof real.getAdapter>[0]) => ({
      ...real.getAdapter(provider),
      isConfigured: () => true,
      resolveRecipient: () => "5511900067220@c.us",
      send: async (env: { body?: string; beforeSend?: () => Promise<void> }) => {
        await env.beforeSend?.();
        if (canal.adiar) {
          const e = canal.adiar;
          canal.adiar = null;
          throw e;
        }
        const res = await fetch(`${canal.url}/api/sendText`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ session: "handler-6722", chatId: "5511900067220@c.us", text: env.body }),
        });
        const data = (await res.json()) as { id: { id: string } };
        return { externalId: data.id.id };
      },
    }),
  };
});

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 6,
});
const banco = pgComoSupabase(pool);
const log = createLogger();

const ORG = "67221000-0000-4000-8000-000000000001";
const CONTACT = "67221000-0000-4000-8000-000000000002";
const SESSION = "67221000-0000-4000-8000-000000000003";
const CONV = "67221000-0000-4000-8000-000000000004";

let wahaMock: http.Server;
let wahaPort = 0;
const enviados: string[] = [];
/** Atraso da resposta do `sendText`: o envio que ainda está no provedor. */
let atrasoMs = 0;

const cfg = (): WatchdogConfig => ({
  wahaBaseUrl: `http://127.0.0.1:${wahaPort}`,
  wahaApiKey: "test-key",
  intervalMs: 1000,
  redriveMinAgeMs: 0,
  redriveBatchSize: 10,
  redriveSpacingMs: 1,
});

const recebidas = (texto: string) => enviados.filter((t) => t === texto).length;

/** Espera o provedor RECEBER `texto` (o envio está no ar, ainda sem resposta). */
async function noProvedor(texto: string): Promise<void> {
  for (let i = 0; i < 200 && recebidas(texto) === 0; i++) await new Promise((r) => setTimeout(r, 10));
  expect(recebidas(texto), "o primeiro envio não chegou ao provedor").toBe(1);
}

/** O replay do agente: `send-ledger` chama o handler com o id da linha que já existe. */
function replay(id: string, texto: string, extra: Partial<HandlerCtx> = {}) {
  return sendMessageHandler(
    banco,
    {
      organization_id: ORG,
      actor: { type: "ai_agent", id: "agente-6722", role: "manager" },
      requestId: `req-${id}`,
      internalMessageId: id,
      ...extra,
    } as HandlerCtx,
    { conversation_id: CONV, type: "text", body: texto } as SendMessageInput,
  );
}

let seq = 0;
/** A linha que o primeiro envio deixou esperando o canal, como o handler a grava. */
async function linhaQueEspera(texto: string): Promise<string> {
  seq += 1;
  const id = `67221000-0000-4000-8000-0000000002${String(seq).padStart(2, "0")}`;
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
                           type, direction, status, body, sent_via, sent_at, metadata, created_at)
     values ($1, $2, $3, $4, $5, 'text', 'outbound', 'queued', $6, 'ai', now(),
             '{"queued_reason":"channel_session_not_working"}'::jsonb, now() - interval '2 minutes')`,
    [id, ORG, CONV, SESSION, CONTACT, texto],
  );
  return id;
}

async function statusDe(id: string): Promise<string> {
  const { rows } = await pool.query<{ status: string }>("select status from messages where id = $1", [id]);
  return rows[0]!.status;
}

beforeAll(async () => {
  const { createAdminClient } = await import("@/lib/supabase/admin");
  vi.mocked(createAdminClient).mockReturnValue(banco as never);

  let n = 0;
  wahaMock = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/sendText") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        enviados.push((JSON.parse(body) as { text: string }).text);
        n += 1;
        const id = `3EB0${n}HANDLER6722`;
        setTimeout(() => {
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: { id }, timestamp: 1 }));
        }, atrasoMs);
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => wahaMock.listen(0, "127.0.0.1", resolve));
  const addr = wahaMock.address();
  wahaPort = typeof addr === "object" && addr !== null ? addr.port : 0;
  canal.url = `http://127.0.0.1:${wahaPort}`;

  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'handler-6722', 'Handler 6722', 'Handler 6722') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number)
     values ($1, $2, 'Cliente 6722', '+5511900067220') on conflict (id) do nothing`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1, $2, 'handler-6722', 'WORKING', '\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1, $2, $3, $4, 'open', false) on conflict (id) do nothing`,
    [CONV, ORG, CONTACT, SESSION],
  );
}, 60_000);

afterAll(async () => {
  await new Promise<void>((resolve) => wahaMock.close(() => resolve()));
  await pool.end();
});

describe("#6722 — o replay do handler e o vigia não mandam a mesma linha duas vezes", () => {
  it("o replay está no provedor e o vigia passa: o cliente recebe 1 vez", async () => {
    const texto = "seu pedido foi aprovado (replay no ar, vigia passa)";
    const id = await linhaQueEspera(texto);
    atrasoMs = 400;
    try {
      const envio = replay(id, texto);
      await noProvedor(texto);
      await redriveQueued(pool, cfg(), log);
      await envio;
    } finally {
      atrasoMs = 0;
    }
    expect(recebidas(texto), "o vigia reenviou a linha que o replay estava mandando").toBe(1);
    expect(await statusDe(id)).toBe("sent");
  });

  it("o vigia está no provedor e o replay chega: o cliente recebe 1 vez", async () => {
    const texto = "sua consulta está confirmada (vigia no ar, replay chega)";
    const id = await linhaQueEspera(texto);
    atrasoMs = 400;
    let devolvida;
    try {
      const vigia = redriveQueued(pool, cfg(), log);
      await noProvedor(texto);
      devolvida = await replay(id, texto);
      await vigia;
    } finally {
      atrasoMs = 0;
    }
    expect(recebidas(texto), "o replay reenviou a linha que o vigia estava mandando").toBe(1);
    // Perdeu a corrida: devolve a linha sem mandar; o agente reagenda pelo `queued`.
    expect(devolvida.status).toBe("queued");
    expect(await statusDe(id)).toBe("sent");
  });

  it("CONTROLE: sem o vigia, o replay da linha que esperava o canal sai uma vez", async () => {
    const texto = "retomando seu atendimento (só o replay)";
    const id = await linhaQueEspera(texto);
    expect((await replay(id, texto)).status).toBe("sent");
    expect(recebidas(texto)).toBe(1);
    await redriveQueued(pool, cfg(), log);
    expect(recebidas(texto)).toBe(1);
    expect(await statusDe(id)).toBe("sent");
  });

  it("CONTROLE: o envio adiado pela agenda (não saiu) sai no replay seguinte, uma vez", async () => {
    const texto = "lembrete do retorno (adiado pela agenda)";
    const id = "67221000-0000-4000-8000-000000000399";
    canal.adiar = new AgendaDeferredError({ motivo: "compromisso_proximo" } as never);
    await expect(replay(id, texto)).rejects.toBeInstanceOf(AgendaDeferredError);
    expect(recebidas(texto)).toBe(0);
    expect(await statusDe(id)).toBe("queued");
    // O vigia não manda o que a agenda adiou.
    await redriveQueued(pool, cfg(), log);
    expect(recebidas(texto)).toBe(0);
    expect((await replay(id, texto)).status).toBe("sent");
    expect(recebidas(texto)).toBe(1);
  });

  it("CONTROLE: quem já travou a linha (reenvio manual, desacelerado) manda pelo handler", async () => {
    const texto = "segue o boleto (reenvio que já travou a linha)";
    const id = await linhaQueEspera(texto);
    // O que `retry/route.ts` e `reenvio-desacelerado.handler.ts` fazem antes de chamar o handler.
    await pool.query("update messages set metadata = metadata - 'queued_reason' where id = $1", [id]);
    expect((await replay(id, texto, { linhaJaTravada: true })).status).toBe("sent");
    expect(recebidas(texto)).toBe(1);
  });
});
