/**
 * #5178 (F3 do #3868) — A EMPRESA LIGA E DESLIGA Honorários, Comandas e Serviços.
 *
 * A emenda D3.1 da ADR-0002 deixou os três módulos de TABELA sem chave por
 * empresa e mandou o assunto para issue própria. Esta é a issue, e o que ela
 * fixa é a REGRA DUPLA:
 *
 *   1. a INSTALAÇÃO é o teto — desinstalado, ninguém vê, nem a empresa ligando;
 *   2. a EMPRESA pode descer — instalado, ela desliga com `settings.<m>ativa: false`;
 *   3. AUSENTE = SEGUE A INSTALAÇÃO — quem nunca mexeu não muda de comportamento;
 *   4. leitura da empresa que falha NÃO reabre o módulo: desligado naquela
 *      requisição (D3.1 item 4: "falha de leitura não abre o módulo para quem
 *      o desligou").
 *
 * O teste NÃO dubla o ajudante nem o leitor de módulos: o dublê de banco aplica
 * os filtros de verdade (`tests/helpers/postgrest-de-duas-empresas.ts`), então o
 * que fica vermelho é o gate que não consultou a empresa — não uma mockline.
 *
 * As quatro superfícies que a issue nomeia estão cobertas: menu (`permitidos`),
 * tela (`comandas/layout`), rota (`honorarios/contratos`) e a regra pura.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoDeDuasEmpresas } from "@/tests/helpers/postgrest-de-duas-empresas";

const ORG_A = "11111111-1111-4111-8111-111111111111";

const mocks = vi.hoisted(() => ({
  banco: { cliente: {} as unknown },
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  activeOrg: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: mocks.notFound,
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: vi.fn(async () => ({ id: "u-1", idioma: "pt-BR" })),
  resolveActiveOrg: mocks.activeOrg,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.banco.cliente }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => ({
    ok: true,
    user: { id: "u-1" },
    organizationId: ORG_A,
    supabase: mocks.banco.cliente,
    token: null,
  })),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));

import {
  CAPACIDADES_DE_MODULO_DE_TABELA,
  capacidadesDaOrganizacao,
  capacidadesLigadas,
  empresaDesligouModulo,
  moduloDaEmpresaLigado,
} from "@/lib/organizacao/capacidades";
import { CAPACIDADES_DA_ORGANIZACAO } from "@/lib/organizacao/capacidades";
import { permitidos } from "@/lib/navigation/interface";
import ComandasLayout from "@/app/app/comandas/layout";
import { GET as contratosGet } from "@/app/api/v1/honorarios/contratos/route";

/** A instalação (o teto) com este módulo instalado ou não. */
function mundo(opcoes: {
  instalacaoLigada: boolean;
  modulo: "honorarios" | "financeiro" | "catalogo_servicos";
  settings?: Record<string, unknown>;
}) {
  const banco = bancoDeDuasEmpresas({
    modulos_instalados: opcoes.instalacaoLigada
      ? [{ modulo: opcoes.modulo, estado: "ativo" }]
      : [],
    organizations: [{ id: ORG_A, settings: opcoes.settings ?? {} }],
    honorarios_contratos: [
      {
        id: "c-1",
        organization_id: ORG_A,
        lead_id: null,
        modelo: "fixo",
        valor_fixo_cents: 100000,
        percentual_exito: null,
        repasse_advogado_pct: null,
        created_at: "2026-11-01T00:00:00Z",
      },
    ],
  });
  mocks.banco.cliente = banco.cliente;
  return banco;
}

/** PostgREST que RECUSA a leitura da linha da empresa, e só ela. */
function bancoQueRecusa(instalado: readonly string[]) {
  const consulta = (tabela: string) => {
    const b = {
      select: () => b,
      eq: () => b,
      in: () => b,
      is: () => b,
      limit: () => b,
      maybeSingle: async () =>
        tabela === "organizations"
          ? { data: null, error: { message: "timeout de leitura" } }
          : { data: [], error: null },
      then: (resolver?: (v: unknown) => unknown) =>
        Promise.resolve({
          data: tabela === "modulos_instalados" ? instalado.map((modulo) => ({ modulo })) : [],
          error: null,
        }).then(resolver),
    };
    return b;
  };
  return { from: consulta } as never;
}

describe("#5178 — a régua dupla em `capacidadesLigadas`", () => {
  it("instalação DESLIGADA + empresa ligando: a capacidade não existe (o teto não cai)", () => {
    expect(capacidadesLigadas({ honorarios: { ativa: true } }, [])).not.toContain("honorarios");
  });

  it("instalação LIGADA + chave AUSENTE: segue a instalação (default preserva o hoje)", () => {
    expect(capacidadesLigadas({}, ["honorarios"])).toContain("honorarios");
    expect(capacidadesLigadas(null, ["financeiro", "catalogo_servicos"])).toEqual([
      "comandas",
      "servicos",
    ]);
  });

  it("instalação LIGADA + `ativa: false`: a empresa desligou", () => {
    const caps = capacidadesLigadas({ honorarios: { ativa: false } }, ["honorarios"]);
    expect(caps).not.toContain("honorarios");
  });

  it("instalação LIGADA + `ativa: true`: ligada, e é o caso que a tela escreve", () => {
    expect(capacidadesLigadas({ honorarios: { ativa: true } }, ["honorarios"])).toContain(
      "honorarios",
    );
  });

  it("chave malformada não desliga: só o booleano `false` desliga", () => {
    for (const ruim of ["nao", 0, {}, { ativa: "false" }, { ativa: 0 }]) {
      expect(empresaDesligouModulo({ honorarios: ruim }, "honorarios")).toBe(false);
    }
    expect(empresaDesligouModulo({ honorarios: { ativa: false } }, "honorarios")).toBe(true);
  });

  it("as três entram na lista pública e não ligam a partir do nada", () => {
    for (const c of CAPACIDADES_DE_MODULO_DE_TABELA) {
      expect(CAPACIDADES_DA_ORGANIZACAO).toContain(c);
      expect(capacidadesLigadas({}, [])).not.toContain(c);
    }
  });
});

describe("#5178 — menu: a porta some para a empresa que desligou", () => {
  const comTudo = ["honorarios", "financeiro", "catalogo_servicos"] as const;

  it("empresa desligada: as três portas saem do menu", () => {
    const settings = {
      honorarios: { ativa: false },
      financeiro: { ativa: false },
      catalogo_servicos: { ativa: false },
    };
    const hrefs = permitidos(true, "admin", comTudo, capacidadesLigadas(settings, comTudo)).map(
      (d) => d.href,
    );
    expect(hrefs).not.toContain("/app/honorarios");
    expect(hrefs).not.toContain("/app/comandas");
    expect(hrefs).not.toContain("/app/servicos");
  });

  it("default (chave ausente): as três portas continuam, como hoje", () => {
    const hrefs = permitidos(true, "admin", comTudo, capacidadesLigadas({}, comTudo)).map(
      (d) => d.href,
    );
    expect(hrefs).toEqual(
      expect.arrayContaining(["/app/honorarios", "/app/comandas", "/app/servicos"]),
    );
  });

  it("instalação sem o módulo: a porta não existe nem com a capacidade na mão", () => {
    const hrefs = permitidos(true, "admin", ["honorarios"], ["honorarios"]).map((d) => d.href);
    // `honorarios` na lista de capacidades não deveria acontecer (a instalação é o
    // teto), mas a porta tem os DOIS filtros: `modulo` também é cobrado.
    expect(hrefs.filter((h) => h === "/app/honorarios")).toHaveLength(1);
    const semInstalacao = permitidos(true, "admin", [], ["honorarios"]).map((d) => d.href);
    expect(semInstalacao).not.toContain("/app/honorarios");
  });
});

describe("#5178 — tela de Comandas: dois níveis, e o teto vence", () => {
  beforeEach(() => {
    mocks.notFound.mockClear();
    mocks.activeOrg.mockReset();
    mocks.activeOrg.mockResolvedValue({ orgId: ORG_A, role: "admin" });
  });

  it("(a) instalação DESLIGADA + empresa sem chave: 404", async () => {
    mundo({ instalacaoLigada: false, modulo: "financeiro" });
    await expect(ComandasLayout({ children: "tela" })).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("(b) instalação LIGADA + empresa sem chave: a tela abre (default)", async () => {
    mundo({ instalacaoLigada: true, modulo: "financeiro" });
    const r = await ComandasLayout({ children: "tela" });
    expect(mocks.notFound).not.toHaveBeenCalled();
    expect(JSON.stringify(r)).toContain("tela");
  });

  it("(c) instalação LIGADA + empresa desligou: 404, e a leitura foi da linha DA empresa", async () => {
    const banco = mundo({
      instalacaoLigada: true,
      modulo: "financeiro",
      settings: { financeiro: { ativa: false } },
    });
    await expect(ComandasLayout({ children: "tela" })).rejects.toThrow("NEXT_NOT_FOUND");
    const leu = banco.chamadas.some(
      (c) =>
        c.tabela === "organizations" &&
        c.filtros.some(([col, v]) => col === "id" && v === ORG_A),
    );
    expect(leu).toBe(true);
  });

  it("(d) instalação LIGADA + `ativa: true`: a tela abre", async () => {
    mundo({ instalacaoLigada: true, modulo: "financeiro", settings: { financeiro: { ativa: true } } });
    await ComandasLayout({ children: "tela" });
    expect(mocks.notFound).not.toHaveBeenCalled();
  });
});

describe("#5178 — rota de Honorários: 404 e nenhuma leitura da tabela do módulo", () => {
  function pedido() {
    return new Request("http://localhost/api/v1/honorarios/contratos") as never;
  }

  it("instalação LIGADA + empresa ligada: 200 com os contratos dela", async () => {
    mundo({ instalacaoLigada: true, modulo: "honorarios" });
    const r = await contratosGet(pedido());
    expect(r.status).toBe(200);
  });

  it("instalação LIGADA + empresa desligou: 404 `not_found`, sem tocar em `honorarios_contratos`", async () => {
    const banco = mundo({
      instalacaoLigada: true,
      modulo: "honorarios",
      settings: { honorarios: { ativa: false } },
    });
    const r = await contratosGet(pedido());
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ error: { code: "not_found" } });
    // A recusa é ANTES da consulta: nenhuma linha do módulo foi lida nem escrita.
    expect(banco.chamadas.some((c) => c.tabela === "honorarios_contratos")).toBe(false);
    expect(banco.escritas()).toHaveLength(0);
  });

  it("instalação DESLIGADA + empresa ligando: 404 — o teto vence a empresa", async () => {
    mundo({
      instalacaoLigada: false,
      modulo: "honorarios",
      settings: { honorarios: { ativa: true } },
    });
    const r = await contratosGet(pedido());
    expect(r.status).toBe(404);
  });
});

describe("#5178 — D3.1 item 4: leitura da empresa que falha NÃO reabre o módulo", () => {
  it("instalado + erro ao ler `organizations`: desligado nesta requisição (quem desligou não vê voltar)", async () => {
    await expect(
      moduloDaEmpresaLigado(bancoQueRecusa(["honorarios"]), ORG_A, "honorarios"),
    ).resolves.toBe(false);
  });

  it("instalado + erro ao ler `organizations`: o menu e o agente também não recebem a capacidade", async () => {
    await expect(
      capacidadesDaOrganizacao(bancoQueRecusa(["honorarios", "financeiro", "catalogo_servicos"]), ORG_A),
    ).resolves.toEqual([]);
  });

  it("não instalado + erro ao ler `organizations`: continua desligado (o teto não veio)", async () => {
    await expect(
      moduloDaEmpresaLigado(bancoQueRecusa([]), ORG_A, "honorarios"),
    ).resolves.toBe(false);
  });
});
