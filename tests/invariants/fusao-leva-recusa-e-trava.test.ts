import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { recusouAtendimentoAutomatizado } from "@/lib/lgpd/recusa-registrada";

/**
 * AO JUNTAR DUAS FICHAS, A RECUSA DO ATENDIMENTO AUTOMATIZADO E A TRAVA DE
 * ATENDIMENTO HUMANO DE QUALQUER UMA DELAS VALEM PARA A FICHA QUE FICA
 * (migration 9747).
 *
 * A pessoa é a mesma nas duas fichas: o que ela recusou num cadastro continua
 * recusado no outro, e a conversa que estava com a equipe continua com a equipe.
 *
 * O que este arquivo executa é a FUSÃO real (`fn_mesclar_contatos`, do
 * `baseline.sql` como o kit self-host o aplica) e lê o resultado pela MESMA
 * régua que a devolução ao agente e a automação usam
 * (`recusouAtendimentoAutomatizado`, `lib/lgpd/recusa-registrada.ts`). A tabela
 * de formatos prende a régua escrita em SQL à régua do TypeScript: um formato
 * que uma trate como recusa e a outra não deixa o caso vermelho.
 *
 * Os controles são a instalação comum: fichas sem recusa e sem trava saem da
 * fusão como entraram, e a concessão de uma ficha não passa para a outra.
 *
 * Comando:
 *     pnpm test:db tests/invariants/fusao-leva-recusa-e-trava.test.ts
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 4,
});

const ORG = "97470000-0000-4000-8000-000000000001";
const AUTORIZADO_EM = "2026-12-01T12:00:00.000Z";

/** O formato que `fn_authorize_ai_form_capture` grava. */
const RECUSA_DO_FORMULARIO = { declined_at: "2026-12-17T12:00:00.000Z", source: "formulario:fonte-1" };
/** O formato que a ficha do contato grava. */
const RECUSA_DA_FICHA = { granted: false };

let seq = 0;
function uid(): string {
  seq += 1;
  return `97470000-1111-4000-8000-${String(seq).padStart(12, "0")}`;
}

interface Ficha {
  consent: Record<string, unknown>;
  force_human: boolean;
  autorizado: boolean;
  ai_authorized_reason: string | null;
  is_merged_into: string | null;
}

/** `consent` ausente = o DEFAULT da coluna (o contato de toda instalação que nunca fez a pergunta). */
async function contato(args: { consent?: unknown; trava?: boolean; autorizado?: boolean }): Promise<string> {
  const id = uid();
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number, force_human, ai_authorized_at, ai_authorized_reason)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      ORG,
      `Contato ${seq}`,
      `+55119${String(70000000 + seq)}`,
      args.trava ?? false,
      args.autorizado ? AUTORIZADO_EM : null,
      args.autorizado ? "retomada_manual" : null,
    ],
  );
  if (args.consent !== undefined) {
    await pool.query("update contacts set consent = $2::jsonb where id = $1", [id, JSON.stringify(args.consent)]);
  }
  return id;
}

async function ficha(id: string): Promise<Ficha> {
  const { rows } = await pool.query<Ficha>(
    `select consent, force_human, ai_authorized_at is not null as autorizado, ai_authorized_reason, is_merged_into
       from contacts where id = $1`,
    [id],
  );
  return rows[0]!;
}

/**
 * 9844: o banco grava na recusa os números da PRÓPRIA ficha (o da absorvida vira
 * extra da que fica e entra em `declined_extra_phones`); a recusa que chega a uma
 * ficha leva só os fatos, nunca os números nem o id de outra.
 */
async function numeroDaPropriaFicha(id: string): Promise<Record<string, unknown>> {
  const { rows } = await pool.query<{ n: Record<string, unknown> }>(
    `select jsonb_build_object(
       'declined_phone', public.fn_telefone_da_recusa(phone_number),
       'declined_wa_lid', wa_lid,
       'declined_phone_origem', 'na_recusa') as n
       from contacts where id = $1`,
    [id],
  );
  return rows[0]!.n;
}

async function telefoneDe(id: string): Promise<string> {
  const { rows } = await pool.query<{ p: string }>("select phone_number as p from contacts where id = $1", [id]);
  return rows[0]!.p;
}

/** Os extras da ficha que fica entram na recusa dela (9844): a comparação exata é do resto. */
function semExtras(recusa: unknown): Record<string, unknown> {
  const { declined_extra_phones, declined_extra_lids, ...resto } = recusa as Record<string, unknown>;
  expect(Array.isArray(declined_extra_phones) && Array.isArray(declined_extra_lids)).toBe(true);
  return resto;
}

async function mesclar(principal: string, secundarios: string[]): Promise<void> {
  await pool.query("select public.fn_mesclar_contatos($1, $2, $3)", [ORG, principal, secundarios]);
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'org-9747-recusa-na-fusao', 'Recusa LTDA', 'Recusa') on conflict (id) do nothing`,
    [ORG],
  );
});

afterAll(async () => {
  await pool.query("delete from organizations where id = $1", [ORG]);
  await pool.end();
});

describe("a recusa do atendimento automatizado vale para a ficha que fica", () => {
  it("a ficha absorvida recusou pelo formulário: a que fica tem a recusa, a trava e não segue autorizada para IA", async () => {
    const fica = await contato({ autorizado: true });
    const sai = await contato({ consent: { automated_service: RECUSA_DO_FORMULARIO }, trava: true });

    await mesclar(fica, [sai]);

    const f = await ficha(fica);
    expect((await ficha(sai)).is_merged_into, "a fusão não aconteceu").toBe(fica);
    expect(semExtras(f.consent.automated_service)).toEqual({ ...RECUSA_DO_FORMULARIO, ...(await numeroDaPropriaFicha(fica)) });
    expect((f.consent.automated_service as Record<string, unknown>).declined_extra_phones).toContain(await telefoneDe(sai));
    expect(recusouAtendimentoAutomatizado(f.consent)).toBe(true);
    expect(f.force_human).toBe(true);
    expect(f.autorizado).toBe(false);
    expect(f.ai_authorized_reason).toBeNull();
  });

  it("a ficha que fica recusou: continua com a recusa e a trava (a outra direção)", async () => {
    const fica = await contato({ consent: { automated_service: RECUSA_DO_FORMULARIO }, trava: true });
    const sai = await contato({ consent: { automated_service: { granted: true } }, autorizado: true });

    await mesclar(fica, [sai]);

    const f = await ficha(fica);
    expect((await ficha(sai)).is_merged_into).toBe(fica);
    expect(semExtras(f.consent.automated_service)).toEqual({ ...RECUSA_DO_FORMULARIO, ...(await numeroDaPropriaFicha(fica)) });
    expect(f.force_human).toBe(true);
    expect(f.autorizado).toBe(false);
  });

  it("a ficha absorvida tem a recusa marcada pela ficha: a que fica tem a recusa e a trava", async () => {
    const fica = await contato({});
    const sai = await contato({ consent: { automated_service: RECUSA_DA_FICHA } });

    await mesclar(fica, [sai]);

    const f = await ficha(fica);
    expect(semExtras(f.consent.automated_service)).toEqual({ ...RECUSA_DA_FICHA, ...(await numeroDaPropriaFicha(fica)) });
    expect(f.force_human).toBe(true);
  });

  it("a recusa de uma ficha vence a concessão da outra, e as demais finalidades da que fica permanecem", async () => {
    const marketing = { granted: true, granted_at: "2026-11-01T00:00:00.000Z" };
    const fica = await contato({ consent: { marketing, automated_service: { granted: true } }, autorizado: true });
    const sai = await contato({ consent: { automated_service: RECUSA_DO_FORMULARIO }, trava: true });

    await mesclar(fica, [sai]);

    const f = await ficha(fica);
    expect({ ...f.consent, automated_service: semExtras(f.consent.automated_service) }).toEqual({
      marketing,
      automated_service: { ...RECUSA_DO_FORMULARIO, ...(await numeroDaPropriaFicha(fica)) },
    });
    expect(f.force_human).toBe(true);
    expect(f.autorizado).toBe(false);
  });

  it("entre várias absorvidas, basta uma ter recusado", async () => {
    const fica = await contato({});
    const semNada = await contato({});
    const recusou = await contato({ consent: { automated_service: RECUSA_DO_FORMULARIO }, trava: true });

    await mesclar(fica, [semNada, recusou]);

    const f = await ficha(fica);
    expect(recusouAtendimentoAutomatizado(f.consent)).toBe(true);
    expect(f.force_human).toBe(true);
  });

  // A régua em SQL é a MESMA de `recusouAtendimentoAutomatizado`: o que ela trata
  // como recusa na ficha absorvida é o que a ficha que fica passa a ter.
  it.each<[string, unknown]>([
    ["booleano solto false", { automated_service: false }],
    ["booleano solto true", { automated_service: true }],
    ["texto", { automated_service: "nao" }],
    ["lista", { automated_service: [] }],
    ["objeto vazio", { automated_service: {} }],
    ["granted em texto", { automated_service: { granted: "true" } }],
    ["granted false", { automated_service: { granted: false } }],
    ["declined_at com hora", { automated_service: { declined_at: "2026-12-17T12:00:00.000Z" } }],
    ["concessão com declined_at", { automated_service: { granted: true, declined_at: "2026-12-17T12:00:00.000Z" } }],
    ["concessão", { automated_service: { granted: true } }],
    ["concessão com declined_at nulo", { automated_service: { granted: true, declined_at: null } }],
    ["concessão com declined_at vazio", { automated_service: { granted: true, declined_at: "" } }],
    ["concessão com declined_at false", { automated_service: { granted: true, declined_at: false } }],
    ["concessão com declined_at zero", { automated_service: { granted: true, declined_at: 0 } }],
    ["finalidade nula", { automated_service: null }],
    ["finalidade ausente", { marketing: { granted: true } }],
    ["consentimento vazio", {}],
  ])("formato na ficha absorvida — %s: a ficha que fica segue a régua da devolução", async (_nome, consent) => {
    const esperado = recusouAtendimentoAutomatizado(consent);
    const fica = await contato({});
    const sai = await contato({ consent });

    await mesclar(fica, [sai]);

    const f = await ficha(fica);
    expect(recusouAtendimentoAutomatizado(f.consent)).toBe(esperado);
    expect(f.force_human).toBe(esperado);
  });
});

describe("a trava de atendimento humano vale para a ficha que fica", () => {
  it("a ficha absorvida estava com a equipe: a que fica também fica, e o resto dela não muda", async () => {
    const fica = await contato({ autorizado: true });
    const antes = await ficha(fica);
    const sai = await contato({ trava: true });

    await mesclar(fica, [sai]);

    const f = await ficha(fica);
    expect(f.force_human).toBe(true);
    expect(f.consent).toEqual(antes.consent);
    expect(f.autorizado).toBe(true);
    expect(f.ai_authorized_reason).toBe("retomada_manual");
  });

  it("a ficha que fica estava com a equipe: continua (a outra direção)", async () => {
    const fica = await contato({ trava: true });
    const sai = await contato({});

    await mesclar(fica, [sai]);

    expect((await ficha(fica)).force_human).toBe(true);
  });
});

describe("CONTROLE — sem recusa e sem trava, a fusão não muda nada disso", () => {
  it("duas fichas comuns: a que fica segue sem trava, autorizada e com o consentimento que tinha", async () => {
    const fica = await contato({ autorizado: true });
    const antes = await ficha(fica);
    const sai = await contato({});

    await mesclar(fica, [sai]);

    const f = await ficha(fica);
    expect((await ficha(sai)).is_merged_into, "a fusão não aconteceu").toBe(fica);
    expect(f.force_human).toBe(false);
    expect(f.consent).toEqual(antes.consent);
    expect(f.autorizado).toBe(true);
    expect(f.ai_authorized_reason).toBe("retomada_manual");
  });

  it("a concessão da ficha absorvida não passa para a que fica", async () => {
    const fica = await contato({});
    const antes = await ficha(fica);
    const sai = await contato({ consent: { automated_service: { granted: true } }, autorizado: true });

    await mesclar(fica, [sai]);

    const f = await ficha(fica);
    expect(f.consent).toEqual(antes.consent);
    expect(f.force_human).toBe(false);
    expect(f.autorizado).toBe(false);
  });

  it("quem concedeu e fica, com uma absorvida comum: a concessão e a autorização permanecem", async () => {
    const fica = await contato({ consent: { automated_service: { granted: true } }, autorizado: true });
    const sai = await contato({});

    await mesclar(fica, [sai]);

    const f = await ficha(fica);
    expect(f.consent.automated_service).toEqual({ granted: true });
    expect(f.force_human).toBe(false);
    expect(f.autorizado).toBe(true);
  });
});
