// @vitest-environment node
/**
 * A RECUSA DA RESERVA DE SERVIÇO DIZ O MOTIVO, E O ID DA TELA LEVA À CAUSA (#5661).
 *
 * ─── O relato, medido ──────────────────────────────────────────────────────
 *
 * Operador com um tipo de agendamento com "Usar programação de serviço" ligado
 * escolhia na Agenda um horário que a própria tela oferecia como livre e
 * Confirmar devolvia, sempre, a mesma frase:
 *
 *     "Não foi possível concluir a reserva. Confira o pedido e consulte os
 *      horários novamente. ID: <request id>"
 *
 * O motivo existia — `fn_calendar_service_book` recusa com
 * `service_contact_not_found` quando o corpo chega sem contato (o campo "Quem
 * será atendido" aceita "Compromisso pessoal, sem cliente"). O que não existia
 * era a TRADUÇÃO: `MOTIVOS_DO_SERVICO` só conhecia os motivos da CHECAGEM de
 * disponibilidade, então toda recusa da GRAVAÇÃO caía no genérico — e o ID
 * mostrado não levava a log nenhum, porque nada era registrado.
 *
 * ─── O que estes casos provam ─────────────────────────────────────────────
 *
 *   1. `service_contact_not_found` vira frase que nomeia o próximo passo
 *      ("escolha o cliente"), e não a frase genérica;
 *   2. motivo desconhecido continua genérico, mas leva o CÓDIGO técnico junto
 *      (`motivo: service_x`), que é o que a pessoa consegue relatar;
 *   3. erro de SQL inesperado NÃO vaza o texto do banco para a tela — só o
 *      SQLSTATE — e o cru vai para o log;
 *   4. o log carrega `requestId` + `rpc` + `code` + `message`, que é o que faz
 *      o ID mostrado na tela encontrar a causa no servidor.
 *
 *     npx vitest run tests/unit/agenda-servico-recusa-diz-o-motivo.test.ts
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: log }));

import { rpcDoServico } from "@/lib/agenda/servicos/escrita";
import { ApiError } from "@/lib/api/types";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SupabaseClient } from "@supabase/supabase-js";

const ORG = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-0000000000aa";
const REQUEST_ID = "req-5661";

const ctx = {
  organization_id: ORG,
  actor: { type: "user", id: USER },
  requestId: REQUEST_ID,
} as HandlerCtx;

/** O banco só precisa devolver o erro que o PostgREST devolveria. */
function bancoQueRecusa(message: string, code: string): SupabaseClient {
  return {
    rpc: async () => ({ data: null, error: { message, code } }),
  } as unknown as SupabaseClient;
}

async function recusaDe(motivo: string, codigo: string): Promise<ApiError> {
  try {
    await rpcDoServico(bancoQueRecusa(motivo, codigo), ctx, "fn_calendar_service_book", {});
  } catch (erro) {
    if (erro instanceof ApiError) return erro;
    throw erro;
  }
  throw new Error("o banco recusou e a rota não lançou nada.");
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a recusa da reserva de serviço chega nomeada à tela", () => {
  it("⭐ serviço sem cliente: a frase manda escolher o cliente, não 'confira o pedido'", async () => {
    const erro = await recusaDe("service_contact_not_found", "P0002");

    expect(erro.message).toContain("cliente");
    expect(erro.message).not.toContain("Não foi possível concluir a reserva");
  });

  it("motivo desconhecido continua genérico, mas leva o código técnico junto", async () => {
    const erro = await recusaDe("service_motivo_que_ainda_nao_tem_frase", "PT409");

    expect(erro.message).toContain("Não foi possível concluir a reserva");
    expect(erro.message).toContain("service_motivo_que_ainda_nao_tem_frase");
  });

  it("erro de SQL inesperado não vaza o texto do banco: só o SQLSTATE", async () => {
    const cru = 'duplicate key value violates unique constraint "calendar_appointments_pkey"';
    const erro = await recusaDe(cru, "23505");

    expect(erro.message).not.toContain("calendar_appointments_pkey");
    expect(erro.message).toContain("23505");
  });
});

describe("o ID que a tela mostra encontra a causa no servidor", () => {
  it("o log leva requestId, RPC, código e motivo originais", async () => {
    await recusaDe("service_contact_not_found", "P0002");

    expect(log.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        requestId: REQUEST_ID,
        rpc: "fn_calendar_service_book",
        code: "P0002",
        motivo: "service_contact_not_found",
      }),
    );
  });
});

describe("falha do banco não é recusa: repetir pode dar certo, e a reserva pode ter sido gravada", () => {
  const erroDe = async (code: string) =>
    (await rpcDoServico(bancoQueRecusa("fetch failed", code), ctx, "fn_calendar_service_book", {}).catch((e: unknown) => e)) as ApiError;
  const status = async (code: string) => (await erroDe(code)).status;

  it("o texto do banco fica no log, e não na tela", async () => {
    expect((await erroDe("57014")).message).not.toContain("fetch failed");
    expect(log.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: "57014", motivo: "fetch failed" }));
  });

  it.each([
    "", "ECONNRESET", "UND_ERR_SOCKET", "08006", "57P01", "57014", "55P03", "40P01", "53300", "XX000", "PGRST002", "PGRST003", "PGRST202",
  ])("código %s: 500", async (code) => {
    expect(await status(code)).toBe(500);
  });

  it.each([
    ["P0001", 422], ["22023", 422], ["23P01", 422], ["42501", 403], ["P0002", 404], ["PT409", 409], ["40001", 409],
  ])("o banco recusou com %s: %i", async (code, esperado) => {
    expect(await status(code)).toBe(esperado);
  });
});
