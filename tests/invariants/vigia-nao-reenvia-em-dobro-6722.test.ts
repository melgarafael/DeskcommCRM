import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { redriveQueued, type WatchdogConfig } from "@/lib/agent-engine/edge/crm/session-reconciler";
import { createLogger } from "@/lib/agent-engine/obs/logger";

/**
 * #6722 — o vigia (`redriveQueued`) não pode mandar de novo o que já saiu ou
 * está saindo. Envio em dobro é pior que não-envio.
 *
 * O envio normal (`app/api/v1/messages/_handler.ts`) grava a linha em `queued`,
 * chama o provedor e só DEPOIS marca `sent`. Uma linha `queued` sem
 * `queued_reason` é, portanto, um envio em voo (ou que saiu e não foi marcado).
 * Quem deixa a linha parada de propósito, sem chamar o provedor, carimba o
 * motivo (`channel_session_not_working`, `*_not_configured`, desaceleração).
 * É só essa que o vigia pode pegar — e pegar uma vez só.
 *
 * Banco real e WAHA-mock: a contagem é de chamadas a `/api/sendText` com o
 * texto da mensagem, que é o que o cliente recebe.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:invariants` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 4,
});
const log = createLogger();

const ORG = "67220000-0000-4000-8000-000000000001";
const CONTACT = "67220000-0000-4000-8000-000000000002";
const SESSION = "67220000-0000-4000-8000-000000000003";
const CONV = "67220000-0000-4000-8000-000000000004";
const WAHA_SESSION_NAME = "vigia-6722";

let wahaMock: http.Server;
let wahaPort = 0;
const enviados: string[] = [];
/** Atraso da resposta do `sendText` — é o "envio lento" do provedor. */
let atrasoMs = 0;

const cfg = (): WatchdogConfig => ({
  wahaBaseUrl: `http://127.0.0.1:${wahaPort}`,
  wahaApiKey: "test-key",
  intervalMs: 1000,
  redriveMinAgeMs: 0,
  redriveBatchSize: 10,
  redriveSpacingMs: 1,
});

/** O que o cliente recebeu com este texto. */
const recebidas = (texto: string) => enviados.filter((t) => t === texto).length;

/** O `adapter.send` do handler: a mesma chamada ao provedor que o vigia faz. */
async function envioDoHandler(texto: string): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${wahaPort}/api/sendText`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session: WAHA_SESSION_NAME, chatId: "5511900006722@c.us", text: texto }),
  });
  expect(res.ok).toBe(true);
}

let seq = 0;
async function linhaQueued(texto: string, metadata: Record<string, unknown>, externalId: string | null = null) {
  seq += 1;
  const id = `67220000-0000-4000-8000-0000000001${String(seq).padStart(2, "0")}`;
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
                           type, direction, status, body, sent_via, sent_at, metadata, external_id, created_at)
     values ($1, $2, $3, $4, $5, 'text', 'outbound', 'queued', $6, 'automation', now(), $7::jsonb, $8,
             now() - interval '2 minutes')`,
    [id, ORG, CONV, SESSION, CONTACT, texto, JSON.stringify(metadata), externalId],
  );
  return id;
}

async function statusDe(id: string): Promise<string> {
  const { rows } = await pool.query<{ status: string }>("select status from messages where id = $1", [id]);
  return rows[0]!.status;
}

beforeAll(async () => {
  wahaMock = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/sendText") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        enviados.push((JSON.parse(body) as { text: string }).text);
        setTimeout(() => {
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: { id: `3EB0${enviados.length}VIGIA6722` }, timestamp: 1 }));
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

  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'vigia-6722', 'Vigia 6722', 'Vigia 6722') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number)
     values ($1, $2, 'Cliente 6722', '+5511900006722') on conflict (id) do nothing`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1, $2, $3, 'WORKING', '\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG, WAHA_SESSION_NAME],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1, $2, $3, $4, 'open', false) on conflict (id) do nothing`,
    [CONV, ORG, CONTACT, SESSION],
  );
});

afterAll(async () => {
  await new Promise<void>((resolve) => wahaMock.close(() => resolve()));
  await pool.end();
});

describe("#6722 — o vigia não manda duas vezes a mesma mensagem", () => {
  it("envio lento: o handler ainda espera o provedor e o vigia passa — o cliente recebe 1 vez", async () => {
    const texto = "seu pedido saiu para entrega (envio lento)";
    const id = await linhaQueued(texto, {});
    atrasoMs = 400;
    try {
      // O handler já chamou o provedor e ainda não voltou para marcar `sent`.
      const emVoo = envioDoHandler(texto);
      await new Promise((r) => setTimeout(r, 50));
      await redriveQueued(pool, cfg(), log);
      await emVoo;
    } finally {
      atrasoMs = 0;
    }
    await pool.query("update messages set status = 'sent' where id = $1 and status = 'queued'", [id]);
    expect(recebidas(texto), "o vigia reenviou um envio que só estava lento").toBe(1);
  });

  it("o provedor aceitou e a marcação de `sent` falhou: dois tiques do vigia não reenviam", async () => {
    const texto = "confirmamos seu agendamento (sent não gravado)";
    await linhaQueued(texto, {});
    await envioDoHandler(texto); // saiu; o UPDATE para `sent` nunca aconteceu
    await redriveQueued(pool, cfg(), log);
    await redriveQueued(pool, cfg(), log);
    expect(recebidas(texto), "o vigia reenviou o que o provedor já tinha aceitado").toBe(1);
  });

  it("linha `queued` com `external_id` já foi aceita pelo provedor: não sai de novo", async () => {
    const texto = "boleto enviado (já tem external_id)";
    await linhaQueued(texto, { queued_reason: "channel_session_not_working" }, "3EB0JAACEITA6722");
    await redriveQueued(pool, cfg(), log);
    expect(recebidas(texto)).toBe(0);
  });

  it("timeout: o provedor recebeu e respondeu depois do prazo — dois tiques, o cliente recebe 1 vez", async () => {
    const texto = "sua nota fiscal foi emitida (resposta depois do prazo)";
    const id = await linhaQueued(texto, { queued_reason: "channel_session_not_working" });
    const prazoCurto: WatchdogConfig = { ...cfg(), redriveTimeoutMs: 100 };
    atrasoMs = 400; // o mock grava o envio na chegada e só responde depois do prazo
    try {
      await redriveQueued(pool, prazoCurto, log);
      await redriveQueued(pool, prazoCurto, log);
    } finally {
      atrasoMs = 0;
    }
    expect(recebidas(texto), "o vigia reenviou depois de um timeout em que o provedor já tinha recebido").toBe(1);
    // Parada e sem motivo: quem a leva à Central é o `recover-stuck-messages`.
    const { rows } = await pool.query<{ status: string; queued_reason: string | null }>(
      "select status, metadata->>'queued_reason' as queued_reason from messages where id = $1",
      [id],
    );
    expect(rows[0]).toEqual({ status: "queued", queued_reason: null });
  });

  it("CONTROLE: a que esperava o canal (com motivo) sai uma vez — e dois vigias ao mesmo tempo não a dobram", async () => {
    const texto = "bom dia! retomando seu atendimento (esperava o canal)";
    const id = await linhaQueued(texto, { queued_reason: "channel_session_not_working" });
    atrasoMs = 200;
    try {
      await Promise.all([redriveQueued(pool, cfg(), log), redriveQueued(pool, cfg(), log)]);
    } finally {
      atrasoMs = 0;
    }
    expect(recebidas(texto), "a mensagem que esperava o canal não saiu").toBeGreaterThan(0);
    expect(recebidas(texto), "dois vigias mandaram a mesma linha").toBe(1);
    expect(await statusDe(id)).toBe("sent");
    await redriveQueued(pool, cfg(), log);
    expect(recebidas(texto)).toBe(1);
  });

  it("CONTROLE: o provedor recusou — a linha volta a esperar com o motivo e o tique seguinte a manda", async () => {
    const texto = "lembrete da consulta (provedor recusou uma vez)";
    const id = await linhaQueued(texto, { queued_reason: "channel_session_not_working" });
    const original = wahaMock.listeners("request")[0] as http.RequestListener;
    wahaMock.removeAllListeners("request");
    wahaMock.on("request", (req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(503);
        res.end();
      });
    });
    try {
      await redriveQueued(pool, cfg(), log);
    } finally {
      wahaMock.removeAllListeners("request");
      wahaMock.on("request", original);
    }
    expect(await statusDe(id)).toBe("queued");
    await redriveQueued(pool, cfg(), log);
    expect(recebidas(texto)).toBe(1);
    expect(await statusDe(id)).toBe("sent");
  });
});
