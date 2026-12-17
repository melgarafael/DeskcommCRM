import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HandlerCtx } from "@/lib/api/handlers/types";

/**
 * A33 — (1) `deletePersonHandler`: a exclusão manual da pessoa (piso `manager`,
 * decidido pela rota) e (2) o "desfazer" de `createPersonHandler`, que precisa
 * rodar com a chave de serviço: o atendente cria a pessoa, mas a RLS de `people`
 * só deixa o gerente apagar, e pela sessão o desfazer afetava 0 linhas em silêncio.
 */

const auditSpy = vi.fn(async (_entrada: Record<string, unknown>) => undefined);
vi.mock("@/lib/audit", () => ({
  audit: (entrada: Record<string, unknown>) => auditSpy(entrada),
}));

const loggerError = vi.fn();
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: (...a: unknown[]) => loggerError(...a), info: vi.fn(), debug: vi.fn() },
}));

const adminApagou: Array<Array<[string, unknown]>> = [];
const adminCfg: { erro: boolean } = { erro: false };
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => ({
      delete: () => {
        const filtros: Array<[string, unknown]> = [["tabela", tabela]];
        const c: Record<string, unknown> = {};
        c.eq = (col: string, v: unknown) => (filtros.push([col, v]), c);
        c.then = (resolve: (v: unknown) => unknown) => {
          adminApagou.push(filtros);
          return resolve({ error: adminCfg.erro ? { code: "XX000", message: "caiu" } : null });
        };
        return c;
      },
    }),
  }),
}));

import { createPersonHandler, deletePersonHandler } from "@/lib/crm-b2b/people-handler";

const ORG = "a33b0000-0000-4000-8000-000000000001";
const PESSOA = "a33b0000-0000-4000-8000-0000000000b1";
const EMPRESA = "a33b0000-0000-4000-8000-0000000000e1";
const USUARIO = "a33b0000-0000-4000-8000-0000000000a1";

function ctx(): HandlerCtx {
  return { organization_id: ORG, actor: { type: "user", id: USUARIO }, requestId: "req-a33b" };
}

describe("deletePersonHandler", () => {
  beforeEach(() => {
    auditSpy.mockClear();
  });

  function clienteDeExclusao(resposta: { data: unknown; error: unknown }, filtros: Array<[string, unknown]>) {
    return {
      from: () => ({
        delete: () => {
          const c: Record<string, unknown> = {};
          c.eq = (col: string, v: unknown) => (filtros.push([col, v]), c);
          c.select = () => c;
          c.maybeSingle = async () => resposta;
          return c;
        },
      }),
    };
  }

  it("apaga a pessoa da organização de quem chama e audita com o motivo 'manual'", async () => {
    const filtros: Array<[string, unknown]> = [];
    const out = await deletePersonHandler(
      clienteDeExclusao({ data: { id: PESSOA }, error: null }, filtros) as never,
      ctx(),
      USUARIO,
      PESSOA,
    );

    expect(out).toEqual({ id: PESSOA });
    expect(filtros).toEqual([
      ["organization_id", ORG],
      ["id", PESSOA],
    ]);
    expect(auditSpy).toHaveBeenCalledTimes(1);
    expect(auditSpy.mock.calls[0]?.[0]).toMatchObject({
      action: "people.deleted",
      organizationId: ORG,
      resourceType: "people",
      resourceId: PESSOA,
      metadata: { motivo: "manual" },
    });
  });

  it("pessoa que não existe (ou de outra organização): 404 e nenhuma auditoria", async () => {
    await expect(
      deletePersonHandler(clienteDeExclusao({ data: null, error: null }, []) as never, ctx(), USUARIO, PESSOA),
    ).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it("falha do banco: 500 e nenhuma auditoria", async () => {
    await expect(
      deletePersonHandler(
        clienteDeExclusao({ data: null, error: { message: "caiu" } }, []) as never,
        ctx(),
        USUARIO,
        PESSOA,
      ),
    ).rejects.toMatchObject({ status: 500 });
    expect(auditSpy).not.toHaveBeenCalled();
  });
});

describe("createPersonHandler — o desfazer roda com a chave de serviço", () => {
  beforeEach(() => {
    auditSpy.mockClear();
    loggerError.mockClear();
    adminApagou.length = 0;
    adminCfg.erro = false;
  });

  /** A sessão (atendente): cria a pessoa, recusa o vínculo e NÃO deve apagar nada. */
  function sessaoDoAtendente() {
    const apagouPelaSessao = vi.fn();
    const cliente = {
      from: (tabela: string) => {
        if (tabela === "people") {
          return {
            insert: () => ({
              select: () => ({ single: async () => ({ data: { id: PESSOA }, error: null }) }),
            }),
            delete: apagouPelaSessao,
          };
        }
        return { insert: async () => ({ error: { code: "23503", message: "empresa não existe" } }) };
      },
    };
    return { cliente, apagouPelaSessao };
  }

  it("vínculo recusado: a pessoa recém-criada é apagada pelo cliente de serviço, filtrada pela organização", async () => {
    const { cliente, apagouPelaSessao } = sessaoDoAtendente();

    await expect(
      createPersonHandler(cliente as never, ctx(), USUARIO, { full_name: "Pessoa de teste", company_id: EMPRESA }),
    ).rejects.toMatchObject({ status: 422 });

    expect(apagouPelaSessao).not.toHaveBeenCalled();
    expect(adminApagou).toEqual([
      [
        ["tabela", "people"],
        ["organization_id", ORG],
        ["id", PESSOA],
      ],
    ]);
  });

  it("se nem o desfazer passa, deixa o erro no log com o id (sem nome nem e-mail) e devolve o mesmo 422", async () => {
    adminCfg.erro = true;
    const { cliente } = sessaoDoAtendente();

    await expect(
      createPersonHandler(cliente as never, ctx(), USUARIO, { full_name: "Pessoa de teste", company_id: EMPRESA }),
    ).rejects.toMatchObject({ status: 422 });

    expect(loggerError).toHaveBeenCalledWith(
      "people.create_rollback_failed",
      expect.objectContaining({ organization_id: ORG, person_id: PESSOA }),
    );
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain("Pessoa de teste");
  });
});
