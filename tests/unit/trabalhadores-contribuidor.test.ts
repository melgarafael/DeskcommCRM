import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/require-role", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.requireRole);
vi.mock("@/lib/impersonate/support", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.suporte);
vi.mock("@/lib/supabase/admin", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.admin);
vi.mock("@/lib/audit", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.audit);
vi.mock("@/lib/trabalhadores/modulo", async (original) => ({
  ...(await original<object>()),
  estadoNaEmpresa: async () => (ligada ? "ligado" : "desligado"),
}));

import { GET as pedidoRota } from "@/app/api/v1/trabalhadores/contribuicoes/[id]/pedido/route";
import { POST as resultadoRota } from "@/app/api/v1/trabalhadores/contribuicoes/[id]/resultado/route";
import { FAIXAS_OCULTAS, pareceDadoPessoal, semOcultos } from "@/lib/trabalhadores/contribuidor/texto";
import { corpoDe, ORG_A, ORG_B, params, pedido, porta, USUARIO } from "@/tests/helpers/porta-da-hotelaria";

const ID = "7a000000-0000-4000-8000-000000000001";
const MAE = "7a000000-0000-4000-8000-000000000002";
const ENTREGA = "7d000000-0000-4000-8000-000000000001";
const CHAVE = "7c000000-0000-4000-8000-000000000001";
const PESQUISA = "# O que foi pesquisado\n\n**É novo.**\n";

const tarefa = (extra: Record<string, unknown> = {}) => ({
  id: ID, organization_id: ORG_A, tipo: "contribuir", origem: "pessoa", titulo: "Soma errada", pedido: "A soma sai errada na tela.",
  objetivo: "Somar certo.", criterio: null, tarefa_mae_id: null, redigido_em: null, criada_por: USUARIO, resumo_final: "não sai daqui", ...extra,
});
const CASOS = readFileSync("tests/fixtures/contribuidor-dado-pessoal.tsv", "utf8").trimEnd().split("\n").map((l) => l.split("\t") as [string, string]);
const semear = (extra?: Record<string, unknown>) => porta.banco.semear("trabalhadores_tarefas", [tarefa(extra)]);
const baixar = (id = ID) => pedidoRota(new NextRequest(pedido("/x", "GET")), params(id));
const trazer = (corpo: unknown = { pesquisa: PESQUISA }, chave?: string, id = ID) => {
  const req = new NextRequest(pedido("/x", "POST", corpo));
  if (chave) req.headers.set("idempotency-key", chave);
  return resultadoRota(req, params(id));
};
let ligada = true;
/** O que a função do banco responde ao resultado. */
let doBanco: { data: unknown; error: { message: string } | null };

beforeEach(() => {
  porta.reiniciar();
  porta.papel = "admin";
  ligada = true;
  doBanco = { data: ENTREGA, error: null };
  porta.banco.semear("organizations", [{ id: ORG_A, country: null }]);
  porta.banco.responderRpc((nome) => {
    if (nome !== "fn_trabalhadores_registrar_contribuicao") throw new Error(nome);
    return doBanco;
  });
});

describe.each([["pedido", baixar], ["resultado", () => trazer()]] as const)("%s: quem entra", (_n, chamar) => {
  it("só administrador com sessão", async () => {
    semear();
    porta.papel = null;
    expect((await chamar()).status).toBe(401);
    porta.papel = "manager";
    expect((await chamar()).status).toBe(403);
    expect(porta.banco.chamadas).toEqual([]);
  });
  it("módulo desligado, outra empresa e id torto respondem 404", async () => {
    semear({ organization_id: ORG_B });
    expect((await chamar()).status).toBe(404);
    ligada = false;
    porta.banco.semear("trabalhadores_tarefas", [tarefa()]);
    expect((await chamar()).status).toBe(404);
    expect(porta.banco.escritas()).toEqual([]);
  });
  it("tarefa de outro tipo ou com o texto apagado é recusada", async () => {
    semear({ tipo: "investigar" });
    expect((await corpoDe(await chamar())).error?.code).toBe("trabalhadores_outro_tipo");
    porta.reiniciar();
    porta.papel = "admin";
    semear({ redigido_em: "2026-01-01T00:00:00Z" });
    expect((await corpoDe(await chamar())).error?.code).toBe("trabalhadores_texto_apagado");
    expect(porta.banco.escritas()).toEqual([]);
  });
});

it("id que não é uuid não chega ao banco", async () => {
  expect((await baixar("1 or 1=1")).status).toBe(404);
  expect(porta.banco.chamadas).toEqual([]);
});

describe("pedido", () => {
  it("leva só título, pedido, objetivo e critério", async () => {
    semear({ criterio: "2 e 3 dá 5." });
    const res = await baixar();
    expect(res.status).toBe(200);
    expect((await corpoDe(res)).data).toEqual({
      nome: "pedido-7a000000.md",
      conteudo: "# Soma errada\n\n## Pedido\n\nA soma sai errada na tela.\n\n## Objetivo\n\nSomar certo.\n\n## Como saber que deu certo\n\n2 e 3 dá 5.\n",
    });
  });

  // `algo_novo`: vínculo que ainda não existe também é da empresa até alguém dizer o contrário.
  it.each(["conversa", "contato", "negocio", "tarefa_humana", "algo_novo"])("recusa tarefa ligada a %s", async (tipo) => {
    semear();
    porta.banco.semear("trabalhadores_vinculos", [{ organization_id: ORG_A, tarefa_id: ID, tipo, alvo_id: MAE }]);
    const res = await baixar();
    expect(res.status).toBe(409);
    expect(JSON.stringify(await corpoDe(res))).not.toContain("A soma sai errada");
  });

  it("recusa tarefa que outra criou", async () => {
    semear({ tarefa_mae_id: MAE });
    expect((await corpoDe(await baixar())).error?.code).toBe("trabalhadores_tem_vinculo");
  });

  it.each(["rotina", "trabalhador", "assistente", "relatorio_do_dia", "melhoria_da_ia", "achado", "api", "algo_novo"])(
    "recusa tarefa nascida de %s",
    async (origem) => {
      semear({ origem });
      expect((await corpoDe(await baixar())).error?.code).toBe("trabalhadores_tem_vinculo");
    },
  );

  it.each([
    ["execução", "trabalhadores_execucoes", { tarefa_id: ID, situacao: "concluida", iniciada_em: "2026-01-01T00:00:00Z" }],
    ["execução em curso", "trabalhadores_execucoes", { tarefa_id: ID, situacao: "rodando", iniciada_em: "2026-01-01T00:00:00Z" }],
    ["dependência", "trabalhadores_dependencias", { tarefa_id: ID, depende_de_id: MAE }],
    ["quem dependa dela", "trabalhadores_dependencias", { tarefa_id: MAE, depende_de_id: ID }],
  ])("recusa tarefa com %s; a de outra empresa não conta", async (_n, tabela, linha) => {
    semear();
    porta.banco.semear(tabela, [{ organization_id: ORG_B, ...linha }]);
    expect((await baixar()).status).toBe(200);
    porta.banco.semear(tabela, [{ organization_id: ORG_A, ...linha }]);
    expect((await corpoDe(await baixar())).error?.code).toBe("trabalhadores_tem_vinculo");
  });

  // A tarefa criada pela tela pode nascer com uma execução na fila, que ninguém pega.
  // E a pessoa pode pedir ajuste depois de trazer o resultado, que encerra a execução sem ela ter começado.
  it.each(["na_fila", "cancelada", "concluida"])("execução que nunca começou (%s) não impede", async (situacao) => {
    semear();
    porta.banco.semear("trabalhadores_execucoes", [{ organization_id: ORG_A, tarefa_id: ID, situacao, iniciada_em: null }]);
    expect((await baixar()).status).toBe(200);
  });

  it("vínculo com configuração do produto não impede", async () => {
    semear();
    porta.banco.semear("trabalhadores_vinculos", [{ organization_id: ORG_A, tarefa_id: ID, tipo: "funil", alvo_id: MAE }]);
    expect((await baixar()).status).toBe(200);
  });

  it.each(["ana@exemplo.com", "(11) 91234-5678", "529.982.247-25"])("recusa texto com dado de pessoa: %s", async (dado) => {
    semear({ criterio: `Ver ${dado}` });
    const res = await baixar();
    expect(res.status).toBe(422);
    expect(JSON.stringify(await corpoDe(res))).not.toContain(dado);
  });

  describe("procura o documento do país da empresa", () => {
    const daEmpresa = async (country: string | null, criterio: string) => {
      porta.reiniciar();
      porta.papel = "admin";
      porta.banco.semear("organizations", [{ id: ORG_A, country }]);
      semear({ criterio });
      return (await corpoDe(await baixar())).error?.code;
    };
    it.each(["123 456 789", "123456789", "+351 912 345 678", "PT50 0002 0123 1234 5678 9015 4", "1000-001", "529.982.247-25", "+351 912\n345\n678"])(
      "Portugal: %s",
      async (dado) => {
        expect(await daEmpresa("PT", `Ver ${dado}.`)).toBe("trabalhadores_tem_dado_pessoal");
      },
    );
    // Os mesmos casos passam pelo comando do servidor, em tests/shell/contribuidor-kit.sh.
    it.each([null, "BR", "PT", "XX"])("a lista comum às duas pontas, em qualquer país: %s", async (pais) => {
      for (const [esperado, caso] of CASOS) {
        const recusou = (await daEmpresa(pais, `Ver ${caso}.`)) === "trabalhadores_tem_dado_pessoal";
        expect([caso, recusou ? "recusa" : "passa"]).toEqual([caso, esperado]);
      }
    });
    it("texto comum passa", async () => {
      for (const pais of [null, "BR", "pt", "XX"]) {
        expect(await daEmpresa(pais, "Em 29/12/2026, a versão 1.173.0 somou R$ 1.250,00 errado para 100 pessoas.")).toBeUndefined();
      }
    });
    it("caractere que não aparece na tela não separa o número", async () => {
      expect(await daEmpresa("XX", "Ver 923\u200b456\u206089\u00a012.")).toBe("trabalhadores_tem_dado_pessoal");
    });
    it("e não sai no arquivo", async () => {
      semear({ criterio: "2 e\u202e 3 dá\u00a05." });
      expect((await corpoDe(await baixar())).data).toMatchObject({ conteudo: expect.stringContaining("\n2 e 3 dá 5.\n") });
    });
    it("país que não se conhece, recusa", async () => {
      expect(await daEmpresa("ZZ", "2 e 3")).toBe("trabalhadores_sem_pais");
    });
    it("empresa sem linha recusa", async () => {
      porta.reiniciar();
      porta.papel = "admin";
      semear();
      expect((await corpoDe(await baixar())).error?.code).toBe("trabalhadores_sem_pais");
    });
  });
});

describe("resultado", () => {
  it("vai inteiro para a função do banco, sem caractere oculto, e a auditoria não leva texto", async () => {
    semear();
    const res = await trazer({ pesquisa: PESQUISA, minuta: "fix: soma\u202e", testes: "Código de saída: **0**" });
    expect(res.status).toBe(201);
    expect((await corpoDe(res)).data).toEqual({ entrega_id: ENTREGA });
    expect(porta.banco.rpcs).toEqual([
      {
        nome: "fn_trabalhadores_registrar_contribuicao",
        args: {
          p_org: ORG_A,
          p_tarefa: ID,
          p_autor: USUARIO,
          p_resumo: "Pesquisa e mudança preparadas. Quem envia é você.",
          p_conteudo: { texto: `${PESQUISA.trim()}\n\n---\n\n# Minuta do pull request\n\nfix: soma\n\n---\n\nCódigo de saída: **0**` },
        },
      },
    ]);
    // Entrega, registro e conclusão são de uma transação só: daqui nada é gravado nem desfeito à parte.
    expect(porta.banco.escritas()).toEqual([]);
    expect(porta.auditou).toHaveBeenCalledTimes(1);
    expect(porta.auditou.mock.calls[0]?.[0]).toMatchObject({
      action: "trabalhadores.contribution_registered", actorUserId: USUARIO, organizationId: ORG_A, resourceId: ID, metadata: { entrega_id: ENTREGA },
    });
  });

  it("repetir com a mesma chave não cria outra", async () => {
    semear();
    const um = await corpoDe(await trazer(undefined, CHAVE));
    const dois = await corpoDe(await trazer(undefined, CHAVE));
    expect(dois.data).toEqual(um.data);
    expect(porta.banco.rpcs).toHaveLength(1);
    expect((await trazer({ pesquisa: `${PESQUISA} outra` }, CHAVE)).status).toBe(409);
    expect((await trazer(undefined, "torta")).status).toBe(400);
  });

  it.each([
    ["sem pesquisa", { minuta: "x" }],
    ["pesquisa vazia", { pesquisa: "   " }],
    ["grande demais", { pesquisa: "a".repeat(60_001) }],
    ["campo a mais", { pesquisa: PESQUISA, organization_id: ORG_B }],
    ["testes grandes demais", { pesquisa: PESQUISA, testes: "a".repeat(30_001) }],
    ["corpo quebrado", undefined],
  ])("recusa %s sem gravar", async (_n, corpo) => {
    semear();
    expect((await trazer(corpo ?? null)).status).toBe(422);
    expect(porta.banco.rpcs).toEqual([]);
  });

  it("diz qual parte passou do tamanho", async () => {
    semear();
    const { error } = await corpoDe(await trazer({ pesquisa: PESQUISA, testes: "a".repeat(30_001) }));
    expect(Object.keys((error as unknown as { details: { fieldErrors: object } }).details.fieldErrors)).toEqual(["testes"]);
  });

  it("corpo enorme para antes de ser lido inteiro", async () => {
    semear();
    expect((await trazer({ pesquisa: "a".repeat(1_000_001) })).status).toBe(413);
  });

  it("suporte só de leitura não escreve", async () => {
    semear();
    porta.suporte = new Response(null, { status: 403 });
    expect((await trazer()).status).toBe(403);
    expect(porta.banco.chamadas).toEqual([]);
  });

  it.each([
    ["trabalhadores_tarefa_redigida", 409],
    ["trabalhadores_tarefa_encerrada", 409],
    ["trabalhadores_autor_sem_acesso", 403],
  ])("o banco recusa com %s: a pessoa lê o motivo, e nada é auditado", async (mensagem, status) => {
    semear();
    doBanco = { data: null, error: { message: mensagem } };
    const res = await trazer();
    expect(res.status).toBe(status);
    expect((await corpoDe(res)).error?.code).toBe(mensagem);
    expect(porta.auditou).not.toHaveBeenCalled();
  });

  it("outra falha do banco continua sendo falha", async () => {
    semear();
    doBanco = { data: null, error: { message: "caiu" } };
    expect((await trazer()).status).toBe(500);
  });
});

describe("caracteres ocultos", () => {
  it("a lista é a de docker/contribuidor/ocultos.py, e só ela é tirada", () => {
    const fonte = readFileSync("docker/contribuidor/ocultos.py", "utf8");
    const faixas = [...fonte.slice(0, fonte.indexOf("OCULTOS =")).matchAll(/\(0x([0-9A-F]+), 0x([0-9A-F]+)\)/g)].map((m) => [parseInt(m[1]!, 16), parseInt(m[2]!, 16)]);
    expect(faixas.length).toBeGreaterThan(25);
    expect(FAIXAS_OCULTAS).toEqual(faixas);
    const erradas: string[] = [];
    for (let c = 0; c < 0x110000; c += 1) {
      if ((c >= 0xd800 && c < 0xe000) || c === 0x0d || c === 0xa0) continue;
      const oculto = faixas.some(([a, b]) => c >= a! && c <= b!);
      if ((semOcultos(String.fromCodePoint(c)) === "") !== oculto) erradas.push(c.toString(16));
    }
    expect(erradas).toEqual([]);
    expect(semOcultos("a\r\nb\rc\u00a0d")).toBe("a\nb\nc d");
  });
  it("travessão e espaço de outra largura também separam número", () => {
    expect(["11 98765\u20114321", "11\u200998765\u20144321", "923\t456\t789"].map(pareceDadoPessoal)).toEqual([true, true, true]);
  });
});
