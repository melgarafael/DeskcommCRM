/**
 * #6861: o 500 que sai pelo `fail()` diz no log o que o causou.
 *
 * O caso da issue: o app subiu numa versão cuja migration não tinha sido
 * aplicada, a Central pedia a coluna `negocios`, que o banco ainda não tinha, e o
 * log só trazia "api: resposta de erro sem log da rota". O erro do banco vai
 * agora para a linha de log, com a dica, e nunca para a resposta.
 */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET as central } from "@/app/api/v1/ai/inbox/route";
import { DICA_DE_ESQUEMA } from "@/lib/api/causa-do-erro";
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { registrarRequestIdLogado } from "@/lib/log/request-id-logado";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const LINHA = "api: resposta de erro sem log da rota";
const COLUNA_AUSENTE = { message: "column agent_inbox_items.negocios does not exist", code: "42703" };

/** O contexto da linha de log do `fail()`; falha se ela não saiu. */
function linhaDoFail(): Record<string, unknown> {
  const chamada = vi.mocked(logger.error).mock.calls.find(([msg]) => msg === LINHA);
  if (!chamada) throw new Error("o fail() não gravou a linha dele");
  return chamada[1] as Record<string, unknown>;
}

beforeEach(() => {
  vi.mocked(logger.error).mockClear();
});

describe("fail(): a causa do 5xx vai para o log", () => {
  it("coluna ausente: o log leva o erro do banco, o código e a dica", () => {
    fail("internal_error", "Falha ao carregar.", 500, { causa: COLUNA_AUSENTE });
    expect(linhaDoFail()).toMatchObject({
      code: "internal_error",
      status: 500,
      causa: COLUNA_AUSENTE.message,
      causa_codigo: "42703",
      dica: DICA_DE_ESQUEMA,
    });
  });

  it("função ausente no PostgREST (PGRST202), só pelo texto, também leva a dica", () => {
    fail("internal_error", "Falha.", 500, {
      causa: "Could not find the function public.fn_exemplo(p_org) in the schema cache",
    });
    expect(linhaDoFail().dica).toBe(DICA_DE_ESQUEMA);
  });

  it("erro que não é de esquema: o log leva a causa, sem a dica", () => {
    fail("internal_error", "Falha.", 500, {
      causa: { message: "canceling statement due to statement timeout", code: "57014" },
    });
    const linha = linhaDoFail();
    expect(linha).toMatchObject({ causa: "canceling statement due to statement timeout", causa_codigo: "57014" });
    expect(linha).not.toHaveProperty("dica");
  });

  it("sem causa, a mensagem que repassa o erro de esquema do banco entra no log", () => {
    fail("db_error", 'relation "public.contratos_honorarios" does not exist', 500);
    expect(linhaDoFail()).toMatchObject({
      causa: 'relation "public.contratos_honorarios" does not exist',
      dica: DICA_DE_ESQUEMA,
    });
  });

  it("sem causa e com mensagem de tela, a linha é a de sempre", () => {
    const requestId = randomUUID();
    fail("internal_error", "Falha ao salvar.", 500, { requestId });
    expect(linhaDoFail()).toEqual({ requestId, code: "internal_error", status: 500 });
  });

  it("a causa nunca vai para a resposta", async () => {
    const res = fail("internal_error", "Falha ao carregar.", 500, { causa: COLUNA_AUSENTE });
    const corpo = JSON.stringify(await res.json());
    expect(corpo).not.toContain("negocios");
    expect(corpo).not.toContain("42703");
  });

  it("causa longa é cortada no teto", () => {
    fail("internal_error", "Falha.", 500, { causa: `x${"y".repeat(2000)}` });
    expect((linhaDoFail().causa as string).length).toBe(500);
  });

  it("details e hint do erro do banco ficam fora do log", () => {
    fail("internal_error", "Falha.", 500, {
      causa: {
        message: 'duplicate key value violates unique constraint "contacts_email_key"',
        code: "23505",
        details: "Key (email)=(ana@x.com) already exists.",
        hint: "dica-que-nao-pode-sair",
      },
    });
    const linha = JSON.stringify(linhaDoFail());
    expect(linha).toContain("23505");
    expect(linha).not.toContain("ana@x.com");
    expect(linha).not.toContain("dica-que-nao-pode-sair");
  });

  it("4xx com causa segue sem linha de log", () => {
    fail("conflict", "Já existe.", 409, { causa: COLUNA_AUSENTE });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("rota que já gravou o próprio log segue sem a linha do fail()", () => {
    const requestId = randomUUID();
    registrarRequestIdLogado({ requestId });
    fail("internal_error", "Falha.", 500, { requestId, causa: COLUNA_AUSENTE });
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe("Central de avisos com o banco sem a coluna `negocios` (o caso da #6861)", () => {
  /** Responde a qualquer leitura; a que pede `negocios` falha como o Postgres falharia. */
  function cliente() {
    return {
      from() {
        let colunas = "";
        const cadeia = {
          select: (c: string) => { colunas = c; return cadeia; },
          eq: () => cadeia,
          or: () => cadeia,
          order: () => cadeia,
          lt: () => cadeia,
          gte: () => cadeia,
          in: () => cadeia,
          limit: () => cadeia,
          range: () => cadeia,
          then: (resolve: (r: unknown) => unknown) =>
            Promise.resolve(
              colunas.includes("negocios") ? { data: null, error: COLUNA_AUSENTE } : { data: [], error: null },
            ).then(resolve),
        };
        return cadeia;
      },
    };
  }

  beforeEach(() => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true, org: { orgId: "org", role: "agent", name: "Org" }, user: { id: "ana", idioma: "pt-BR" },
    } as Awaited<ReturnType<typeof requireRole>>);
    vi.mocked(createAdminClient).mockReturnValue(cliente() as unknown as ReturnType<typeof createAdminClient>);
    vi.mocked(createClient).mockResolvedValue(cliente() as unknown as Awaited<ReturnType<typeof createClient>>);
  });

  it("o 500 continua o mesmo na tela, e o log diz qual coluna falta e o que fazer", async () => {
    const res = await central(new NextRequest("http://localhost/api/v1/ai/inbox"));

    expect(res.status).toBe(500);
    const corpo = await res.json();
    expect(corpo.error.message).toBe("Falha ao carregar os avisos.");
    expect(JSON.stringify(corpo)).not.toContain("negocios");

    expect(linhaDoFail()).toMatchObject({
      requestId: res.headers.get("X-Request-Id"),
      causa: COLUNA_AUSENTE.message,
      dica: DICA_DE_ESQUEMA,
    });
  });
});
