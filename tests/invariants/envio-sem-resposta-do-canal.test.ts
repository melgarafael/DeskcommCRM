import { randomUUID } from "node:crypto";
import http from "node:http";

import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { recoverStuckMessages } from "@/app/api/v1/cron/recover-stuck-messages/route";
import { pgSendLedger, sendWithLedger } from "@/lib/agent-engine/edge/crm/send-ledger";
import { redriveQueued } from "@/lib/agent-engine/edge/crm/session-reconciler";
import { createLogger } from "@/lib/agent-engine/obs/logger";
import { enqueueJob } from "@/lib/agent-engine/queue/queue";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { readServiceBoundarySupabase } from "@/lib/atendimento/origem";
import { FRASES_DE_FALHA } from "@/lib/channels/frases-de-falha";
import type { SendMessageInput } from "@/lib/schemas";
import { idDoEnvioNoWhatsapp } from "@/lib/waha/id-do-envio";
import { dispatchWahaEvent, type WahaPayload } from "@/lib/waha/ingest";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * O PROVEDOR ACEITA E A RESPOSTA SE PERDE: o cliente recebe UMA vez.
 *
 * Tudo aqui é o de produção — handler, `send_ledger`, adapter e cliente HTTP do
 * WhatsApp, ingestão do webhook, cron —, com Postgres real. Só o provedor é
 * controlado: um servidor HTTP local que ACEITA (e conta) a mensagem e depois
 * responde, cala, corta a conexão ou devolve o corpo pela metade.
 *
 * A contagem é do que o provedor aceitou, que é o que o cliente recebe.
 */

vi.mock("@/lib/audit", async (original) => ({ ...(await original<object>()), audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 8,
});
const banco = pgComoSupabase(pool);

const ORG = randomUUID();
const CONTATO = randomUUID();
const SESSAO = randomUUID();
const CONVERSA = randomUUID();
const TELEFONE = "+5511900048210";
const CHAT = "5511900048210@c.us";

type Modo =
  | "responde"
  | "cala"
  | "corta"
  | "corpo_pela_metade"
  | "gateway"
  | "recusa"
  | "erro_do_servidor"
  | "aceita_e_da_500";
let modo: Modo = "responde";
/** O texto do 500 devolvido DEPOIS de aceitar. O primeiro é o do motor GOWS quando a conexão cai. */
const CONEXAO_CAIU = "13 INTERNAL: websocket disconnected before message send returned response";
let textoDo500 = CONEXAO_CAIU;
/** O provedor guarda o que aceitou e responde à consulta por id. */
let guardaHistorico = false;
/** O WhatsApp recusou a mensagem depois de o provedor aceitá-la. */
let marcadaComErro = false;
const aceitas: { text: string; id: string }[] = [];
const vezes = (texto: string) => aceitas.filter((m) => m.text === texto).length;

let provedor: http.Server;

function atende(req: http.IncomingMessage, res: http.ServerResponse) {
  const json = (status: number, corpo: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(corpo));
  };
  if (req.method === "GET" && req.url?.includes("/messages/")) {
    const id = decodeURIComponent(req.url.split("/messages/")[1]!.split("?")[0]!);
    const achada = guardaHistorico ? aceitas.find((m) => m.id === id) : undefined;
    if (!guardaHistorico) return json(400, { message: "store desligado" });
    return achada ? json(200, {
          id: `true_${CHAT}_${achada.id}`,
          ...(marcadaComErro ? { ack: -1, ackName: "ERROR" } : { ack: 1, ackName: "SERVER" }),
        }) : json(404, {});
  }
  if (req.method !== "POST" || req.url !== "/api/sendText") {
    // Consultas de apoio (número, lid): sem resposta útil, o envio segue como hoje.
    return json(404, {});
  }
  let corpo = "";
  req.on("data", (c) => (corpo += c));
  req.on("end", () => {
    if (modo === "recusa") return json(400, { message: "numero invalido" });
    if (modo === "erro_do_servidor") return json(500, { message: "2 UNKNOWN: the store doesn't contain a device JID" });
    const { text, id } = JSON.parse(corpo) as { text: string; id?: string };
    const gravada = {
      text,
      id: id ?? `3EB0${randomUUID().replace(/-/g, "").slice(0, 18).toUpperCase()}`,
    };
    aceitas.push(gravada);
    if (modo === "cala") return;
    if (modo === "corta") return void req.socket.destroy();
    if (modo === "gateway") return json(504, { message: "gateway" });
    if (modo === "aceita_e_da_500")
      return json(500, { statusCode: 500, exception: { message: textoDo500 } });
    if (modo === "corpo_pela_metade") {
      res.writeHead(201, { "content-type": "application/json", "content-length": "400" });
      res.write('{"id":');
      return void setTimeout(() => req.socket.destroy(), 20);
    }
    json(201, { id: `true_${CHAT}_${gravada.id}`, timestamp: 1 });
  });
}

function enviar(texto: string, extra: Partial<HandlerCtx> = {}) {
  return sendMessageHandler(
    banco,
    {
      organization_id: ORG,
      actor: { type: "ai_agent", id: "agente", role: "manager" },
      requestId: `req-${randomUUID()}`,
      ...extra,
    } as HandlerCtx,
    { conversation_id: CONVERSA, type: "text", body: texto } as SendMessageInput,
  );
}

async function novoJob(): Promise<string> {
  const { job } = await enqueueJob(pool, ORG, {
    kind: "inbound_turn",
    leadId: CONTATO,
    payload: { conversation_id: CONVERSA, contact_id: CONTATO, channel_session_id: SESSAO },
    maxAttempts: 5,
  });
  return job.id;
}

/** Um turno do agente pelo caminho de produção: livro de envios e handler. */
function turno(jobId: string, texto: string, seq = 1) {
  return sendWithLedger(
    pgSendLedger(pool),
    { tenantId: ORG, leadId: CONTATO, jobId, seq, body: texto },
    (key, id) =>
      enviar(texto, { internalMessageId: id, idempotencyKey: key } as Partial<HandlerCtx>),
  );
}

async function linha(texto: string) {
  const { rows } = await pool.query<{
    id: string;
    status: string;
    error_code: string | null;
    external_id: string | null;
    error_message: string | null;
  }>(
    "select id, status, error_code, external_id, error_message from messages where organization_id=$1 and body=$2",
    [ORG, texto],
  );
  return rows;
}

/** O eco do webhook da última mensagem que o provedor aceitou. */
async function eco(texto: string, ack: number) {
  const { rows } = await pool.query("select * from channel_sessions where id=$1", [SESSAO]);
  await dispatchWahaEvent(
    banco,
    rows[0],
    {
      event: "message.any",
      session: rows[0].waha_session_name,
      payload: {
        id: `true_${CHAT}_${aceitas.at(-1)!.id}`,
        fromMe: true,
        from: CHAT,
        to: CHAT,
        body: texto,
        timestamp: Math.floor(Date.now() / 1000),
        ack,
      } as WahaPayload,
    } as never,
    "req-eco",
  );
}

/** Uma linha `queued` como o processo que caiu (sem motivo) ou o vigia (com motivo) a encontram. */
async function linhaNaFila(texto: string, metadata: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into messages(id,organization_id,contact_id,conversation_id,channel_session_id,direction,type,status,body,sent_via,sent_at,metadata)
     values($1,$2,$3,$4,$5,'outbound','text','queued',$6,'ai',now(),$7)`,
    [id, ORG, CONTATO, CONVERSA, SESSAO, texto, metadata],
  );
  return id;
}

const vigia = () =>
  redriveQueued(
    pool,
    {
      wahaBaseUrl: process.env.WAHA_API_BASE_URL!,
      wahaApiKey: "chave-de-teste",
      intervalMs: 1000,
      redriveMinAgeMs: 0,
      redriveBatchSize: 10,
      redriveSpacingMs: 1,
    },
    createLogger(),
  );

const varredura = () => recoverStuckMessages(banco, new Date(Date.now() + 11 * 60_000), "req-cron");

beforeAll(async () => {
  const { createAdminClient } = await import("@/lib/supabase/admin");
  vi.mocked(createAdminClient).mockReturnValue(banco as never);

  provedor = http.createServer(atende);
  await new Promise<void>((ok) => provedor.listen(0, "127.0.0.1", ok));
  const { port } = provedor.address() as { port: number };
  vi.stubEnv("WAHA_API_BASE_URL", `http://127.0.0.1:${port}`);
  vi.stubEnv("WAHA_API_KEY", "chave-de-teste");
  // O teto real (15 s) é o do cliente; aqui só o relógio anda mais depressa.
  const original = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => original(Math.min(ms, 1_500)));

  await pool.query(
    "insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Envio','Envio')",
    [ORG],
  );
  await pool.query(
    "insert into contacts(id,organization_id,name,phone_number) values($1,$2,'Cliente',$3)",
    [CONTATO, ORG, TELEFONE],
  );
  await pool.query(
    "insert into channel_sessions(id,organization_id,waha_session_name,status,webhook_secret_encrypted) values($1,$2,$3,'WORKING','\\x00'::bytea)",
    [SESSAO, ORG, `envio-${SESSAO.slice(0, 8)}`],
  );
  await pool.query(
    "insert into conversations(id,organization_id,contact_id,channel_session_id,status,is_group) values($1,$2,$3,$4,'ai_handling',false)",
    [CONVERSA, ORG, CONTATO, SESSAO],
  );
}, 60_000);

afterEach(() => {
  modo = "responde";
  guardaHistorico = false;
  marcadaComErro = false;
  textoDo500 = CONEXAO_CAIU;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  provedor.closeAllConnections();
  await new Promise<void>((ok) => provedor.close(() => ok()));
  await pool.end();
});

describe("o provedor aceitou e a resposta se perdeu", () => {
  it.each(["cala", "corta", "corpo_pela_metade", "gateway", "aceita_e_da_500"] as const)(
    "%s: o job reentregue não manda de novo, nem depois de reescrever a frase",
    async (como) => {
      const texto = `sua consulta foi marcada (${como})`;
      const job = await novoJob();
      modo = como;
      const primeira = await turno(job, texto);
      expect(vezes(texto)).toBe(1);
      const gravada = await linha(texto);

      // A fila volta com o provedor já são: mesmo texto, e a frase refeita pelo modelo.
      modo = "responde";
      const segunda = await turno(job, texto);
      await turno(job, `${texto} — reescrita`);
      expect(vezes(texto) + vezes(`${texto} — reescrita`), "o cliente recebeu duas vezes").toBe(1);
      expect(primeira).toMatchObject({ kind: "failed", permanente: true, incerto: true });
      expect(segunda).toMatchObject({ kind: "failed", incerto: true });
      expect(gravada).toMatchObject([
        {
          status: "failed",
          error_code: "envio_incerto",
          external_id: null,
          // A proposta e a cobrança mostram este texto: nunca o erro cru, que traz endereço interno.
          error_message: FRASES_DE_FALHA.envio_incerto,
        },
      ]);
    },
  );

  it.each(["Execution context was destroyed", "Connection Closed", "websocket not connected", ""])(
    "500 depois do aceite, com o texto %j: dúvida, e o job não repete",
    async (texto500) => {
      const texto = `seu horário é às 10h (${texto500})`;
      const job = await novoJob();
      textoDo500 = texto500;
      modo = "aceita_e_da_500";
      expect(await turno(job, texto)).toMatchObject({ kind: "failed", incerto: true });
      modo = "responde";
      await turno(job, texto);
      expect(vezes(texto)).toBe(1);
    },
  );

  it("o vigia usa a mesma régua: 500 depois do aceite não volta à fila dele", async () => {
    const texto = "passando para lembrar (vigia)";
    await linhaNaFila(texto, { queued_reason: "channel_session_not_working" });
    modo = "aceita_e_da_500";
    await vigia();
    await vigia();
    await vigia();
    expect(vezes(texto)).toBe(1);
  });

  it("o vigia devolve à fila o 500 que prova que nada saiu", async () => {
    const texto = "passando para lembrar (vigia, sem aparelho)";
    await linhaNaFila(texto, { queued_reason: "channel_session_not_working" });
    modo = "erro_do_servidor";
    await vigia();
    modo = "responde";
    await vigia();
    expect(vezes(texto)).toBe(1);
    expect(await linha(texto)).toMatchObject([{ status: "sent" }]);
  });

  it("o provedor guarda histórico: a consulta prova o envio e a linha fica `sent`", async () => {
    const texto = "o boleto segue abaixo (provado)";
    guardaHistorico = true;
    modo = "corta";
    const r = await turno(await novoJob(), texto);
    expect(r.kind).toBe("sent");
    expect(await linha(texto)).toMatchObject([{ status: "sent", external_id: aceitas.at(-1)!.id }]);
    expect(vezes(texto)).toBe(1);
  });

  it("o eco do webhook prova depois: a linha vira `sent`, sem segunda mensagem, e o job não reenvia", async () => {
    const texto = "confirmado para amanhã (eco depois)";
    const job = await novoJob();
    modo = "cala";
    await turno(job, texto);
    // A mensagem era de uma campanha, que já tinha contado a pessoa como falha.
    const campanha = randomUUID();
    await pool.query(
      "insert into campaigns(id,organization_id,name,channel_session_id,base_legal,status) values($1,$2,'Campanha',$3,'consent','running')",
      [campanha, ORG, SESSAO],
    );
    await pool.query(
      "insert into campaign_recipients(organization_id,campaign_id,contact_id,status,eligibility_status,message_id,last_error_code) values($1,$2,$3,'failed','eligible',$4,'envio_incerto')",
      [ORG, campanha, CONTATO, (await linha(texto))[0]!.id],
    );
    const destinatario = async () =>
      (
        await pool.query("select status,last_error_code from campaign_recipients where campaign_id=$1", [campanha])
      ).rows[0];
    await eco(texto, 1);
    expect(await destinatario()).toEqual({ status: "sent", last_error_code: null });
    await pool.query("update messages set status='delivered' where organization_id=$1 and body=$2", [ORG, texto]);
    expect(await destinatario()).toMatchObject({ status: "delivered" });
    await pool.query("update messages set status='sent' where organization_id=$1 and body=$2", [ORG, texto]);
    expect(await linha(texto)).toMatchObject([
      { status: "sent", error_code: null, external_id: aceitas.at(-1)!.id },
    ]);
    modo = "responde";
    expect((await turno(job, texto)).kind).toBe("already_sent");
    expect(vezes(texto)).toBe(1);
  });
});

describe("o processo caiu entre o aceite e a gravação", () => {
  it("a linha `queued` sem desfecho não sai de novo: nem pelo job, nem pelo vigia; o cron a encerra", async () => {
    const texto = "seu pedido saiu (processo caiu)";
    const job = await novoJob();
    // O que o banco guarda quando o processo morre com o pedido no ar: a
    // intenção em `requested` e a mensagem em `queued`, sem motivo de espera.
    const { rows } = await pool.query<{ id: string }>(
      "insert into send_ledger(organization_id,contact_id,job_id,seq,body_hash,status) values($1,$2,$3,1,encode(sha256(convert_to($4,'UTF8')),'hex'),'requested') returning id",
      [ORG, CONTATO, job, texto],
    );
    await pool.query(
      `insert into messages(id,organization_id,contact_id,conversation_id,channel_session_id,direction,type,status,body,sent_via,sent_at,metadata)
       values($1,$2,$3,$4,$5,'outbound','text','queued',$6,'ai',now(),$7)`,
      [rows[0]!.id, ORG, CONTATO, CONVERSA, SESSAO, texto, { idempotency_key: rows[0]!.id }],
    );

    await turno(job, texto);
    await redriveQueued(
      pool,
      {
        wahaBaseUrl: process.env.WAHA_API_BASE_URL!,
        wahaApiKey: "chave-de-teste",
        intervalMs: 1000,
        redriveMinAgeMs: 0,
        redriveBatchSize: 10,
        redriveSpacingMs: 1,
      },
      createLogger(),
    );
    expect(vezes(texto)).toBe(0);

    await recoverStuckMessages(banco, new Date(Date.now() + 11 * 60_000), "req-cron");
    expect(await linha(texto)).toMatchObject([{ status: "failed", error_code: "envio_incerto" }]);
    const { rows: avisos } = await pool.query(
      "select title, body from agent_inbox_items where organization_id=$1 and kind='message_send_stuck'",
      [ORG],
    );
    expect(avisos).toHaveLength(1);
    expect(avisos[0].body).toContain("Nada foi reenviado");

    expect(await turno(job, texto)).toMatchObject({ kind: "failed", incerto: true });
    expect(vezes(texto)).toBe(0);
  });
});

describe("o canal tem a mensagem, marcada com ERRO", () => {
  const RECUSADA = { status: "failed", error_code: "ack_error" };

  it("a consulta não a toma por prova de envio, e o job não repete", async () => {
    const texto = "segue o comprovante (consulta com erro)";
    const job = await novoJob();
    guardaHistorico = true;
    marcadaComErro = true;
    modo = "corta";
    expect(await turno(job, texto)).toMatchObject({ kind: "failed", permanente: true });
    expect(await linha(texto)).toMatchObject([{ ...RECUSADA, external_id: aceitas.at(-1)!.id }]);
    // O eco atrasado, de antes do erro, não a ressuscita.
    await eco(texto, 1);
    expect(await linha(texto)).toMatchObject([RECUSADA]);
    modo = "responde";
    await turno(job, texto);
    expect(vezes(texto)).toBe(1);
  });

  it("o eco com erro não vira `sent`", async () => {
    const texto = "segue o comprovante (eco com erro)";
    modo = "cala";
    await turno(await novoJob(), texto);
    await eco(texto, -1);
    expect(await linha(texto)).toMatchObject([{ ...RECUSADA, external_id: aceitas.at(-1)!.id }]);
  });

  it("a varredura também não", async () => {
    const texto = "segue o comprovante (varredura com erro)";
    const id = await linhaNaFila(texto);
    aceitas.push({ text: texto, id: idDoEnvioNoWhatsapp(id) });
    guardaHistorico = true;
    marcadaComErro = true;
    await varredura();
    expect(await linha(texto)).toMatchObject([{ ...RECUSADA, external_id: aceitas.at(-1)!.id }]);
  });
});

describe("a varredura não toca a mensagem que tem quem a mande", () => {
  // Os motivos que o handler grava quando a linha espera por alguém: o vigia, o reenvio do canal que
  // pediu calma, a credencial que falta e o replay da agenda. Mais o envio que ainda está em voo.
  it.each([
    [{ queued_reason: "channel_session_not_working" }],
    [{ queued_reason: "waha_not_configured" }],
    [{ queued_reason: "zernio_throttled" }],
    [{ adiado_sem_envio: true }],
  ])("%j segue na fila depois do prazo", async (motivo) => {
    const texto = `na fila ${JSON.stringify(motivo)}`;
    await linhaNaFila(texto, motivo);
    await varredura();
    expect(await linha(texto)).toMatchObject([{ status: "queued", error_code: null }]);
  });

  it("sem motivo, mas dentro do prazo do envio em voo: também não", async () => {
    const texto = "ainda em voo";
    await linhaNaFila(texto);
    await recoverStuckMessages(banco, new Date(Date.now() + 9 * 60_000), "req-cron");
    expect(await linha(texto)).toMatchObject([{ status: "queued", error_code: null }]);
  });
});

describe("a varredura diz só o que sabe", () => {
  it("o id do canal já está em outra linha: encerra como enviada, sem o id", async () => {
    const texto = "nota fiscal em anexo (id repetido)";
    const id = await linhaNaFila(texto);
    aceitas.push({ text: texto, id: idDoEnvioNoWhatsapp(id) });
    await pool.query(
      `insert into messages(organization_id,contact_id,conversation_id,channel_session_id,direction,type,status,body,sent_via,sent_at,external_id)
       values($1,$2,$3,$4,'outbound','text','sent','eco antigo','external_device',now(),$5)`,
      [ORG, CONTATO, CONVERSA, SESSAO, idDoEnvioNoWhatsapp(id)],
    );
    guardaHistorico = true;
    await varredura();
    expect(await linha(texto)).toMatchObject([{ status: "sent", external_id: null }]);
  });

  it("atendimento encerrado antes de chamar o canal: a linha diz que não saiu", async () => {
    const texto = "até logo (encerrou no meio)";
    const serviceBoundary = await readServiceBoundarySupabase(banco, ORG, CONVERSA);
    // Encerra a conversa entre a gravação da linha e o corte do envio.
    await pool.query(`
      create function encerra_no_meio() returns trigger language plpgsql as $$
      begin update conversations set status='closed' where id = new.conversation_id; return new; end $$;
      create trigger encerra_no_meio after insert on messages for each row
        when (new.body = '${texto}') execute function encerra_no_meio();`);
    try {
      await expect(enviar(texto, { serviceBoundary })).rejects.toThrow("service_boundary_stale");
    } finally {
      await pool.query("drop function encerra_no_meio() cascade");
      await pool.query("update conversations set status='ai_handling' where id=$1", [CONVERSA]);
    }
    await varredura();
    expect(vezes(texto)).toBe(0);
    expect(await linha(texto)).toMatchObject([{ status: "failed", error_code: "atendimento_mudou" }]);
  });
});

describe("dois trabalhadores ao mesmo tempo", () => {
  it("o mesmo job em dois processos: um envio só", async () => {
    const texto = "olá, posso ajudar? (dois processos)";
    const job = await novoJob();
    await Promise.allSettled([turno(job, texto), turno(job, texto)]);
    expect(vezes(texto)).toBe(1);
  });

  it("os dois leem a mesma falha provada: só um gira a chave e manda", async () => {
    const texto = "retomando (dois depois da falha)";
    const job = await novoJob();
    modo = "erro_do_servidor";
    await turno(job, texto);
    modo = "responde";
    // Os dois já leram a falha antes de qualquer um girar.
    const store = pgSendLedger(pool);
    let chegaram = 0;
    let solta!: () => void;
    const portao = new Promise<void>((ok) => (solta = ok));
    const junto = {
      ...store,
      rotate: async (...args: Parameters<typeof store.rotate>) => {
        if (++chegaram === 2) solta();
        await portao;
        return store.rotate(...args);
      },
    };
    const input = { tenantId: ORG, leadId: CONTATO, jobId: job, seq: 1, body: texto };
    const mandar = () =>
      sendWithLedger(junto, input, (_k, id) => enviar(texto, { internalMessageId: id }));
    await Promise.allSettled([mandar(), mandar()]);
    expect(vezes(texto)).toBe(1);
  });
});

describe("CONTROLES", () => {
  it.each(["recusa", "erro_do_servidor"] as const)(
    "%s: o provedor respondeu que não — repetir continua valendo",
    async (como) => {
      const texto = `lembrete da consulta (${como})`;
      const job = await novoJob();
      modo = como;
      expect((await turno(job, texto)).kind).toBe("failed");
      expect(await linha(texto)).not.toMatchObject([{ error_code: "envio_incerto" }]);
      expect(vezes(texto)).toBe(0);
      modo = "responde";
      expect((await turno(job, texto)).kind).toBe("sent");
      expect(vezes(texto)).toBe(1);
    },
  );

  it("conexão recusada: nada chegou ao provedor — a volta da fila manda", async () => {
    const texto = "bom dia (sem conexão)";
    const job = await novoJob();
    const certo = process.env.WAHA_API_BASE_URL!;
    // Uma porta que acabou de fechar: o sistema recusa a conexão.
    const fechado = http.createServer();
    await new Promise<void>((ok) => fechado.listen(0, "127.0.0.1", ok));
    const { port } = fechado.address() as { port: number };
    await new Promise<void>((ok) => fechado.close(() => ok()));
    vi.stubEnv("WAHA_API_BASE_URL", `http://127.0.0.1:${port}`);
    expect(await turno(job, texto)).toMatchObject({ kind: "failed", permanente: false });
    vi.stubEnv("WAHA_API_BASE_URL", certo);
    expect((await turno(job, texto)).kind).toBe("sent");
    expect(vezes(texto)).toBe(1);
  });

  it("dois envios INTENCIONAIS com o mesmo texto saem os dois, mesmo com o primeiro em dúvida", async () => {
    const texto = "ok, combinado!";
    modo = "cala";
    await enviar(texto);
    modo = "responde";
    expect(await enviar(texto)).toMatchObject({ status: "sent" });
    expect((await turno(await novoJob(), texto)).kind).toBe("sent");
    expect(vezes(texto)).toBe(3);
  });
});
