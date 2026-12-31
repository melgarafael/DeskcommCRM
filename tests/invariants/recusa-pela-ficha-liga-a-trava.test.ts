import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { patchContactHandler } from "@/app/api/v1/contacts/_handler";
import { autorizarContatoParaIA } from "@/lib/ai/elegibilidade/autorizacao";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { recusouAtendimentoAutomatizado } from "@/lib/lgpd/recusa-registrada";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * A RECUSA DO ATENDIMENTO AUTOMATIZADO MARCADA PELA EDIÇÃO DO CONTATO TEM O
 * EFEITO DA RECUSA PELO FORMULÁRIO.
 *
 * Contra Postgres real, pelo caminho inteiro: a recusa entra pelo handler da
 * edição do contato (`patchContactHandler`), e o que se lê depois é a linha de
 * `contacts` — a trava de atendimento humano (`force_human`, o que todo guarda
 * de turno lê), a autorização de IA e o registro, pela régua da devolução ao
 * agente. Em seguida, sobre a MESMA linha:
 *
 * - `autorizarContatoParaIA` (campanha, prospecção, automação) não autoriza;
 * - o PATCH que marca concessão é respondido com o motivo e não grava nada.
 *
 * `pgComoSupabase` troca só o transporte. Os controles são o contato de toda
 * instalação que nunca fez a pergunta, e o que concedeu.
 *
 * Comando:
 *     pnpm test:db tests/invariants/recusa-pela-ficha-liga-a-trava.test.ts
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`, max: 3 });
const db = pgComoSupabase(pool);

const ORG = "97470000-0000-4000-8000-0000000000f1";
const USUARIO = "97470000-0000-4000-8000-0000000000a1";
const AUTORIZADO_EM = "2026-12-01T12:00:00.000Z";

function ctx(): HandlerCtx {
  return { organization_id: ORG, actor: { type: "user", id: USUARIO }, requestId: "req-9747" };
}

let seq = 0;
/** Contato autorizado para IA e sem trava: o estado em que a recusa tem o que mudar. */
async function criarContato(consent?: Record<string, unknown>): Promise<string> {
  seq += 1;
  const { rows } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, name, source, phone_number, ai_authorized_at, ai_authorized_reason)
     values ($1, 'Alvo da recusa', 'manual', $2, $3, 'retomada_manual') returning id`,
    [ORG, `+55119${String(74700000 + seq)}`, AUTORIZADO_EM],
  );
  const id = rows[0]!.id;
  if (consent) await pool.query("update contacts set consent = $2::jsonb where id = $1", [id, JSON.stringify(consent)]);
  return id;
}

interface Linha {
  consent: Record<string, unknown>;
  force_human: boolean;
  autorizado: boolean;
  name: string | null;
}

async function linha(id: string): Promise<Linha> {
  const { rows } = await pool.query<Linha>(
    "select consent, force_human, ai_authorized_at is not null as autorizado, name from contacts where id = $1",
    [id],
  );
  return rows[0]!;
}

function autorizar(id: string) {
  return autorizarContatoParaIA(db, { organizationId: ORG, contactId: id, reason: "campanha:c-9747" });
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'org-9747-recusa-pela-ficha', 'Recusa pela Ficha LTDA', 'Recusa pela Ficha') on conflict (id) do nothing`,
    [ORG],
  );
});

afterAll(async () => {
  await pool.query("delete from organizations where id = $1", [ORG]);
  await pool.end();
});

describe("a recusa marcada pela edição do contato", () => {
  it("liga a trava de atendimento humano, retira a autorização de IA e fica registrada", async () => {
    const id = await criarContato();
    const antes = await linha(id);
    expect(antes.force_human, "controle: o contato começa sem trava").toBe(false);
    expect(antes.autorizado, "controle: o contato começa autorizado").toBe(true);

    await patchContactHandler(db, ctx(), id, { consent: { automated_service: { granted: false } } } as never);

    const depois = await linha(id);
    expect(recusouAtendimentoAutomatizado(depois.consent)).toBe(true);
    expect(depois.force_human).toBe(true);
    expect(depois.autorizado).toBe(false);
  });

  it("a autorização para IA de campanha e prospecção não é gravada para quem recusou", async () => {
    const id = await criarContato();
    await patchContactHandler(db, ctx(), id, { consent: { automated_service: { granted: false } } } as never);

    expect(await autorizar(id)).toEqual({ ok: true, autorizou: false });

    expect((await linha(id)).autorizado).toBe(false);
  });

  it("marcar concessão depois da recusa: o PATCH responde o motivo e a linha fica como estava", async () => {
    const id = await criarContato();
    await patchContactHandler(db, ctx(), id, { consent: { automated_service: { granted: false } } } as never);
    const antes = await linha(id);

    const erro = await patchContactHandler(db, ctx(), id, {
      name: "Nome Trocado",
      consent: { automated_service: { granted: true } },
    } as never).then(
      () => null,
      (e: unknown) => e,
    );

    expect(erro).toBeInstanceOf(ApiError);
    expect((erro as ApiError).status).toBe(409);
    expect((erro as ApiError).code).toBe("state_conflict");
    expect(await linha(id)).toEqual(antes);
  });

  it("a recusa registrada pelo formato do formulário (`declined_at`) barra a autorização do mesmo jeito", async () => {
    const id = await criarContato({ automated_service: { declined_at: "2026-12-17T12:00:00.000Z" } });

    expect(await autorizar(id)).toEqual({ ok: true, autorizou: false });
  });
});

describe("CONTROLE — sem a recusa, nada disso muda", () => {
  it("contato que nunca respondeu à pergunta: editar outra finalidade não liga a trava, e a autorização é gravada", async () => {
    const id = await criarContato();

    await patchContactHandler(db, ctx(), id, { consent: { marketing: { granted: true } } } as never);

    const l = await linha(id);
    expect(l.force_human).toBe(false);
    expect(l.autorizado).toBe(true);
    expect(await autorizar(id)).toEqual({ ok: true, autorizou: true });
  });

  it("contato que concedeu: a concessão é gravada, sem trava, e a autorização é gravada", async () => {
    const id = await criarContato();

    await patchContactHandler(db, ctx(), id, { consent: { automated_service: { granted: true } } } as never);

    const l = await linha(id);
    expect(l.consent.automated_service).toEqual({ granted: true });
    expect(l.force_human).toBe(false);
    expect(l.autorizado).toBe(true);
    expect(await autorizar(id)).toEqual({ ok: true, autorizou: true });
  });
});
