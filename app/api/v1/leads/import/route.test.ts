// @vitest-environment node
//
// O CONTATO DA LINHA 1 NÃO SOBRA QUANDO A IMPORTAÇÃO CAI (#2297, caminho 3) ──
//
// A ordem da rota é a defeituosa: o contato é criado ANTES do
// `createLeadHandler` da mesma linha, e uma recusa da régua (422) — ou uma
// etapa de outra organização (404) — derruba a importação INTEIRA logo depois.
// Sem desfazimento, a pessoa ficava com um contato órfão no cadastro que
// ninguém pediu e que nenhum negócio aponta.
//
// O que estes casos provam:
//   1. o 422 derruba a importação E o contato criado nesta requisição é
//      devolvido ao banco (o `delete` sai com o id certo);
//   2. a importação que PASSA não apaga nada (controle: o desfazimento é só do
//      caminho fatal);
//   3. contato que JÁ está em `crm_leads` nunca entra no `delete` — o corte por
//      referência protege o card que já nasceu.
//
// Sabotagem esperada: tirar a chamada `desfazContatosCriados` do `catch` deixa
// o caso 1 vermelho (nenhuma remoção) e os controles verdes.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";
import { NextRequest } from "next/server";

import { createLeadHandler } from "@/app/api/v1/leads/_handler";
import { ApiError } from "@/lib/api/types";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: vi.fn(async () => null),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/app/api/v1/leads/_handler", () => ({ createLeadHandler: vi.fn() }));

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FUNIL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ETAPA = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
/** O k-ésimo contato que o fake insere; o primeiro é o da linha 1. */
const contatoNovo = (k: number) => `eeeeeeee-eeee-4eee-8eee-${String(k).padStart(12, "0")}`;
const CONTATO_NOVO = contatoNovo(1);

/** Kong 2.8.1 responde 414 "URI too long" acima de 8.192 B de URL. */
const urlLongaDemais = (valores: readonly string[]) =>
  encodeURIComponent(`in.(${valores.join(",")})`).length > 8192;
const LEAD_NOVO = "ffffffff-ffff-4fff-8fff-ffffffffffff";

const PLANILHA = "nome,telefone\nMaria Silva,11999998888\n";

/**
 * Supabase de mentira cobrindo as três superfícies que a rota toca:
 * busca de contato (nada existe), insert do contato e o par
 * `crm_leads` (quem já tem card) + `delete` (o desfazimento).
 */
function supabaseFake({ contatosComNegocio = [] as string[] } = {}) {
  const inseridos: Record<string, unknown>[] = [];
  const remocoes: { tabela: string; ids: string[] }[] = [];

  const from = (tabela: string) => {
    const cadeia: Record<string, unknown> = {};
    let apagando = false;
    let idsSelecionados: string[] = [];

    cadeia.select = () => cadeia;
    cadeia.eq = () => cadeia;
    cadeia.is = () => cadeia;
    cadeia.limit = () => cadeia;
    cadeia.order = () => cadeia;
    cadeia.in = (_coluna: string, ids: string[]) => {
      idsSelecionados = ids;
      return cadeia;
    };
    cadeia.insert = (linha: Record<string, unknown>) => {
      inseridos.push({ tabela, linha });
      return cadeia;
    };
    cadeia.delete = () => {
      apagando = true;
      return cadeia;
    };
    cadeia.maybeSingle = async () => ({ data: null, error: null });
    cadeia.single = async () => ({
      data: { id: contatoNovo(inseridos.filter((i) => i.tabela === "contacts").length) },
      error: null,
    });
    // A cadeia postgrest é await-ável (o `await` de `.in()` final).
    cadeia.then = (ok: (valor: unknown) => void) => {
      if (urlLongaDemais(idsSelecionados)) {
        ok({ data: null, error: { message: "URI too long" } });
        return;
      }
      if (apagando && tabela === "contacts") {
        remocoes.push({ tabela, ids: idsSelecionados });
        ok({ error: null });
        return;
      }
      if (tabela === "crm_leads") {
        ok({
          data: contatosComNegocio
            .filter((id) => idsSelecionados.includes(id))
            .map((contact_id) => ({ contact_id })),
          error: null,
        });
        return;
      }
      ok({ data: null, error: null });
    };
    return cadeia;
  };

  return { cliente: { from } as never, inseridos, remocoes };
}

function pedido(planilha = PLANILHA): Promise<NextRequest> {
  const form = new FormData();
  form.append("file", new File([planilha], "leads.csv", { type: "text/csv" }));
  form.append("pipeline_id", FUNIL);
  form.append("stage_id", ETAPA);
  return pedidoComTamanho("http://localhost/api/v1/leads/import", { method: "POST", body: form });
}

async function importar(entrada: {
  recusa?: ApiError;
  /** Só a chamada N do `createLeadHandler` recusa; sem isto, todas. */
  recusaNaChamada?: number;
  contatosComNegocio?: string[];
  planilha?: string;
}) {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: ORG },
    user: { id: USER, idioma: "pt-BR" },
  } as never);
  const fake = supabaseFake({ contatosComNegocio: entrada.contatosComNegocio ?? [] });
  vi.mocked(createClient).mockResolvedValue(fake.cliente as never);
  let chamada = 0;
  vi.mocked(createLeadHandler).mockImplementation(async () => {
    chamada += 1;
    if (entrada.recusa && (entrada.recusaNaChamada ?? chamada) === chamada) throw entrada.recusa;
    return { id: LEAD_NOVO } as never;
  });

  const { POST } = await import("./route");
  const res = await POST(await pedido(entrada.planilha));
  return { status: res.status, corpo: (await res.json()) as Record<string, unknown>, fake };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/v1/leads/import — a recusa não deixa resto (#2297)", () => {
  it("rejects an unclosed field before creating contacts or deals", async () => {
    const { status, corpo, fake } = await importar({
      planilha: 'nome,telefone,obs\nAna,11999990001,ok\nBia,11999990002,"texto\nLeo,11999990003,ok',
    });
    expect(status).toBe(422);
    expect(corpo).toMatchObject({ error: { code: "validation_failed" } });
    expect(fake.inseridos).toHaveLength(0);
    expect(createLeadHandler).not.toHaveBeenCalled();
  });

  it("422 da régua derruba a importação e o contato criado na linha 1 é devolvido", async () => {
    const { status, fake } = await importar({
      recusa: new ApiError(
        422,
        "required_fields_missing",
        { faltando: [{ chave: "concorrente", rotulo: "Concorrente" }] },
        "req-1",
        "Preencha os campos obrigatórios antes de continuar: Concorrente.",
      ),
    });

    expect(status).toBe(422);
    // O contato NASCEU (é a ordem defeituosa)…
    expect(fake.inseridos.filter((i) => i.tabela === "contacts")).toHaveLength(1);
    // …e morre junto com a importação: é ele que não pode sobrar.
    expect(fake.remocoes).toEqual([{ tabela: "contacts", ids: [CONTATO_NOVO] }]);
  });

  it("a importação que PASSA não apaga nada (controle)", async () => {
    const { status, corpo, fake } = await importar({});

    expect(status).toBe(200);
    expect((corpo.data as Record<string, unknown>).criados).toBe(1);
    expect(fake.remocoes).toEqual([]);
  });

  it("contato que JÁ está em `crm_leads` não entra no `delete`", async () => {
    const { status, fake } = await importar({
      recusa: new ApiError(404, "not_found", undefined, "req-1", "Stage não encontrado."),
      contatosComNegocio: [CONTATO_NOVO],
    });

    expect(status).toBe(404);
    expect(fake.inseridos.filter((i) => i.tabela === "contacts")).toHaveLength(1);
    expect(fake.remocoes).toEqual([]);
  });

  it("recusa na linha 300 devolve o contato dela: o desfazimento vai em lotes (#5617)", async () => {
    // 300 ids num `.in()` único dão ~11 KB de URL: o gateway recusava, o
    // desfazimento morria no `catch` e o contato da linha 300 ficava órfão.
    const linhas = Array.from({ length: 300 }, (_, i) => `Pessoa ${i},119${80000000 + i}`);
    const comNegocio = Array.from({ length: 299 }, (_, i) => contatoNovo(i + 1));
    const { status, fake } = await importar({
      planilha: `nome,telefone\n${linhas.join("\n")}\n`,
      recusa: new ApiError(422, "required_fields_missing", undefined, "req-1", "Preencha os campos."),
      recusaNaChamada: 300,
      contatosComNegocio: comNegocio,
    });

    expect(status).toBe(422);
    expect(fake.inseridos.filter((i) => i.tabela === "contacts")).toHaveLength(300);
    expect(fake.remocoes).toEqual([{ tabela: "contacts", ids: [contatoNovo(300)] }]);
  });
});
