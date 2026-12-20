import { beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";

/**
 * A resposta escrita na tela do caso para nos portões da entrada quando a conversa
 * está com uma pessoa (ou o contato está fora da lista de teste). O caso já fechou
 * como respondido: a linha do tempo precisa dizer que o cliente não recebeu nada.
 */

vi.mock("@/lib/agent-engine/agent/human-handoff", () => ({ isLeadInHandoff: vi.fn() }));
vi.mock("@/lib/ai/elegibilidade/consulta-pg", () => ({ decidirElegibilidadeDaConversa: vi.fn() }));
vi.mock("@/lib/escalacao/pendencia-na-pausa", () => ({ marcarPendenciaNaPausa: vi.fn() }));

import { isLeadInHandoff } from "@/lib/agent-engine/agent/human-handoff";
import { foraDaListaDeTeste, pessoaNaConversa } from "@/lib/agent-engine/agent/portoes/entrada";
import type { JobRow } from "@/lib/agent-engine/queue/queue";
import { decidirElegibilidadeDaConversa } from "@/lib/ai/elegibilidade/consulta-pg";

const ORG = "eeeeeeee-0000-4000-8000-000000000001";
const CASO = "eeeeeeee-1000-4000-8000-000000000001";

const query = vi.fn();
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function turno(kind: JobRow["kind"]) {
  return {
    pool: { query } as unknown as pg.Pool,
    job: { id: "job-1", organization_id: ORG, kind, payload: { case_id: CASO, action: "resolved" } } as unknown as JobRow,
    tenantId: ORG,
    leadId: "eeeeeeee-0000-4000-8000-000000000002",
    conversationId: "eeeeeeee-0000-4000-8000-000000000004",
    clock: () => new Date("2026-12-16T12:00:00Z"),
    log,
  };
}

/** Os textos gravados na linha do tempo do caso, com a organização e o caso de cada um. */
function notas() {
  return query.mock.calls
    .filter(([sql]) => String(sql).includes("agent_case_events"))
    .map(([, params]) => ({ org: params[0], caso: params[1], texto: String(params[2]) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue({ rows: [], rowCount: 1 });
});

describe("resposta do caso que para na entrada do turno", () => {
  it("pessoa na conversa: o turno acaba e o caso registra que o cliente não recebeu", async () => {
    vi.mocked(isLeadInHandoff).mockResolvedValue(true);
    await expect(pessoaNaConversa(turno("case_reply_turn"))).resolves.toBe(true);
    expect(notas()).toEqual([
      { org: ORG, caso: CASO, texto: expect.stringMatching(/NÃO enviado: a conversa está com uma pessoa/) },
    ]);
  });

  it("contato fora da lista de teste: o caso também registra", async () => {
    vi.mocked(decidirElegibilidadeDaConversa).mockResolvedValue({ permite: false, motivo: "nao_autorizado" } as never);
    await expect(foraDaListaDeTeste(turno("case_reply_turn"), 1_000)).resolves.toBe("sai");
    expect(notas()).toEqual([
      { org: ORG, caso: CASO, texto: expect.stringMatching(/NÃO enviado: a IA não está liberada/) },
    ]);
  });

  it("a nota que falha não libera o envio em nenhum dos dois portões", async () => {
    query.mockRejectedValue(new Error("banco fora"));
    vi.mocked(isLeadInHandoff).mockResolvedValue(true);
    vi.mocked(decidirElegibilidadeDaConversa).mockResolvedValue({ permite: false, motivo: "nao_autorizado" } as never);
    await expect(pessoaNaConversa(turno("case_reply_turn"))).resolves.toBe(true);
    await expect(foraDaListaDeTeste(turno("case_reply_turn"), 1_000)).resolves.toBe("sai");
    expect(log.warn).toHaveBeenCalledTimes(2);
  });

  it("mensagem do cliente e conversa livre não escrevem no caso", async () => {
    vi.mocked(isLeadInHandoff).mockResolvedValue(true);
    await pessoaNaConversa(turno("inbound_turn"));
    vi.mocked(isLeadInHandoff).mockResolvedValue(false);
    await expect(pessoaNaConversa(turno("case_reply_turn"))).resolves.toBe(false);
    expect(notas()).toEqual([]);
  });
});
