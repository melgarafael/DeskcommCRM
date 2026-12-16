import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HandlerCtx } from "@/lib/api/handlers/types";

/**
 * A33 — excluir o ÚLTIMO contato de uma pessoa apaga a pessoa (e, em cascata, os
 * vínculos dela com empresas). A pessoa que ainda tem outro contato, o contato
 * sem pessoa e a pessoa que nunca teve contato não são tocados.
 */

const auditSpy = vi.fn(async (_entrada: Record<string, unknown>) => undefined);
vi.mock("@/lib/audit", () => ({
  audit: (entrada: Record<string, unknown>) => auditSpy(entrada),
  isServiceRoleConfigured: () => false,
  hashEmail: (e: string) => e,
}));

vi.mock("@/lib/mcp/servidor-externo/do-agente/revogacao", () => ({
  revogarAcessosDoContato: async () => 0,
}));

const loggerWarn = vi.fn();
vi.mock("@/lib/logger", () => ({
  logger: { warn: (...a: unknown[]) => loggerWarn(...a), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

interface Chamada {
  tabela: string;
  op: "count" | "delete";
  filtros: Array<[string, unknown]>;
}

/** O cliente de SERVIÇO (admin): conta contatos da pessoa e apaga a pessoa. */
const adminChamadas: Chamada[] = [];
const adminCfg: {
  restantes: number;
  erroContagem: boolean;
  erroDelete: boolean;
  deleteAchou: boolean;
} = { restantes: 0, erroContagem: false, erroDelete: false, deleteAchou: true };

function cadeia(tabela: string, op: "count" | "delete"): Record<string, unknown> {
  const filtros: Array<[string, unknown]> = [];
  const c: Record<string, unknown> = {};
  const registra = () => adminChamadas.push({ tabela, op, filtros });
  c.eq = (col: string, v: unknown) => (filtros.push([col, v]), c);
  c.neq = (col: string, v: unknown) => (filtros.push([`neq:${col}`, v]), c);
  c.is = (col: string, v: unknown) => (filtros.push([`is:${col}`, v]), c);
  c.select = () => c;
  c.maybeSingle = async () => {
    registra();
    return adminCfg.erroDelete
      ? { data: null, error: { code: "42501", message: "negado" } }
      : { data: adminCfg.deleteAchou ? { id: "x" } : null, error: null };
  };
  c.then = (resolve: (v: unknown) => unknown) => {
    registra();
    return resolve(
      adminCfg.erroContagem
        ? { count: null, error: { message: "fora do ar" } }
        : { count: adminCfg.restantes, error: null },
    );
  };
  return c;
}

const ADMIN = {
  from: (tabela: string) => ({
    select: () => cadeia(tabela, "count"),
    delete: () => cadeia(tabela, "delete"),
  }),
};
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ADMIN }));

const ORG = "a33a0000-0000-4000-8000-000000000001";
const OUTRA_ORG = "a33a0000-0000-4000-8000-000000000002";
const CONTATO = "a33a0000-0000-4000-8000-0000000000c1";
const PESSOA = "a33a0000-0000-4000-8000-0000000000b1";
const USUARIO = "a33a0000-0000-4000-8000-0000000000a1";

/** O cliente da SESSÃO (RLS de quem chama): lê o contato e executa a função. */
const userCfg: { personId: string | null; restantesNaPrevia: number } = {
  personId: PESSOA,
  restantesNaPrevia: 0,
};
const userContagens: Chamada[] = [];

function clienteDaSessao(): unknown {
  return {
    from: (tabela: string) => ({
      select: (_cols?: string, opcoes?: { count?: string }) => {
        if (opcoes?.count) {
          const filtros: Array<[string, unknown]> = [];
          const c: Record<string, unknown> = {};
          c.eq = (col: string, v: unknown) => (filtros.push([col, v]), c);
          c.neq = (col: string, v: unknown) => (filtros.push([`neq:${col}`, v]), c);
          c.is = (col: string, v: unknown) => (filtros.push([`is:${col}`, v]), c);
          c.or = () => c;
          c.then = (resolve: (v: unknown) => unknown) => {
            userContagens.push({ tabela, op: "count", filtros });
            // `contacts` da pessoa na prévia; o resto (agenda, negócios) é zero.
            return resolve({ count: tabela === "contacts" ? userCfg.restantesNaPrevia : 0, error: null });
          };
          return c;
        }
        return {
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: CONTATO, organization_id: ORG, person_id: userCfg.personId },
                error: null,
              }),
            }),
          }),
        };
      },
    }),
    rpc: async (nome: string) =>
      nome === "fn_apagar_contato_com_historico" ? { data: true, error: null } : { data: null, error: null },
  };
}

function ctx(): HandlerCtx {
  return { organization_id: ORG, actor: { type: "user", id: USUARIO }, requestId: "req-a33" };
}

function auditoriasDe(acao: string): Array<Record<string, unknown>> {
  return auditSpy.mock.calls.map((c) => c[0]).filter((e) => e.action === acao);
}

import { deleteContactHandler, vinculosDoContatoHandler } from "@/app/api/v1/contacts/_handler";

describe("A33 — excluir o último contato apaga a pessoa", () => {
  beforeEach(() => {
    auditSpy.mockClear();
    loggerWarn.mockClear();
    adminChamadas.length = 0;
    userContagens.length = 0;
    adminCfg.restantes = 0;
    adminCfg.erroContagem = false;
    adminCfg.erroDelete = false;
    adminCfg.deleteAchou = true;
    userCfg.personId = PESSOA;
    userCfg.restantesNaPrevia = 0;
  });

  it("o último contato sai: a pessoa é apagada, filtrada pela organização, e a auditoria diz por quê", async () => {
    await expect(deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO)).resolves.toEqual({
      id: CONTATO,
    });

    const apagou = adminChamadas.find((c) => c.tabela === "people" && c.op === "delete");
    expect(apagou).toBeDefined();
    expect(apagou?.filtros).toEqual([
      ["organization_id", ORG],
      ["id", PESSOA],
    ]);

    const a = auditoriasDe("people.deleted");
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({
      organizationId: ORG,
      actorUserId: USUARIO,
      resourceType: "people",
      resourceId: PESSOA,
      requestId: "req-a33",
    });
    expect(a[0]?.metadata).toMatchObject({ motivo: "ultimo_contato_excluido", contact_id: CONTATO });
  });

  it("a contagem ignora contatos fundidos em outro e é da organização de quem chama", async () => {
    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    const contagem = adminChamadas.find((c) => c.tabela === "contacts" && c.op === "count");
    expect(contagem?.filtros).toEqual([
      ["organization_id", ORG],
      ["person_id", PESSOA],
      ["is:is_merged_into", null],
    ]);
    expect(JSON.stringify(adminChamadas)).not.toContain(OUTRA_ORG);
  });

  it("a pessoa que ainda tem outro contato fica", async () => {
    adminCfg.restantes = 1;

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(adminChamadas.some((c) => c.op === "delete")).toBe(false);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
    // O contato saiu do mesmo jeito.
    expect(auditoriasDe("contact.deleted")).toHaveLength(1);
  });

  it("contato sem pessoa não toca em `people` nem no cliente de serviço", async () => {
    userCfg.personId = null;

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(adminChamadas).toHaveLength(0);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
  });

  it("se a contagem falha, a pessoa NÃO é apagada e a exclusão do contato continua valendo", async () => {
    adminCfg.erroContagem = true;

    await expect(deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO)).resolves.toEqual({
      id: CONTATO,
    });

    expect(adminChamadas.some((c) => c.op === "delete")).toBe(false);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
    expect(auditoriasDe("contact.deleted")).toHaveLength(1);
  });

  it("se apagar a pessoa falha, o contato continua excluído, deixa aviso no log e não audita exclusão de pessoa", async () => {
    adminCfg.erroDelete = true;

    await expect(deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO)).resolves.toEqual({
      id: CONTATO,
    });

    expect(auditoriasDe("people.deleted")).toHaveLength(0);
    expect(auditoriasDe("contact.deleted")).toHaveLength(1);
    expect(loggerWarn).toHaveBeenCalledWith(
      "people.delete_empty_failed",
      expect.objectContaining({ organization_id: ORG, person_id: PESSOA }),
    );
  });

  it("pessoa que outra sessão já apagou: nada a auditar", async () => {
    adminCfg.deleteAchou = false;

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(auditoriasDe("people.deleted")).toHaveLength(0);
  });
});

describe("A33 — a prévia do diálogo 'Excluir contato?' avisa que a pessoa sai junto", () => {
  beforeEach(() => {
    userContagens.length = 0;
    userCfg.personId = PESSOA;
    userCfg.restantesNaPrevia = 0;
  });

  it("é o último contato da pessoa: pessoa_sai_junto = true, e a contagem não conta o próprio contato", async () => {
    const out = await vinculosDoContatoHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(out.pessoa_sai_junto).toBe(true);
    const contagem = userContagens.find((c) => c.tabela === "contacts");
    expect(contagem?.filtros).toEqual([
      ["organization_id", ORG],
      ["person_id", PESSOA],
      ["is:is_merged_into", null],
      [`neq:id`, CONTATO],
    ]);
  });

  it("a pessoa tem outro contato: pessoa_sai_junto = false", async () => {
    userCfg.restantesNaPrevia = 2;

    const out = await vinculosDoContatoHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(out.pessoa_sai_junto).toBe(false);
  });

  it("contato sem pessoa: pessoa_sai_junto = false e nenhuma contagem de contatos da pessoa", async () => {
    userCfg.personId = null;

    const out = await vinculosDoContatoHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(out.pessoa_sai_junto).toBe(false);
    expect(userContagens.some((c) => c.tabela === "contacts")).toBe(false);
  });
});
