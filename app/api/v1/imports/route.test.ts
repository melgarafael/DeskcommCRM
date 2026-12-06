// @vitest-environment node
/**
 * POST /api/v1/imports — a PRÉVIA (A23, #4888).
 *
 * `previa=true` não grava NADA: nem o lote, nem linha. Sem `previa`, o servidor
 * classifica de novo e passa o veredito para o processador, que grava só as `nova`.
 * Só as fronteiras (autenticação, leitura da base, processador) são dubladas;
 * multipart e CSV são reais.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Previa from "@/lib/crm-b2b/import-previa";
import type * as RouteHelpers from "@/lib/crm-b2b/route-helpers";
import type { LinhaClassificada } from "@/lib/crm-b2b/import-previa";

const h = vi.hoisted(() => ({
  from: vi.fn(),
  classificadas: [] as LinhaClassificada[],
  processar: vi.fn(),
  carteira: vi.fn(),
  contatoNovo: vi.fn(),
  papel: "manager" as string | undefined,
  /** O que o cliente de serviço devolve para "o dono escolhido é membro ativo?". */
  membro: { data: { user_id: "x" }, error: null } as { data: unknown; error: unknown },
  filtrosDoMembro: [] as Array<[string, ...unknown[]]>,
  ator: { type: "user", id: "11111111-1111-4111-8111-111111111111" } as { type: string; id: string },
}));

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/crm-b2b/route-helpers", async (original) => ({
  ...(await original<typeof RouteHelpers>()),
  seModuloB2bDesligado: vi.fn(async () => null),
}));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => ({
    ok: true,
    supabase: { from: h.from },
    organizationId: "22222222-2222-4222-8222-222222222222",
    actor: h.ator,
    apiTokenId: h.ator.type === "user" ? null : "tok-1",
    ...(h.ator.type === "user" && h.papel ? { papelDaSessao: h.papel } : {}),
    idioma: "pt-BR",
  })),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/crm-b2b/import-previa", async (original) => ({
  ...(await original<typeof Previa>()),
  previaDaImportacao: vi.fn(async () => h.classificadas),
}));
vi.mock("@/lib/crm-b2b/import-process", () => ({
  processCompaniesPeopleImport: (...args: unknown[]) => h.processar(...args),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    // Cadeia que registra cada filtro: o teste cobra o MESMO predicado da função do banco.
    const cadeia: Record<string, unknown> = { admin: true };
    for (const metodo of ["from", "select", "eq", "is", "not", "in"]) {
      cadeia[metodo] = (...args: unknown[]) => {
        h.filtrosDoMembro.push([metodo, ...args]);
        return cadeia;
      };
    }
    cadeia.maybeSingle = async () => h.membro;
    return cadeia;
  },
}));
vi.mock("@/lib/crm-b2b/import-carteira", () => ({
  definirCarteiraDoLote: (...args: unknown[]) => h.carteira(...args),
}));
vi.mock("@/lib/crm-b2b/import-contato-novo", () => ({
  anunciarContatosNovosDoLote: (...args: unknown[]) => h.contatoNovo(...args),
}));
vi.mock("@/lib/users/nome-do-atendente", () => ({
  nomesDosAtendentes: vi.fn(async () => new Map([["u-dono", "Carla Dono"]])),
}));

import { POST } from "./route";

const CSV = "Pessoa,Telefone,Email\nAna,11988887777,ana@x.com\nBia,11977776666,bia@x.com\nCida,,cida@x.com\n";

function pedido(extra: Record<string, string> = {}): Request {
  const form = new FormData();
  form.set("file", new File([CSV], "lista.csv", { type: "text/csv" }));
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return new Request("https://crm.exemplo/api/v1/imports", { method: "POST", body: form });
}

beforeEach(() => {
  h.from.mockReset();
  h.carteira.mockReset();
  h.carteira.mockResolvedValue({ definidos: 1, falhas: 0 });
  h.contatoNovo.mockReset();
  h.contatoNovo.mockResolvedValue({ anunciados: 0, falhas: 0 });
  h.papel = "manager";
  h.membro = { data: { user_id: "x" }, error: null };
  h.filtrosDoMembro = [];
  h.ator = { type: "user", id: "11111111-1111-4111-8111-111111111111" };
  h.processar.mockReset();
  h.processar.mockResolvedValue({ successful_rows: 1, failed_rows: 1, conflict_rows: 1, processed_rows: 3 });
  h.classificadas = [
    { rowNumber: 2, status: "nova", motivo: null },
    {
      rowNumber: 3,
      status: "ja_existe",
      motivo: "Já existe um contato com este celular ou e-mail.",
      existente: { tipo: "contato", id: "c1", nome: "Bia Antiga", donoId: "u-dono" },
    },
    { rowNumber: 4, status: "sem_telefone", motivo: "Linha sem telefone: não entra na importação." },
  ];
});

describe("POST /api/v1/imports com previa=true: linha anexada", () => {
  it("conta as anexadas à parte e NÃO as põe no CSV de fora (elas entram)", async () => {
    h.classificadas = [
      {
        rowNumber: 2,
        status: "anexada",
        motivo: "Empresa já cadastrada com este CNPJ.",
        existente: { tipo: "empresa", id: "e1", nome: "Acme", donoId: null },
      },
      { rowNumber: 3, status: "sem_telefone", motivo: "Linha sem telefone: não entra na importação." },
    ];
    const res = await POST(pedido({ previa: "true" }) as never);
    const corpo = (await res.json()) as {
      data: { previa: Record<string, number>; linhas_fora: Array<{ linha: number; status: string }> };
    };
    expect(corpo.data.previa).toMatchObject({ anexadas: 1, sem_telefone: 1, novas: 0 });
    expect(corpo.data.linhas_fora.map((l) => [l.linha, l.status])).toEqual([[3, "sem_telefone"]]);
  });
});

describe("POST /api/v1/imports com previa=true", () => {
  it("devolve os totais e as linhas de fora (com de quem é) e NÃO grava nada", async () => {
    const res = await POST(pedido({ previa: "true" }) as never);
    const corpo = (await res.json()) as {
      data: {
        previa: Record<string, number>;
        headers: string[];
        linhas_fora: Array<{ linha: number; status: string; de_quem: string | null; existente_nome: string | null; valores: string[] }>;
      };
    };

    expect(res.status).toBe(200);
    expect(corpo.data.previa).toMatchObject({ total: 3, novas: 1, ja_existem: 1, sem_telefone: 1 });
    expect(corpo.data.headers).toEqual(["Pessoa", "Telefone", "Email"]);
    expect(corpo.data.linhas_fora.map((l) => [l.linha, l.status])).toEqual([
      [3, "ja_existe"],
      [4, "sem_telefone"],
    ]);
    expect(corpo.data.linhas_fora[0]).toMatchObject({
      existente_nome: "Bia Antiga",
      de_quem: "Carla Dono",
      valores: ["Bia", "11977776666", "bia@x.com"],
    });

    // A prova do "não grava": nenhuma tabela foi tocada e o processador nem rodou.
    expect(h.from).not.toHaveBeenCalled();
    expect(h.processar).not.toHaveBeenCalled();
  });
});

const ATOR = "11111111-1111-4111-8111-111111111111";
const OUTRO = "99999999-9999-4999-8999-999999999999";

/** `from` do dublê: só o lote — o papel agora vem de `papelDaSessao`, sem segunda consulta. */
function bancoDoLote() {
  const insert = vi.fn(() => ({ select: () => ({ single: async () => ({ data: { id: "lote-1" }, error: null }) }) }));
  h.from.mockImplementation(() => ({ insert }));
  return insert;
}

describe("POST /api/v1/imports sem previa", () => {
  it("cria o lote e passa o veredito ao processador, que grava só as novas", async () => {
    bancoDoLote();

    const res = await POST(pedido() as never);

    expect(res.status).toBe(201);
    expect(h.from).toHaveBeenCalledWith("import_batches");
    const opcoes = h.processar.mock.calls[0]?.[1] as { classificacao: Map<number, LinhaClassificada> };
    expect([...opcoes.classificacao.keys()]).toEqual([2, 3, 4]);
    expect(opcoes.classificacao.get(3)?.status).toBe("ja_existe");
  });

  it("o dono da carteira é quem importa, quando ninguém escolhe outro", async () => {
    bancoDoLote();
    const res = await POST(pedido() as never);
    const corpo = (await res.json()) as { data: { carteira: { dono_user_id: string; definidos: number } } };

    expect(res.status).toBe(201);
    expect(h.carteira).toHaveBeenCalledWith(
      expect.objectContaining({ admin: true }),
      expect.objectContaining({ batchId: "lote-1", atorId: ATOR, donoId: ATOR }),
    );
    expect(corpo.data.carteira).toMatchObject({ dono_user_id: ATOR, definidos: 1 });
  });

  it("A31: os contatos novos são anunciados DEPOIS da carteira, para o lote e a organização certos", async () => {
    bancoDoLote();
    const res = await POST(pedido() as never);

    expect(res.status).toBe(201);
    expect(h.contatoNovo).toHaveBeenCalledWith(
      expect.objectContaining({ admin: true }),
      expect.objectContaining({ batchId: "lote-1" }),
    );
    // A tarefa "para o dono da carteira" precisa encontrar a carteira já gravada.
    expect(h.carteira.mock.invocationCallOrder[0]).toBeLessThan(h.contatoNovo.mock.invocationCallOrder[0]!);
  });

  it("A31: lote em que nada entrou não anuncia ninguém", async () => {
    bancoDoLote();
    h.processar.mockResolvedValue({ successful_rows: 0, failed_rows: 3, conflict_rows: 0, processed_rows: 3 });
    await POST(pedido() as never);
    expect(h.contatoNovo).not.toHaveBeenCalled();
  });

  it("gerente escolhe outro dono: a escolha vai para a carteira", async () => {
    bancoDoLote();
    await POST(pedido({ dono_user_id: OUTRO }) as never);
    expect(h.carteira).toHaveBeenCalledWith(expect.objectContaining({ admin: true }), expect.objectContaining({ atorId: ATOR, donoId: OUTRO }));
  });

  it("atendente que pede OUTRO dono recebe 403 e nenhum lote é criado", async () => {
    h.papel = "agent";
    bancoDoLote();

    const res = await POST(pedido({ dono_user_id: OUTRO }) as never);

    expect(res.status).toBe(403);
    expect(h.from).not.toHaveBeenCalledWith("import_batches");
    expect(h.processar).not.toHaveBeenCalled();
    expect(h.carteira).not.toHaveBeenCalled();
  });

  it("papel ausente com outro dono pedido: falha FECHADA (403), nada gravado", async () => {
    h.papel = undefined;
    bancoDoLote();
    const res = await POST(pedido({ dono_user_id: OUTRO }) as never);
    expect(res.status).toBe(403);
    expect(h.from).not.toHaveBeenCalledWith("import_batches");
    expect(h.carteira).not.toHaveBeenCalled();
  });

  it("atendente pede outro dono na PRÉVIA: a prévia segue (nada é gravado)", async () => {
    h.papel = "agent";
    const res = await POST(pedido({ dono_user_id: OUTRO, previa: "true" }) as never);
    expect(res.status).toBe(200);
    expect(h.from).not.toHaveBeenCalled();
  });

  it("gerente escolhe quem não é membro ativo: 422 dono_invalido e NENHUM lote criado", async () => {
    h.membro = { data: null, error: null };
    bancoDoLote();
    const res = await POST(pedido({ dono_user_id: OUTRO }) as never);
    const corpo = (await res.json()) as { error: { code: string } };
    expect(res.status).toBe(422);
    expect(corpo.error.code).toBe("dono_invalido");
    expect(h.from).not.toHaveBeenCalledWith("import_batches");
    expect(h.processar).not.toHaveBeenCalled();
    expect(h.carteira).not.toHaveBeenCalled();
  });

  it("a conferência do dono usa o predicado da função do banco (aceito, não revogado, papel com carteira)", async () => {
    bancoDoLote();
    await POST(pedido({ dono_user_id: OUTRO }) as never);
    expect(h.filtrosDoMembro).toEqual(
      expect.arrayContaining([
        ["eq", "user_id", OUTRO],
        ["is", "revoked_at", null],
        ["not", "accepted_at", "is", null],
        ["in", "role", ["agent", "manager", "admin"]],
      ]),
    );
  });

  it("erro ao conferir o dono: 500 e nada gravado (não segue como se estivesse tudo certo)", async () => {
    h.membro = { data: null, error: { message: "boom" } };
    bancoDoLote();
    const res = await POST(pedido({ dono_user_id: OUTRO }) as never);
    expect(res.status).toBe(500);
    expect(h.from).not.toHaveBeenCalledWith("import_batches");
  });

  it("dono = quem importa não precisa da conferência de membro", async () => {
    bancoDoLote();
    await POST(pedido({ dono_user_id: ATOR }) as never);
    expect(h.filtrosDoMembro).toEqual([]);
  });

  it("atendente sendo dono dele mesmo passa", async () => {
    h.papel = "agent";
    bancoDoLote();
    const res = await POST(pedido({ dono_user_id: ATOR }) as never);
    expect(res.status).toBe(201);
    expect(h.carteira).toHaveBeenCalledWith(expect.objectContaining({ admin: true }), expect.objectContaining({ donoId: ATOR }));
  });
});

describe("POST /api/v1/imports: dono_user_id e token", () => {
  it("dono_user_id que não é UUID recebe 422 e nenhum lote é criado", async () => {
    bancoDoLote();
    const res = await POST(pedido({ dono_user_id: "nao-e-uuid" }) as never);
    expect(res.status).toBe(422);
    expect(h.from).not.toHaveBeenCalledWith("import_batches");
    expect(h.processar).not.toHaveBeenCalled();
    expect(h.carteira).not.toHaveBeenCalled();
  });

  it("por token (sem pessoa) o lote grava, mas a carteira NÃO é definida, nem com dono_user_id no corpo", async () => {
    h.ator = { type: "token", id: "tok-1" };
    const insert = bancoDoLote();

    const res = await POST(pedido({ dono_user_id: OUTRO }) as never);
    const corpo = (await res.json()) as { data: { batch_id: string; carteira?: unknown } };

    expect(res.status).toBe(201);
    expect(corpo.data.batch_id).toBe("lote-1");
    expect(corpo.data.carteira).toBeUndefined();
    expect(h.carteira).not.toHaveBeenCalled();
    // o ator da gravação segue nulo: o id do token não existe em auth.users
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ created_by: null }));
    expect(h.processar.mock.calls[0]?.[1]).toMatchObject({ userId: null });
  });
});

