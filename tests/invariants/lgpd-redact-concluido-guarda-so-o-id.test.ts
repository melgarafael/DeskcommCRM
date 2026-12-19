import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Minimização (migration 9768): o pedido de exclusão JÁ fechado (`completed` ou
 * `failed`) não guarda o contato do titular. A rota `customer-redact` gravava em
 * `request_payload.customer` o objeto como veio da Nuvemshop (e-mail, telefone,
 * documento); a limpeza dos pedidos antigos reduz esse objeto a `{ id }`.
 *
 * Roda o bloco do apêndice do `baseline.sql` (o que o `update.sh` do clone
 * reaplica) e a migration, cada um sobre linhas sujas recém-gravadas. Os
 * controles provam o recorte: pedido aberto (em curso ou em revisão) e pedido de
 * dados ficam como estão.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db`");
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8" },
  ).trim();
}

const MARCA = "-- ---- pedido de exclusão fechado guarda só o id do titular na loja (migration 9768) ----";

function blocoDoBaseline(): string {
  const baseline = readFileSync(join(process.cwd(), "supabase/baseline.sql"), "utf8");
  const inicio = baseline.indexOf(MARCA);
  if (inicio < 0) throw new Error("bloco da 9768 não encontrado no baseline.sql");
  const fim = baseline.indexOf("\n-- ---- ", inicio + MARCA.length);
  return baseline.slice(inicio, fim);
}

function migration(): string {
  const dir = join(process.cwd(), "supabase/migrations");
  const arquivo = readdirSync(dir).find((n) => /_9768_/.test(n));
  if (!arquivo) throw new Error("migration 9768 não encontrada");
  return readFileSync(join(dir, arquivo), "utf8");
}

const ORG = "09768000-0000-4000-8000-00000000000a";
const SUJO = {
  customer: { id: 4242, email: "titular.9768@exemplo.test", phone: "+5511977776666", identification: "98765432100" },
  store_id: "9768",
  orders_to_redact: [1, 2],
};

const PEDIDOS = {
  concluido: "09768000-1111-4000-8000-000000000001",
  concluidoSemId: "09768000-1111-4000-8000-000000000002",
  emCurso: "09768000-1111-4000-8000-000000000003",
  dadosConcluido: "09768000-1111-4000-8000-000000000004",
  falhou: "09768000-1111-4000-8000-000000000005",
  emRevisao: "09768000-1111-4000-8000-000000000006",
} as const;

function gravarSujos(): void {
  const linha = (id: string, tipo: string, status: string, payload: unknown) =>
    `('${id}', '${ORG}', '${tipo}', 'nuvemshop', '4242', '${status}', now(), now() + interval '15 days',
      '${JSON.stringify(payload)}'::jsonb, 'contact')`;
  sql(`
    delete from public.lgpd_requests where organization_id = '${ORG}';
    insert into public.lgpd_requests
      (id, organization_id, request_type, source, external_customer_id, status, received_at, due_at, request_payload, scope)
    values
      ${linha(PEDIDOS.concluido, "redact", "completed", SUJO)},
      ${linha(PEDIDOS.concluidoSemId, "redact", "completed", { ...SUJO, customer: { email: "sem.id@exemplo.test" } })},
      ${linha(PEDIDOS.emCurso, "redact", "received", SUJO)},
      ${linha(PEDIDOS.dadosConcluido, "data_request", "completed", SUJO)},
      ${linha(PEDIDOS.falhou, "redact", "failed", SUJO)},
      ${linha(PEDIDOS.emRevisao, "redact", "pending_review", SUJO)};
  `);
}

function payload(id: string): Record<string, unknown> {
  return JSON.parse(sql(`select request_payload::text from public.lgpd_requests where id = '${id}';`));
}

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG}', 'lgpd-9768', 'LGPD 9768', 'LGPD 9768')
      on conflict (id) do nothing;
  `);
});

describe.each([
  ["bloco do baseline (update.sh)", blocoDoBaseline],
  ["migration 9768", migration],
])("%s: pedido de exclusão fechado guarda só o id do titular", (_nome, fonte) => {
  beforeAll(() => {
    gravarSujos();
    sql(fonte());
  });

  it("⭐ o concluído e o que falhou perdem e-mail, telefone e documento e mantêm o id e o resto do payload", () => {
    expect(payload(PEDIDOS.concluido)).toEqual({ ...SUJO, customer: { id: 4242 } });
    expect(payload(PEDIDOS.falhou)).toEqual({ ...SUJO, customer: { id: 4242 } });
  });

  it("o concluído sem id no customer fica com customer nulo", () => {
    expect(payload(PEDIDOS.concluidoSemId)).toEqual({ ...SUJO, customer: null });
  });

  it("controle: o pedido em curso, o em revisão e o pedido de dados ficam como estão", () => {
    expect(payload(PEDIDOS.emCurso)).toEqual(SUJO);
    expect(payload(PEDIDOS.emRevisao)).toEqual(SUJO);
    expect(payload(PEDIDOS.dadosConcluido)).toEqual(SUJO);
  });

  it("reaplicar não muda nada (idempotente)", () => {
    const antes = sql(`select string_agg(request_payload::text || updated_at::text, '|' order by id)
                         from public.lgpd_requests where organization_id = '${ORG}';`);
    sql(fonte());
    const depois = sql(`select string_agg(request_payload::text || updated_at::text, '|' order by id)
                          from public.lgpd_requests where organization_id = '${ORG}';`);
    expect(depois).toBe(antes);
  });
});
