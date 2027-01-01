import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HandlerCtx } from "@/lib/api/handlers/types";

/**
 * A33 — excluir o ÚLTIMO contato de uma pessoa apaga a pessoa (e, em cascata, os
 * vínculos dela com empresas) QUANDO quem exclui leva a pessoa junto: gerente e
 * administrador sempre; o atendente só quando a empresa ligou a opção
 * "Atendente pode remover a pessoa que ficou sem contato" (doc 544, opção B).
 * Sem a opção, com o atendente o contato sai e a pessoa fica. A pessoa que ainda
 * tem outro contato e o contato sem pessoa não são tocados.
 *
 * O papel é perguntado ao banco pela função das policies (`fn_role_at_least`),
 * com o cliente da SESSÃO. Gerente apaga pela sessão; o atendente com a opção,
 * pelo cliente de serviço (a RLS não o deixa). A resposta real da função e da
 * policy, por papel, é medida em `tests/invariants/companies-people-rls.test.ts`.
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

/** O módulo Empresas e pessoas (`crm_b2b`) está ligado para a empresa. */
const moduloCrmB2b = vi.hoisted(() => ({ ligado: true }));
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: async (_db: unknown, modulo: string) => modulo === "crm_b2b" && moduloCrmB2b.ligado,
}));

/** Tudo o que o cliente de SERVIÇO recebeu (só o caminho do atendente com a opção o usa). */
const tabelasNoServico: string[] = [];
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => clienteDeServico(),
}));

const ORG = "a33a0000-0000-4000-8000-000000000001";
const OUTRA_ORG = "a33a0000-0000-4000-8000-000000000002";
const CONTATO = "a33a0000-0000-4000-8000-0000000000c1";
const PESSOA = "a33a0000-0000-4000-8000-0000000000b1";
const USUARIO = "a33a0000-0000-4000-8000-0000000000a1";

interface Chamada {
  tabela: string;
  op: "count" | "delete" | "papel";
  filtros: Array<[string, unknown]>;
}

/** Tudo o que o cliente da SESSÃO (RLS de quem chama) recebeu. */
const chamadas: Chamada[] = [];
/** Contagens e exclusões feitas pelo cliente de SERVIÇO. */
const chamadasNoServico: Chamada[] = [];

const NIVEL = { viewer: 1, agent: 2, manager: 3, admin: 4 } as const;
type Papel = keyof typeof NIVEL;

const cfg: {
  personId: string | null;
  /** O papel de quem chama, como `fn_role_at_least` o enxerga. */
  papel: Papel;
  /** `settings.crm.atendente_remove_pessoa_sem_contato` da empresa. */
  opcao: unknown;
  erroNaOpcao: boolean;
  erroNoPapel: boolean;
  /** Contatos da pessoa (fora o que está saindo, na prévia). */
  restantes: number;
  erroContagem: boolean;
  erroDelete: boolean;
  deleteAchou: boolean;
} = {
  personId: PESSOA,
  papel: "manager",
  opcao: undefined,
  erroNaOpcao: false,
  erroNoPapel: false,
  restantes: 0,
  erroContagem: false,
  erroDelete: false,
  deleteAchou: true,
};

function cadeia(
  tabela: string,
  op: "count" | "delete",
  destino: Chamada[] = chamadas,
): Record<string, unknown> {
  const filtros: Array<[string, unknown]> = [];
  const c: Record<string, unknown> = {};
  const registra = () => destino.push({ tabela, op, filtros });
  c.eq = (col: string, v: unknown) => (filtros.push([col, v]), c);
  c.neq = (col: string, v: unknown) => (filtros.push([`neq:${col}`, v]), c);
  c.is = (col: string, v: unknown) => (filtros.push([`is:${col}`, v]), c);
  c.or = () => c;
  c.select = () => c;
  c.maybeSingle = async () => {
    registra();
    return cfg.erroDelete
      ? { data: null, error: { code: "42501", message: "negado" } }
      : { data: cfg.deleteAchou ? { id: "x" } : null, error: null };
  };
  c.then = (resolve: (v: unknown) => unknown) => {
    registra();
    // `contacts` é a contagem dos contatos da pessoa; o resto (agenda, negócios) é zero.
    if (tabela !== "contacts") return resolve({ count: 0, error: null });
    return resolve(
      cfg.erroContagem
        ? { count: null, error: { message: "fora do ar" } }
        : { count: cfg.restantes, error: null },
    );
  };
  return c;
}

function clienteDaSessao(): unknown {
  return {
    from: (tabela: string) => ({
      select: (_cols?: string, opcoes?: { count?: string }) => {
        if (opcoes?.count) return cadeia(tabela, "count");
        return {
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: CONTATO, organization_id: ORG, person_id: cfg.personId },
                error: null,
              }),
            }),
          }),
        };
      },
      delete: () => cadeia(tabela, "delete"),
    }),
    rpc: async (nome: string, args?: Record<string, unknown>) => {
      if (nome === "fn_apagar_contato_com_historico") return { data: true, error: null };
      if (nome === "fn_role_at_least") {
        chamadas.push({ tabela: nome, op: "papel", filtros: Object.entries(args ?? {}) });
        const minimo = args?.p_min as Papel;
        return cfg.erroNoPapel
          ? { data: null, error: { message: "fora do ar" } }
          : { data: NIVEL[cfg.papel] >= NIVEL[minimo], error: null };
      }
      return { data: null, error: null };
    },
  };
}

function clienteDeServico(): unknown {
  return {
    from: (tabela: string) => {
      tabelasNoServico.push(tabela);
      if (tabela === "organizations") {
        return {
          select: () => ({
            eq: (col: string, v: unknown) => {
              expect([col, v]).toEqual(["id", ORG]);
              return {
                maybeSingle: async () =>
                  cfg.erroNaOpcao
                    ? { data: null, error: { message: "fora do ar" } }
                    : {
                        data: { settings: { crm: { atendente_remove_pessoa_sem_contato: cfg.opcao } } },
                        error: null,
                      },
              };
            },
          }),
        };
      }
      return {
        select: () => cadeia(tabela, "count", chamadasNoServico),
        delete: () => cadeia(tabela, "delete", chamadasNoServico),
      };
    },
  };
}

function ctx(): HandlerCtx {
  return { organization_id: ORG, actor: { type: "user", id: USUARIO }, requestId: "req-a33" };
}

function auditoriasDe(acao: string): Array<Record<string, unknown>> {
  return auditSpy.mock.calls.map((c) => c[0]).filter((e) => e.action === acao);
}

const apagouPessoa = () => chamadas.some((c) => c.tabela === "people" && c.op === "delete");
const apagouPeloServico = () => chamadasNoServico.some((c) => c.tabela === "people" && c.op === "delete");

function zera(): void {
  auditSpy.mockClear();
  loggerWarn.mockClear();
  chamadas.length = 0;
  chamadasNoServico.length = 0;
  tabelasNoServico.length = 0;
  moduloCrmB2b.ligado = true;
  cfg.personId = PESSOA;
  cfg.papel = "manager";
  cfg.opcao = undefined;
  cfg.erroNaOpcao = false;
  cfg.erroNoPapel = false;
  cfg.restantes = 0;
  cfg.erroContagem = false;
  cfg.erroDelete = false;
  cfg.deleteAchou = true;
}

import { deleteContactHandler, vinculosDoContatoHandler } from "@/app/api/v1/contacts/_handler";
import { atendenteRemovePessoaSemContatoLigado } from "@/lib/schemas/settings";

describe("A33 — excluir o último contato apaga a pessoa, para quem pode excluir pessoa", () => {
  beforeEach(zera);

  it("gerente exclui o último contato: a pessoa é apagada, filtrada pela organização, e a auditoria diz por quê", async () => {
    await expect(deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO)).resolves.toEqual({
      id: CONTATO,
    });

    const apagou = chamadas.find((c) => c.tabela === "people" && c.op === "delete");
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

  it("atendente, sem a opção da empresa, exclui o último contato: o contato sai e a pessoa FICA", async () => {
    cfg.papel = "agent";

    await expect(deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO)).resolves.toEqual({
      id: CONTATO,
    });

    expect(apagouPessoa()).toBe(false);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
    expect(auditoriasDe("contact.deleted")).toHaveLength(1);
  });

  it("quem pode é decidido pela função da policy, na organização de quem chama, e sem o cliente de serviço", async () => {
    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(chamadas.filter((c) => c.op === "papel")).toEqual([
      {
        tabela: "fn_role_at_least",
        op: "papel",
        filtros: [
          ["p_org", ORG],
          ["p_min", "manager"],
        ],
      },
    ]);
    // Controle: a pessoa saiu, e saiu pela sessão.
    expect(apagouPessoa()).toBe(true);
    expect(tabelasNoServico).toEqual([]);
  });

  it("se o banco não responde quem pode, a pessoa NÃO é apagada", async () => {
    cfg.erroNoPapel = true;

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(apagouPessoa()).toBe(false);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
    expect(auditoriasDe("contact.deleted")).toHaveLength(1);
  });

  it("a contagem ignora contatos fundidos em outro e é da organização de quem chama", async () => {
    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    const contagem = chamadas.find((c) => c.tabela === "contacts" && c.op === "count");
    expect(contagem?.filtros).toEqual([
      ["organization_id", ORG],
      ["person_id", PESSOA],
      ["is:is_merged_into", null],
    ]);
    expect(JSON.stringify(chamadas)).not.toContain(OUTRA_ORG);
  });

  it("a pessoa que ainda tem outro contato fica", async () => {
    cfg.restantes = 1;

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(chamadas.some((c) => c.op === "delete")).toBe(false);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
    // O contato saiu do mesmo jeito.
    expect(auditoriasDe("contact.deleted")).toHaveLength(1);
  });

  it("contato sem pessoa não pergunta o papel nem toca em `people`", async () => {
    cfg.personId = null;

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(chamadas.some((c) => c.op === "papel" || c.tabela === "people")).toBe(false);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
  });

  it("se a contagem falha, a pessoa NÃO é apagada e a exclusão do contato continua valendo", async () => {
    cfg.erroContagem = true;

    await expect(deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO)).resolves.toEqual({
      id: CONTATO,
    });

    expect(chamadas.some((c) => c.op === "delete")).toBe(false);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
    expect(auditoriasDe("contact.deleted")).toHaveLength(1);
  });

  it("se apagar a pessoa falha, o contato continua excluído, deixa aviso no log e não audita exclusão de pessoa", async () => {
    cfg.erroDelete = true;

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

  it("nenhuma linha apagada (outra sessão já apagou, ou o banco recusou): nada a auditar", async () => {
    cfg.deleteAchou = false;

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(auditoriasDe("people.deleted")).toHaveLength(0);
  });
});

describe("A33 — a prévia do diálogo 'Excluir contato?' avisa que a pessoa sai junto", () => {
  beforeEach(zera);

  it("gerente, último contato da pessoa: pessoa_sai_junto = true, e a contagem não conta o próprio contato", async () => {
    const out = await vinculosDoContatoHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(out.pessoa_sai_junto).toBe(true);
    const contagem = chamadas.find((c) => c.tabela === "contacts");
    expect(contagem?.filtros).toEqual([
      ["organization_id", ORG],
      ["person_id", PESSOA],
      ["is:is_merged_into", null],
      [`neq:id`, CONTATO],
    ]);
  });

  it("atendente sem a opção, último contato da pessoa: pessoa_sai_junto = false (com ele a pessoa fica)", async () => {
    cfg.papel = "agent";

    const out = await vinculosDoContatoHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(out.pessoa_sai_junto).toBe(false);
  });

  it("a pessoa tem outro contato: pessoa_sai_junto = false", async () => {
    cfg.restantes = 2;

    const out = await vinculosDoContatoHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(out.pessoa_sai_junto).toBe(false);
  });

  it("contato sem pessoa: pessoa_sai_junto = false e nenhuma contagem de contatos da pessoa", async () => {
    cfg.personId = null;

    const out = await vinculosDoContatoHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(out.pessoa_sai_junto).toBe(false);
    expect(chamadas.some((c) => c.tabela === "contacts")).toBe(false);
  });
});

describe("doc 544 (B) — a opção da empresa deixa o atendente levar a pessoa junto", () => {
  beforeEach(() => {
    zera();
    cfg.papel = "agent";
    cfg.opcao = true;
  });

  it("a opção só liga com o booleano true; ausente, false, a string \"true\" e lixo são desligado", () => {
    expect(atendenteRemovePessoaSemContatoLigado({ crm: { atendente_remove_pessoa_sem_contato: true } })).toBe(true);
    for (const valor of [undefined, false, "true", 1, null, {}]) {
      expect(atendenteRemovePessoaSemContatoLigado({ crm: { atendente_remove_pessoa_sem_contato: valor } })).toBe(false);
    }
    expect(atendenteRemovePessoaSemContatoLigado(null)).toBe(false);
    expect(atendenteRemovePessoaSemContatoLigado({ crm: "lixo" })).toBe(false);
  });

  it("atendente com a opção ligada exclui o último contato: a pessoa sai, pelo serviço, filtrada pela organização", async () => {
    await expect(deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO)).resolves.toEqual({
      id: CONTATO,
    });

    // A sessão do atendente não apaga nada em `people` (a RLS não deixaria).
    expect(apagouPessoa()).toBe(false);
    const apagou = chamadasNoServico.find((c) => c.tabela === "people" && c.op === "delete");
    expect(apagou?.filtros).toEqual([
      ["organization_id", ORG],
      ["id", PESSOA],
    ]);
    // A contagem também é do serviço: a sessão pode não enxergar o contato do colega.
    expect(chamadasNoServico.find((c) => c.tabela === "contacts" && c.op === "count")?.filtros).toEqual([
      ["organization_id", ORG],
      ["person_id", PESSOA],
      ["is:is_merged_into", null],
    ]);
    expect(JSON.stringify(chamadasNoServico)).not.toContain(OUTRA_ORG);

    const a = auditoriasDe("people.deleted");
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ organizationId: ORG, actorUserId: USUARIO, resourceId: PESSOA });
    expect(a[0]?.metadata).toMatchObject({
      motivo: "ultimo_contato_excluido",
      contact_id: CONTATO,
      pela_opcao_da_empresa: true,
    });
    // A exclusão passou por cima da RLS: a auditoria diz isso.
    expect(a[0]?.bypassedRls).toBe(true);
  });

  it("com o módulo Empresas e pessoas desligado, a opção ligada não leva a pessoa", async () => {
    moduloCrmB2b.ligado = false;

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(apagouPeloServico()).toBe(false);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
    expect(auditoriasDe("contact.deleted")).toHaveLength(1);
  });

  it("os papéis são perguntados à função das policies, gerente primeiro, na organização de quem chama", async () => {
    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(chamadas.filter((c) => c.op === "papel").map((c) => c.filtros)).toEqual([
      [
        ["p_org", ORG],
        ["p_min", "manager"],
      ],
      [
        ["p_org", ORG],
        ["p_min", "agent"],
      ],
    ]);
  });

  it("atendente com a opção ligada, mas a pessoa ainda tem outro contato: a pessoa fica", async () => {
    cfg.restantes = 1;

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(apagouPeloServico()).toBe(false);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
    expect(auditoriasDe("contact.deleted")).toHaveLength(1);
  });

  it.each([
    ["desligada", false],
    ["ausente", undefined],
    ["a string \"true\"", "true"],
  ])("atendente com a opção %s: a pessoa fica e o serviço só lê a opção", async (_nome, valor) => {
    cfg.opcao = valor;

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(apagouPessoa()).toBe(false);
    expect(apagouPeloServico()).toBe(false);
    expect(tabelasNoServico).toEqual(["organizations"]);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
  });

  it("se a leitura da opção falha, a pessoa fica", async () => {
    cfg.erroNaOpcao = true;

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(apagouPeloServico()).toBe(false);
    expect(auditoriasDe("people.deleted")).toHaveLength(0);
    expect(auditoriasDe("contact.deleted")).toHaveLength(1);
  });

  it("visualizador, mesmo com a opção ligada: a pessoa fica e o serviço nem é consultado", async () => {
    cfg.papel = "viewer";

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(apagouPessoa()).toBe(false);
    expect(apagouPeloServico()).toBe(false);
    expect(tabelasNoServico).toEqual([]);
  });

  it("gerente, com a opção ligada: continua apagando pela própria sessão, sem o serviço", async () => {
    cfg.papel = "manager";

    await deleteContactHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(apagouPessoa()).toBe(true);
    expect(tabelasNoServico).toEqual([]);
    expect(auditoriasDe("people.deleted")[0]?.metadata).not.toHaveProperty("pela_opcao_da_empresa");
    // A sessão do gerente apaga dentro da RLS, então a marca fica desligada.
    expect(auditoriasDe("people.deleted")[0]?.bypassedRls).toBe(false);
  });

  it("prévia: atendente com a opção ligada, último contato: pessoa_sai_junto = true, contado pelo serviço", async () => {
    const out = await vinculosDoContatoHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(out.pessoa_sai_junto).toBe(true);
    expect(chamadasNoServico.find((c) => c.tabela === "contacts")?.filtros).toEqual([
      ["organization_id", ORG],
      ["person_id", PESSOA],
      ["is:is_merged_into", null],
      ["neq:id", CONTATO],
    ]);
  });

  it("prévia: atendente com a opção desligada: pessoa_sai_junto = false", async () => {
    cfg.opcao = false;

    const out = await vinculosDoContatoHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(out.pessoa_sai_junto).toBe(false);
  });

  it("prévia: visualizador com a opção ligada: pessoa_sai_junto = false", async () => {
    cfg.papel = "viewer";

    const out = await vinculosDoContatoHandler(clienteDaSessao() as never, ctx(), CONTATO);

    expect(out.pessoa_sai_junto).toBe(false);
  });
});
