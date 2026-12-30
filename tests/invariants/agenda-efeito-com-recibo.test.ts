/**
 * O COMPROMISSO E O RECIBO NO MESMO COMMIT (migration 9846), com as ferramentas de verdade
 * sobre o Postgres de verdade.
 *
 * Cada caso interrompe a operação num ponto e repete o MESMO pedido com a mesma chave. O que se
 * exige é sempre o mesmo: um compromisso só, e a repetição respondendo o que a primeira diria.
 */
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const servidor = vi.hoisted(() => ({ db: {} as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => servidor.db }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => true }));

import type { SupabaseClient } from "@supabase/supabase-js";

import { hashDoCorpo } from "@/lib/api/idempotency";
import { crmBookAppointment, crmFindAndBookAppointment, crmRescheduleAppointment } from "@/lib/mcp/tools/agendamento";
import type { McpContext } from "@/lib/mcp/types";
import { pgComoSupabase } from "../pg-como-supabase";

if (!process.env.TEST_DB_CONTAINER) throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db`");
const conexao: pg.PoolConfig = {
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 8,
  // Datas como texto ISO, como no PostgREST: é o que as ferramentas leem.
  types: {
    getTypeParser: ((oid: number, formato?: "text" | "binary") =>
      oid === 1184
        ? (v: string) => v.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")
        : pg.types.getTypeParser(oid, formato as "text")) as typeof pg.types.getTypeParser,
  },
};
const pool = new pg.Pool(conexao);
/** Consulta que não acha nada, qualquer que seja o filtro. */
const vazia: unknown = new Proxy({}, {
  get: (_alvo, p) => (p === "then" ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok) : () => vazia),
});
/**
 * Dois limites do adaptador, contornados aqui: ele não traduz `!inner`, que só a leitura de responsáveis
 * adicionais usa (aqui ninguém tem um), e não abre em linhas a função que devolve tabela.
 */
function bancoSobre(p: pg.Pool): SupabaseClient {
  const cru = pgComoSupabase(p);
  return {
    from: (tabela: string) => (tabela === "calendar_appointment_responsibles" ? vazia : cru.from(tabela)),
    rpc: async (nome: never, args: { p_org: string; p_owner: string }) =>
      nome === "fn_agenda_conexoes_google_do_dono"
        ? { data: (await p.query(`select * from public.fn_agenda_conexoes_google_do_dono($1, $2)`, [args.p_org, args.p_owner])).rows, error: null }
        : cru.rpc(nome, args as never),
  } as unknown as SupabaseClient;
}
const banco = bancoSobre(pool);

const ORG = "9841aaaa-0000-4000-8000-000000000001";
const OUTRA_ORG = "9841bbbb-0000-4000-8000-000000000001";
const pessoa = (n: number) => `9841aaaa-0000-4000-8000-0000000000a${n}`;
const [GERENTE, ATENDE, NUNCA_LIDO, SALA1, SALA2] = [1, 2, 3, 4, 5].map(pessoa) as [string, string, string, string, string];
const CONTATO = "9841aaaa-0000-4000-8000-0000000000c1";
const EXAME = "9841aaaa-0000-4000-8000-0000000000e1";
const TOKEN = "9841aaaa-0000-4000-8000-0000000000f1";
const ENDPOINT = "/api/v1/agenda/agendamentos";

/** Uma terça-feira, daqui a pelo menos sete dias, e um dia diferente para cada caso. */
let semana = 0;
function proximaTerca(): string {
  semana += 1;
  const d = new Date(Date.now() + 7 * 86_400_000);
  d.setUTCDate(d.getUTCDate() + ((2 - d.getUTCDay() + 7) % 7) + semana * 7);
  return d.toISOString().slice(0, 10);
}

beforeAll(async () => {
  servidor.db = banco;
  const jornada = JSON.stringify({
    timezone: "America/Sao_Paulo",
    windows: [1, 2, 3, 4, 5].map((dow) => ({ dow, start: "09:00", end: "18:00" })),
  });
  const pessoas = [GERENTE, ATENDE, NUNCA_LIDO, SALA1, SALA2];
  for (const [i, u] of pessoas.entries()) await pool.query(`insert into auth.users (id, email) values ($1, $2)`, [u, `p${i}-9841@invariant.test`]);
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
     values ($1, 'inv-9841', 'Org 9841', 'Org 9841'), ($2, 'inv-9841-b', 'Org B', 'Org B')`,
    [ORG, OUTRA_ORG],
  );
  for (const u of pessoas) {
    await pool.query(`insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ($1, $2, $3, now())`, [
      u, ORG, u === GERENTE ? "manager" : "agent",
    ]);
    await pool.query(
      `insert into public.attendant_availability (organization_id, user_id, is_available, schedule) values ($1, $2, true, $3)
       on conflict (organization_id, user_id) do update set schedule = excluded.schedule, is_available = true`,
      [ORG, u, jornada],
    );
  }
  await pool.query(
    `insert into public.calendar_event_types (organization_id, name, slug, duration_minutes, minimum_notice_minutes, booking_window_days, default_owner_user_id)
     values ($1, 'Visita', 'visita', 30, 60, 365, $2), ($1, 'Visita sem agenda lida', 'visita-nunca-lida', 30, 60, 365, $3)`,
    [ORG, ATENDE, NUNCA_LIDO],
  );
  await pool.query(
    `insert into public.calendar_connections (organization_id, user_id, provider, account_email, status)
     values ($1, $2, 'google_calendar', 'nunca-lida@invariant.test', 'healthy')`,
    [ORG, NUNCA_LIDO],
  );
  await pool.query(`insert into public.contacts (id, organization_id, name, phone_number) values ($1, $2, 'Contato 9841', '+5511900009841')`, [CONTATO, ORG]);
  // O serviço confere no banco se o token de quem marca vale.
  await pool.query(
    `insert into public.api_tokens (id, organization_id, created_by, name, prefix, token_hash, scopes)
     values ($1, $2, $3, 'integração', 'inv-9841', '\\x9841', '["mcp:read","mcp:write","role:ai_operator"]')`,
    [TOKEN, ORG, GERENTE],
  );
  // Serviço com DUAS salas de lugar único e dois profissionais: a repetição tem para onde ir.
  await pool.query(
    `insert into public.calendar_event_types (id, organization_id, name, slug, duration_minutes, minimum_notice_minutes, booking_window_days)
     values ($1, $2, 'Exame', 'exame-9841', 30, 60, 365)`,
    [EXAME, ORG],
  );
  const salas = [randomUUID(), randomUUID()];
  for (const [i, s] of salas.entries())
    await pool.query(`insert into public.calendar_resources (id, organization_id, name, capacity, kind) values ($1, $2, $3, 1, 'space')`, [s, ORG, `Sala ${i}`]);
  await pool.query(`select public.fn_calendar_service_configure($1, $2, $3)`, [
    ORG,
    JSON.stringify({ type: "user", id: GERENTE }),
    JSON.stringify({
      event_type_id: EXAME, expected_revision: 1, service_enabled: true, is_active: true, booking_mode: "individual",
      requires_confirmation: false, service_timezone: "America/Sao_Paulo", service_publication_mode: "none",
      schedule: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, timing_kind: "window", start_minute: 540, end_minute: 1080, duration_minutes: 30 })),
      professionals: [SALA1, SALA2], resources: salas.map((resource_id) => ({ resource_id, units: 1 })), calendar_sources: [],
    }),
  ]);
});

afterAll(async () => {
  await pool.end();
});

type Resposta = Record<string, unknown> & { compromisso?: { id: string } };
const ctx = (chave: string | undefined, supabase: SupabaseClient = banco): McpContext => ({
  organizationId: ORG,
  role: "ai_operator",
  actor: { type: "ai_agent", id: "integracao", role: "ai_operator", api_token_id: TOKEN },
  apiTokenId: TOKEN,
  requestId: randomUUID(),
  supabase,
  ...(chave ? { idempotencyKey: chave } : {}),
});
const consultarEMarcar = async (slug: string, dia: string, c: McpContext) =>
  (await crmFindAndBookAppointment.handler({ event_type_slug: slug, dia, horario: "14:00", contact_id: CONTATO }, c)) as Resposta;
const marcar = async (slug: string, dia: string, c: McpContext) =>
  (await crmBookAppointment.handler({ event_type_slug: slug, starts_at: `${dia}T14:00:00-03:00`, contact_id: CONTATO }, c)) as Resposta;

const compromissos = async (dia: string) =>
  (await pool.query(`select id, starts_at from public.calendar_appointments where organization_id = $1 and (starts_at at time zone 'America/Sao_Paulo')::date = $2`, [ORG, dia]))
    .rows as Array<{ id: string; starts_at: Date }>;
/** O que o relógio faria: a reserva que ninguém concluiu venceu. */
const vencerReservas = (chave: string) =>
  pool.query(`update public.idempotency_keys set expires_at = now() - interval '1 second' where key = $1 and status_code is null`, [chave]);

/** O processo que morre depois do commit do compromisso: nada mais que ele escreva na chave chega ao banco. */
function morreDepoisDoEfeito(): { db: SupabaseClient; ligar: () => void } {
  let morto = false;
  const db = {
    from: (tabela: string) => {
      const t = banco.from(tabela);
      if (tabela !== "idempotency_keys") return t;
      const nada: unknown = new Proxy({}, {
        get: (_a, p) => (p === "then" ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "conexão perdida" } }).then(ok) : () => nada),
      });
      return Object.assign(Object.create(null), t, { update: (p: never) => (morto ? nada : t.update(p)) });
    },
    rpc: banco.rpc,
  } as unknown as SupabaseClient;
  return { db, ligar: () => (morto = true) };
}

/** Roda `acao` com a gravação do recibo falhando depois do efeito, e deixa o banco como a queda o deixaria. */
async function comQuedaDepoisDoEfeito(chave: string, acao: (c: McpContext) => Promise<Resposta>): Promise<Resposta> {
  const { db, ligar } = morreDepoisDoEfeito();
  servidor.db = db;
  ligar();
  try {
    return await acao(ctx(chave));
  } finally {
    servidor.db = banco;
    await vencerReservas(chave);
  }
}

describe("queda entre o compromisso e o recibo", () => {
  it.each([
    ["consultar e marcar", "visita", consultarEMarcar],
    ["marcar", "visita", marcar],
    ["consultar e marcar com duas salas livres", "exame-9841", consultarEMarcar],
    ["marcar com duas salas livres", "exame-9841", marcar],
  ])("%s: a repetição devolve o MESMO compromisso, e só existe um", async (_caso, slug, acao) => {
    const [chave, dia] = [randomUUID(), proximaTerca()];
    const primeira = await comQuedaDepoisDoEfeito(chave, (c) => acao(slug, dia, c));
    expect(primeira.marcado, JSON.stringify(primeira)).toBe(true);

    const repetida = await acao(slug, dia, ctx(chave));
    expect(repetida, JSON.stringify(repetida)).toMatchObject({ marcado: true, compromisso: { id: primeira.compromisso!.id } });
    expect(await compromissos(dia)).toHaveLength(1);
  });

  it("remarcar: a repetição não desfaz a mudança que a equipe fez depois", async () => {
    const [chave, dia, outroDia, daEquipe] = [randomUUID(), proximaTerca(), proximaTerca(), proximaTerca()];
    const id = (await marcar("visita", dia, ctx(undefined))).compromisso!.id;
    const remarcar = async (c: McpContext) =>
      (await crmRescheduleAppointment.handler({ appointment_id: id, new_starts_at: `${outroDia}T14:00:00-03:00` }, c)) as Resposta;

    const primeira = await comQuedaDepoisDoEfeito(chave, remarcar);
    expect(primeira.remarcado).toBe(true);
    await crmRescheduleAppointment.handler({ appointment_id: id, new_starts_at: `${daEquipe}T15:00:00-03:00` }, ctx(undefined));

    expect(await remarcar(ctx(chave))).toMatchObject({ remarcado: true, compromisso: { id } });
    expect(await compromissos(daEquipe)).toHaveLength(1);
    expect(await compromissos(outroDia)).toHaveLength(0);
  });

  it("remarcar um serviço: a repetição não expõe a linha interna do banco", async () => {
    const [chave, dia, outroDia] = [randomUUID(), proximaTerca(), proximaTerca()];
    const id = (await marcar("exame-9841", dia, ctx(undefined))).compromisso!.id;
    const remarcar = async (c: McpContext) =>
      (await crmRescheduleAppointment.handler({ appointment_id: id, new_starts_at: `${outroDia}T14:00:00-03:00` }, c)) as Resposta;
    const primeira = await comQuedaDepoisDoEfeito(chave, remarcar);
    expect(await remarcar(ctx(chave))).toEqual(primeira);
    expect(primeira.compromisso).not.toHaveProperty("service_operation_request");
  });
});

describe("a ressalva da agenda externa é a mesma na repetição", () => {
  it.each([
    ["nunca lida", "visita-nunca-lida", true],
    ["sem agenda externa pendente", "visita", false],
  ])("%s: campo e mensagem iguais, com e sem queda", async (_caso, slug, valor) => {
    for (const cair of [false, true]) {
      const [chave, dia] = [randomUUID(), proximaTerca()];
      const acao = (c: McpContext) => consultarEMarcar(slug, dia, c);
      const primeira = cair ? await comQuedaDepoisDoEfeito(chave, acao) : await acao(ctx(chave));
      const repetida = await acao(ctx(chave));
      expect(primeira).toMatchObject({ marcado: true, aguarda_confirmacao: false, agenda_externa_nunca_lida: valor });
      expect(repetida).toEqual(primeira);
      expect(String(repetida.mensagem ?? "").includes("nunca foi sincronizada")).toBe(valor);
    }
  });

  it("num serviço com salas, o valor também é o da hora em que marcou", async () => {
    const [chave, dia] = [randomUUID(), proximaTerca()];
    const primeira = await consultarEMarcar("exame-9841", dia, ctx(chave));
    const repetida = await consultarEMarcar("exame-9841", dia, ctx(chave));
    expect(typeof primeira.agenda_externa_nunca_lida).toBe("boolean");
    expect(repetida.agenda_externa_nunca_lida).toBe(primeira.agenda_externa_nunca_lida);
    expect(repetida.mensagem).toBe(primeira.mensagem);
  });

  it("recibo gravado por versão anterior: o campo é omitido, e nunca vira false", async () => {
    const [chave, dia] = [randomUUID(), proximaTerca()];
    await consultarEMarcar("visita-nunca-lida", dia, ctx(chave));
    await pool.query(`update public.idempotency_keys set response_body = response_body - 'agenda_externa_nunca_lida' where key = $1`, [chave]);
    const repetida = await consultarEMarcar("visita-nunca-lida", dia, ctx(chave));
    expect(repetida.marcado).toBe(true);
    expect(repetida).not.toHaveProperty("agenda_externa_nunca_lida");
  });
});

describe("reserva vencida e tentativa atrasada", () => {
  /** Segura a escrita da agenda da primeira tentativa até `soltar`. */
  function escritaSegurada() {
    let soltar = () => {};
    let chegou = () => {};
    const aCaminho = new Promise<void>((ok) => (chegou = ok));
    const espera = new Promise<void>((ok) => (soltar = ok));
    const db = {
      from: (t: string) => banco.from(t),
      rpc: async (nome: string, args: never) => {
        if (/^fn_agenda_com_recibo$|^fn_calendar_service_book$|^fn_appointment_change$/.test(nome)) {
          chegou();
          await espera;
        }
        return banco.rpc(nome as never, args);
      },
    } as unknown as SupabaseClient;
    return { db, aCaminho, soltar: () => soltar() };
  }

  it.each([["visita"], ["exame-9841"]])("%s: a atrasada não grava um segundo compromisso nem mexe no recibo", async (slug) => {
    const [chave, dia] = [randomUUID(), proximaTerca()];
    const { db, aCaminho, soltar } = escritaSegurada();
    const atrasada = consultarEMarcar(slug, dia, ctx(chave, db));
    await aCaminho;
    await vencerReservas(chave);
    const segunda = await consultarEMarcar(slug, dia, ctx(chave));
    expect(segunda.marcado, JSON.stringify(segunda)).toBe(true);
    soltar();

    expect(await atrasada).toMatchObject({ marcado: true, compromisso: { id: segunda.compromisso!.id } });
    expect(await compromissos(dia)).toHaveLength(1);
    const { rows } = await pool.query(`select response_body->>'id' as id from public.idempotency_keys where key = $1`, [chave]);
    expect(rows).toEqual([{ id: segunda.compromisso!.id }]);
  });

  it("sem conseguir reservar a chave, nada é marcado", async () => {
    const dia = proximaTerca();
    servidor.db = {
      from: (t: string) => {
        const c = banco.from(t);
        return Object.assign(Object.create(null), { select: c.select, update: c.update, insert: async () => ({ error: { message: "sem escrita", code: "25006" } }) });
      },
    };
    try {
      await expect(marcar("visita", dia, ctx(randomUUID()))).rejects.toThrow("reserva_da_chave_falhou");
    } finally {
      servidor.db = banco;
    }
    expect(await compromissos(dia)).toHaveLength(0);
  });
});

describe("recibo com status de recusa", () => {
  it("marcar e remarcar respondem recusa, e nunca sucesso", async () => {
    const [chave, dia] = [randomUUID(), proximaTerca()];
    const id = (await marcar("visita", dia, ctx(undefined))).compromisso!.id;
    const novo = { appointment_id: id, new_starts_at: `${proximaTerca()}T14:00:00-03:00` };
    const pedido = { event_type_slug: "visita", starts_at: `${proximaTerca()}T14:00:00-03:00`, contact_id: CONTATO };
    const recusada = (endpoint: string, corpo: unknown) =>
      pool.query(
        `insert into public.idempotency_keys (organization_id, key, endpoint, request_hash, status_code, response_body, expires_at)
         values ($1, $2, $3, decode($4, 'hex'), 409, '{"codigo":"conflict","mensagem":"mudou"}', now() + interval '1 hour')`,
        [ORG, chave, endpoint, hashDoCorpo(corpo)],
      );
    await recusada(ENDPOINT, pedido);
    await recusada(`${ENDPOINT}/:id`, { id, starts_at: novo.new_starts_at });
    expect(await crmBookAppointment.handler(pedido, ctx(chave))).toMatchObject({ marcado: false, motivo: "conflict" });
    expect(await crmRescheduleAppointment.handler(novo, ctx(chave))).toMatchObject({ remarcado: false, motivo: "conflict" });
  });
});

describe("Protocolo DeskLabs: a chave é da operação", () => {
  const doProtocolo = (chave: string, supabase?: SupabaseClient): McpContext => ({
    ...ctx(chave, supabase),
    protocolo: { idempotency_key: chave } as McpContext["protocolo"],
  });

  it("marcar e remarcar ao mesmo tempo com a mesma chave: só uma acontece", async () => {
    for (let vez = 0; vez < 5; vez += 1) {
      const [chave, dia, novoDia, outroDia] = [randomUUID(), proximaTerca(), proximaTerca(), proximaTerca()];
      const id = (await marcar("visita", dia, ctx(undefined))).compromisso!.id;
      const [marcada, remarcada] = await Promise.all([
        marcar("visita", novoDia, doProtocolo(chave)),
        crmRescheduleAppointment.handler({ appointment_id: id, new_starts_at: `${outroDia}T14:00:00-03:00` }, doProtocolo(chave)) as Promise<Resposta>,
      ]);
      expect([marcada.marcado, remarcada.remarcado].filter(Boolean)).toHaveLength(1);
      expect((await compromissos(novoDia)).length + (await compromissos(outroDia)).length).toBe(1);
      expect([marcada.motivo, remarcada.motivo]).toContain("idempotency_conflict");
      const { rows } = await pool.query(`select 1 from public.idempotency_keys where key = $1 and status_code is not null`, [chave]);
      expect(rows).toHaveLength(1);
    }
  });

  it("a recusa fica guardada e encerra a chave, numa linha que a versão anterior não lê como viva", async () => {
    const [chave, dia] = [randomUUID(), proximaTerca()];
    const ocupa = (await marcar("visita", dia, ctx(undefined))).compromisso!.id;
    const recusada = await consultarEMarcar("visita", dia, doProtocolo(chave));
    expect(recusada.marcado).toBe(false);
    const { rows } = await pool.query(`select status_code, expires_at <= now() as vencida from public.idempotency_keys where key = $1`, [chave]);
    expect(rows).toEqual([{ status_code: expect.any(Number), vencida: true }]);
    expect(rows[0].status_code).toBeGreaterThanOrEqual(400);

    await pool.query(`update public.calendar_appointments set status = 'cancelled', cancelled_at = now(), cancellation_reason = 'teste' where id = $1`, [ocupa]);
    expect(await consultarEMarcar("visita", dia, doProtocolo(chave))).toMatchObject({ marcado: false, motivo: recusada.motivo });
    expect(await compromissos(dia)).toHaveLength(1);
  });
});

describe("falha passageira do banco não encerra a chave", () => {
  it("o tipo de atendimento que não pôde ser lido não é tipo inexistente: a repetição marca e remarca", async () => {
    const falhou: unknown = new Proxy({}, {
      get: (_a, p) => (p === "then" ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "canceling statement", code: "57014" } }).then(ok) : () => falhou),
    });
    const semTipos = { from: (t: string) => (t === "calendar_event_types" ? falhou : banco.from(t)), rpc: banco.rpc } as unknown as SupabaseClient;
    const [dia, outroDia] = [proximaTerca(), proximaTerca()];
    const doProtocolo = (chave: string, db: SupabaseClient): McpContext => ({ ...ctx(chave, db), protocolo: { idempotency_key: chave } as McpContext["protocolo"] });

    const chaveDeMarcar = randomUUID();
    expect(await marcar("visita", dia, doProtocolo(chaveDeMarcar, semTipos))).toMatchObject({ marcado: false, motivo: "internal_error" });
    const marcada = await marcar("visita", dia, doProtocolo(chaveDeMarcar, banco));
    expect(marcada.marcado, JSON.stringify(marcada)).toBe(true);

    const chaveDeRemarcar = randomUUID();
    const remarcar = async (db: SupabaseClient) =>
      crmRescheduleAppointment.handler({ appointment_id: marcada.compromisso!.id, new_starts_at: `${outroDia}T14:00:00-03:00` }, doProtocolo(chaveDeRemarcar, db));
    expect(await remarcar(semTipos)).toMatchObject({ remarcado: false, motivo: "internal_error" });
    expect(await remarcar(banco)).toMatchObject({ remarcado: true });
  });

  it.each(["visita", "exame-9841"])("remarcar %s com o compromisso travado além do prazo: solta a trava, e a repetição remarca", async (slug) => {
    const [chave, dia, outroDia] = [randomUUID(), proximaTerca(), proximaTerca()];
    const id = (await marcar(slug, dia, ctx(undefined))).compromisso!.id;
    // Prazo folgado para as leituras do caminho; a trava é que não solta.
    const apressado = new pg.Pool({ ...conexao, options: "-c statement_timeout=3000" });
    const remarcar = async (db: SupabaseClient) =>
      (await crmRescheduleAppointment.handler(
        { appointment_id: id, new_starts_at: `${outroDia}T14:00:00-03:00` },
        { ...ctx(chave, db), protocolo: { idempotency_key: chave } as McpContext["protocolo"] },
      )) as Resposta;
    const outra = await pool.connect();
    try {
      await outra.query("begin");
      await outra.query(`select 1 from public.calendar_appointments where id = $1 for update`, [id]);
      expect(await remarcar(bancoSobre(apressado))).toMatchObject({ remarcado: false, motivo: "internal_error" });
    } finally {
      await outra.query("rollback");
      outra.release();
      await apressado.end();
    }
    const { rows } = await pool.query(`select status_code from public.idempotency_keys where key = $1`, [chave]);
    expect(rows).toEqual([{ status_code: null }]);
    expect(await remarcar(banco)).toMatchObject({ remarcado: true, compromisso: { id } });
    expect(await compromissos(outroDia)).toHaveLength(1);
  });
});

describe("a função do banco", () => {
  const comoPessoa = async (sub: string, org: string, extra: Record<string, unknown> = {}) => {
    const c = await pool.connect();
    const [chave, ate] = [randomUUID(), new Date(Date.now() + 60_000).toISOString()];
    const dia = proximaTerca();
    try {
      await c.query("begin");
      // A sessão da pessoa não precisa alcançar a tabela do recibo.
      await c.query("revoke all on public.idempotency_keys from anon, authenticated");
      await c.query(
        `insert into public.idempotency_keys (organization_id, key, endpoint, request_hash, expires_at) values ($1, $2, $3, '\\x00', $4)`,
        [org, chave, ENDPOINT, ate],
      );
      const tipo = (await c.query(`select id from public.calendar_event_types where organization_id = $1 and slug = 'visita'`, [ORG])).rows[0].id;
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub, role: "authenticated", aal: "aal2" })]);
      await c.query("set local role authenticated");
      const { rows } = await c.query("select public.fn_agenda_com_recibo($1, $2, 'insert', $3) as r", [
        org,
        JSON.stringify({ key: chave, endpoint: ENDPOINT, reserved_until: ate, expires_at: new Date(Date.now() + 86_400_000).toISOString(), status: 201, ...extra }),
        JSON.stringify({
          event_type_id: tipo, title: "Visita", starts_at: `${dia}T17:00:00Z`, ends_at: `${dia}T17:30:00Z`, time_zone: "America/Sao_Paulo",
          status: "confirmed", owner_user_id: sub, location_kind: "in_person", notes: "nota interna", created_by_kind: "user", created_by_user_id: sub, source: "ui",
        }),
      ]);
      await c.query("reset role");
      const recibo = (await c.query("select status_code, response_body from public.idempotency_keys where key = $1", [chave])).rows[0];
      return { id: rows[0].r.id as string, recibo };
    } finally {
      await c.query("rollback");
      c.release();
    }
  };

  it("pela sessão de quem atende, grava os dois, e o recibo não guarda a nota", async () => {
    const { id, recibo } = await comoPessoa(ATENDE, ORG);
    expect(recibo).toMatchObject({ status_code: 201, response_body: { id } });
    expect(JSON.stringify(recibo)).not.toContain("nota interna");
  });

  it("não alcança a organização de outro, nem outro endpoint", async () => {
    await expect(comoPessoa(ATENDE, OUTRA_ORG)).rejects.toThrow();
    await expect(comoPessoa(ATENDE, ORG, { endpoint: "/api/v1/messages" })).rejects.toThrow("agenda_receipt_forbidden");
  });

  it("chamada direto pela sessão, a gravação do recibo recusa a organização de outro", async () => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: ATENDE, role: "authenticated", aal: "aal2" })]);
      await c.query("set local role authenticated");
      await expect(
        c.query("select public.fn_agenda_grava_recibo($1, $2, '{}')", [OUTRA_ORG, JSON.stringify({ key: "x", endpoint: ENDPOINT })]),
      ).rejects.toThrow("agenda_receipt_forbidden");
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  // As duas transações abertas ao mesmo tempo, com donos diferentes. A fila é a da agenda da organização:
  // a segunda espera nos dois casos, e só `exclusive` a desfaz.
  it.each([[true], [false]])("exclusive=%s: marcar e remarcar com a mesma chave, em duas conexões", async (exclusive) => {
    const [chave, dia, novoDia, outroDia] = [randomUUID(), proximaTerca(), proximaTerca(), proximaTerca()];
    const alvo = (await marcar("visita-nunca-lida", dia, ctx(undefined))).compromisso!.id;
    const ate = new Date(Date.now() + 60_000).toISOString();
    const { rows: [linha] } = await pool.query(`select revision, event_type_id from public.calendar_appointments where id = $1`, [alvo]);
    for (const endpoint of [ENDPOINT, `${ENDPOINT}/:id`])
      await pool.query(
        `insert into public.idempotency_keys (organization_id, key, endpoint, request_hash, expires_at) values ($1, $2, $3, '\\x00', $4)`,
        [ORG, chave, endpoint, ate],
      );
    const chamar = (c: pg.PoolClient, endpoint: string, efeito: string, args: unknown) =>
      c.query("select public.fn_agenda_com_recibo($1, $2, $3, $4)", [
        ORG,
        JSON.stringify({ key: chave, endpoint, reserved_until: ate, expires_at: new Date(Date.now() + 86_400_000).toISOString(), status: 200, exclusive }),
        efeito,
        JSON.stringify(args),
      ]);
    const [a, b] = [await pool.connect(), await pool.connect()];
    try {
      await a.query("begin");
      await b.query("begin");
      await chamar(a, ENDPOINT, "insert", {
        event_type_id: linha.event_type_id, title: "Visita", starts_at: `${novoDia}T17:00:00Z`, ends_at: `${novoDia}T17:30:00Z`,
        time_zone: "America/Sao_Paulo", status: "confirmed", owner_user_id: ATENDE, location_kind: "in_person",
        created_by_kind: "user", created_by_user_id: ATENDE, source: "ui",
      });
      const segunda = chamar(b, `${ENDPOINT}/:id`, "fn_appointment_change", {
        p_id: alvo, p_revision: linha.revision, p_patch: { starts_at: `${outroDia}T17:00:00Z`, ends_at: `${outroDia}T17:30:00Z` },
      }).then(() => null, (e: Error) => e.message);
      const esperou = await Promise.race([segunda.then(() => false), new Promise<boolean>((ok) => setTimeout(() => ok(true), 1_000))]);
      expect(esperou).toBe(true);
      await a.query("commit");
      expect(await segunda).toBe(exclusive ? "idempotency_conflict" : null);
      await b.query(exclusive ? "rollback" : "commit");
    } finally {
      // `a` primeiro: `b` pode estar esperando a trava dela. Depois do commit, o rollback não faz nada.
      await a.query("rollback");
      await b.query("rollback");
      a.release();
      b.release();
    }
    expect(await compromissos(novoDia)).toHaveLength(1);
    expect(await compromissos(dia)).toHaveLength(exclusive ? 1 : 0);
    expect(await compromissos(outroDia)).toHaveLength(exclusive ? 0 : 1);
  });

  it("com o bilhete de outra tentativa, o compromisso é desfeito", async () => {
    await expect(comoPessoa(ATENDE, ORG, { reserved_until: new Date(0).toISOString() })).rejects.toThrow("idempotency_reservation_lost");
  });
});
