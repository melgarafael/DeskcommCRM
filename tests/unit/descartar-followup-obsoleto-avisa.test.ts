/**
 * #4696 — o descarte do retorno combinado passa pelo aviso, sem banco.
 *
 * A prova de ponta a ponta mora em `tests/invariants/aviso-do-retorno-descartado.test.ts`
 * (Postgres real). Esta mede a FIAÇÃO que um merge pode desligar calado: o
 * descarte que encerra o job chama `registrarRetornoDescartado` com a conversa
 * da fronteira e o instante combinado, no MESMO cliente de transação, e não
 * chama quando o descarte não foi deste ciclo. E mede `quandoCombinado` com os
 * dois transportes de data (o `Date` do driver e o texto do payload).
 */
import { beforeEach, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import type { JobRow } from "@/lib/agent-engine/queue/queue";

const mocks = vi.hoisted(() => ({ cancel: vi.fn(), registrar: vi.fn() }));
vi.mock("@/lib/agent-engine/queue/queue", () => ({ cancelJob: mocks.cancel }));
vi.mock("@/lib/atendimento/aviso-retorno-descartado", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/aviso-retorno-descartado")>()),
  registrarRetornoDescartado: mocks.registrar,
}));

import { descartarFollowupObsoleto } from "@/lib/atendimento/descartar-followup-obsoleto";
import { quandoCombinado } from "@/lib/atendimento/aviso-retorno-descartado";

const tx = { query: vi.fn(), release: vi.fn() };
const pool = { connect: vi.fn(async () => tx) } as unknown as Pool;
const log = { warn: vi.fn() };
const RUN_AFTER = new Date("2026-11-14T18:00:00Z");
const job = {
  id: "job",
  organization_id: "org",
  contact_id: "contato",
  kind: "followup_turn",
  run_after: RUN_AFTER,
  payload: { service_boundary: { conversation_id: "conversa" } },
  locked_by: "worker",
  claim_acquired_at: "2026-11-14T17:00:00.123456Z",
} as unknown as JobRow;

beforeEach(() => {
  vi.clearAllMocks();
  tx.query.mockImplementation(async (sql: string) =>
    sql.includes("for update") ? { rows: [{ id: "job", contact_id: "contato" }] } : { rows: [] },
  );
  mocks.registrar.mockResolvedValue({ aviso: null, linhaDoTempo: false, falhou: false });
});

it("descarte deste ciclo registra o aviso na mesma transação, com conversa e instante combinado", async () => {
  mocks.cancel.mockResolvedValue({ id: "job" });
  await descartarFollowupObsoleto(pool, job, "worker", log);
  expect(mocks.registrar).toHaveBeenCalledExactlyOnceWith(
    tx,
    { organizationId: "org", contactId: "contato", conversationId: "conversa", jobId: "job", combinadoPara: RUN_AFTER },
    log,
  );
  const ordem = tx.query.mock.calls.map(([sql]) => String(sql));
  expect(ordem.at(-1)).toBe("commit");
});

it("dedup + contato sem negócio aberto não é alarme (falhou: false)", async () => {
  mocks.cancel.mockResolvedValue({ id: "job" });
  await descartarFollowupObsoleto(pool, job, "worker", log);
  expect(log.warn).not.toHaveBeenCalled();
});

it("escrita que estoura deixa a última testemunha no log", async () => {
  mocks.cancel.mockResolvedValue({ id: "job" });
  mocks.registrar.mockResolvedValue({ aviso: null, linhaDoTempo: false, falhou: true });
  await descartarFollowupObsoleto(pool, job, "worker", log);
  expect(log.warn).toHaveBeenCalledExactlyOnceWith("followup_descartado_sem_rastro", {
    job_id: "job",
    organization_id: "org",
    contact_id: "contato",
  });
});

it("lease mudado entre o for update e o cancel: o descarte não é deste ciclo, o aviso também não", async () => {
  mocks.cancel.mockResolvedValue(null);
  await descartarFollowupObsoleto(pool, job, "worker", log);
  expect(mocks.registrar).not.toHaveBeenCalled();
});

it("job sem conversa na fronteira não inventa aviso sem destino", async () => {
  mocks.cancel.mockResolvedValue({ id: "job" });
  await descartarFollowupObsoleto(pool, { ...job, payload: {} } as JobRow, "worker", log);
  expect(mocks.registrar).not.toHaveBeenCalled();
});

it("#6126: o mutex da ficha vem ANTES do for update no job", async () => {
  // A ordem canônica do serviço é contato (mutex) → contato → conversa → job,
  // a de `fn_mesclar_contatos`. Travar o job primeiro fecha o ciclo AB-BA com
  // a fusão e o Postgres derruba um dos dois com 40P01.
  mocks.cancel.mockResolvedValue({ id: "job" });
  await descartarFollowupObsoleto(pool, job, "worker", log);
  const chamadas = tx.query.mock.calls.map(([sql]) => String(sql));
  const mutex = chamadas.findIndex((sql) => sql.includes("fn_service_lock"));
  const trava = chamadas.findIndex((sql) => sql.includes("for update"));
  expect(mutex, "sem o mutex da ficha, o `for update` no job é o primeiro lock").toBeGreaterThanOrEqual(0);
  expect(mutex).toBeLessThan(trava);
  expect(tx.query).toHaveBeenCalledWith("select public.fn_service_lock($1::uuid,$2::uuid)", [
    "org",
    "contato",
  ]);
});

it("#6126: ficha absorvida pela fusão não recebe rastro (o mutex é de outra ficha)", async () => {
  // O contato vem do claim. Se a fusão commitou antes do mutex, o job já aponta
  // para a ficha que ficou: escrever o rastro seria escrever na lápide, e o
  // descarte não é mais deste ciclo.
  mocks.cancel.mockResolvedValue({ id: "job" });
  tx.query.mockImplementation(async (sql: string) =>
    sql.includes("for update") ? { rows: [{ id: "job", contact_id: "ficha-que-ficou" }] } : { rows: [] },
  );
  await descartarFollowupObsoleto(pool, job, "worker", log);
  expect(mocks.cancel).not.toHaveBeenCalled();
  expect(mocks.registrar).not.toHaveBeenCalled();
  expect(log.warn).toHaveBeenCalledExactlyOnceWith("followup_stale_discard_ficha_mesclada", {
    job_id: "job",
    organization_id: "org",
    contact_id: "contato",
  });
});

it("quandoCombinado lê o Date do driver e o texto do payload igual, no fuso da empresa", () => {
  expect(quandoCombinado(RUN_AFTER, "America/Sao_Paulo")).toBe("14/11 às 15:00");
  expect(quandoCombinado(RUN_AFTER.toISOString(), "America/Sao_Paulo")).toBe("14/11 às 15:00");
  expect(quandoCombinado(null, "America/Sao_Paulo")).toBeNull();
  expect(quandoCombinado("não é data", "America/Sao_Paulo")).toBeNull();
});
