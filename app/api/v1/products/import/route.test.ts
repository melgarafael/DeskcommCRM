// @vitest-environment node
//
// Multipart real (File/FormData) precisa do realm do Node — jsdom (default do
// projeto) tem seu próprio File/FormData que corrompe o corpo ao passar pelo
// parser de multipart do NextRequest (undici). Mesmo achado documentado em
// app/api/v1/ai/skills/import/route.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { audit } from "@/lib/audit";
import { fotoPertenceAoProduto } from "@/lib/catalogo/fotos";
import { lerPlanilha } from "@/lib/catalogo/planilha";
import { createClient } from "@/lib/supabase/server";
import { sinaisFixosQueTravamPreco } from "@/lib/catalogo/servicos-supabase";
import { moduloLigado } from "@/lib/instalacao/modulos";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
// O upsert grava pelo cliente de serviço (migration 9764): o `from` do cliente de
// serviço (mock mais abaixo) é o do último fake da sessão.
let ultimoFake: { from: (tabela: string) => unknown } | null = null;
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: vi.fn(async () => false),
  modulosLigados: vi.fn(async () => []),
}));
vi.mock("@/lib/catalogo/servicos-supabase", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  sinaisFixosQueTravamPreco: vi.fn(async () => new Map()),
}));

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";

/** Cada chamada a `.upsert()`/`.insert()` em `catalog_products`, na ordem em que aconteceu. */
let upserts: Array<Array<Record<string, unknown>>> = [];
/** Só as que foram por `insert` — o grupo do produto novo que traz foto, e o novo de planilha sem estoque. */
let insercoes: Array<Array<Record<string, unknown>>> = [];
/** Cada `.update()` em `catalog_products` — o passo à parte da descrição — com os filtros. */
let atualizacoes: Array<{ valores: Record<string, unknown>; filtros: Array<[string, unknown]> }> = [];

/**
 * ⚠️ POR QUE DOIS LOTES SEPARADOS, E NÃO UM SÓ COM SHAPES DIFERENTES.
 *
 * O upsert do PostgREST monta UMA sentença `... ON CONFLICT (...) DO UPDATE
 * SET col = EXCLUDED.col` para o lote inteiro — o SET não é recalculado linha
 * a linha. Um array com produto novo carregando `moeda` e produto existente
 * sem ela arriscaria a coluna ausente virar `NULL` explícito no UPDATE em vez
 * de simplesmente não ser tocada — pior que o defeito que se está corrigindo.
 * Por isso o fake abaixo espera duas chamadas distintas a `.upsert()`, uma por
 * grupo, e é isso que os testes verificam.
 */
/**
 * O `id` e as `fotos` que o catálogo já tem. Determinístico por código, porque
 * é ele que nomeia a pasta da foto no bucket (`<org>/<id>/…`).
 */
const idsFixos = new Map<string, string>();

function idDe(codigo: string): string {
  const existente = idsFixos.get(codigo);
  if (existente) return existente;
  const id = `55555555-5555-4555-8555-${String(idsFixos.size + 1).padStart(12, "0")}`;
  idsFixos.set(codigo, id);
  return id;
}

function supabaseCom(
  moedaDaOrg: string,
  codigosExistentes: string[],
  {
    falhaNaLeitura = false,
    fotosPorCodigo = {},
    codigosRecusados = [],
  }: { falhaNaLeitura?: boolean; fotosPorCodigo?: Record<string, string[]>; codigosRecusados?: string[] } = {},
) {
  const gravar = (linhas: Array<Record<string, unknown>>) =>
    Promise.resolve({
      error: linhas.some((linha) => codigosRecusados.includes(String(linha.codigo)))
        ? { code: "23514", message: "gravação recusada pelo banco" }
        : null,
    });
  const fake = {
    from: (tabela: string) => {
      if (tabela === "organizations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { currency: moedaDaOrg }, error: null }),
            }),
          }),
        };
      }
      // catalog_products
      return {
        // Página a página, como o PostgREST: `range` é inclusivo nas duas pontas.
        select: () => ({
          eq: () => ({
            order: () => ({
              range: async (de: number, ate: number) =>
                falhaNaLeitura
                  ? { data: null, error: { message: "conexão recusada" } }
                  : {
                      data: codigosExistentes.slice(de, ate + 1).map((codigo) => ({
                        id: idDe(codigo),
                        codigo,
                        fotos: fotosPorCodigo[codigo] ?? null,
                      })),
                      error: null,
                    },
            }),
          }),
        }),
        upsert: (linhas: Array<Record<string, unknown>>) => {
          upserts.push(linhas);
          return gravar(linhas);
        },
        // Os grupos `novo+foto` e `novo` sem coluna de estoque gravam por
        // `insert` (ver `gravarEmLotes`): o fake registra os dois verbos na
        // MESMA lista de linhas enviadas, e `insercoes` diz qual foi qual.
        insert: (linhas: Array<Record<string, unknown>>) => {
          insercoes.push(linhas);
          upserts.push(linhas);
          return gravar(linhas);
        },
        update: (valores: Record<string, unknown>) => {
          const registro = { valores, filtros: [] as Array<[string, unknown]> };
          atualizacoes.push(registro);
          const q: Record<string, unknown> = {};
          Object.assign(q, {
            eq: (coluna: string, valor: unknown) => {
              registro.filtros.push([coluna, valor]);
              return q;
            },
            then: (ok: (v: unknown) => unknown) => ok({ error: null }),
          });
          return q;
        },
      };
    },
  };
  ultimoFake = fake;
  return fake;
}

function csv(linhas: string): File {
  const conteudo = `codigo,nome,preco\n${linhas}`;
  return new File([conteudo], "catalogo.csv", { type: "text/csv" });
}

function pedido(arquivo: File): Promise<NextRequest> {
  const form = new FormData();
  form.set("file", arquivo);
  return pedidoComTamanho("http://localhost/api/v1/products/import", { method: "POST", body: form });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  upserts = [];
  insercoes = [];
  atualizacoes = [];
  idsFixos.clear();
  sonda.uploads.length = 0;
  sonda.removidos.length = 0;
  sonda.guardadas.length = 0;
  sonda.upsertsPeloServico.length = 0;
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER_ID },
    org: { orgId: ORG_ID },
  } as never);
});

describe("POST /api/v1/products/import — reimportar não pisa a moeda de quem já existia", () => {
  it("produto NOVO herda a moeda da organização", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("MXN", []) as never);
    const { POST } = await import("./route");

    await POST(await pedido(csv("IP15,iPhone 15,5499,00")));

    expect(upserts).toHaveLength(1);
    expect(upserts[0]![0]).toMatchObject({ codigo: "IP15", moeda: "MXN" });
  });

  // O upsert lê `excluded.custo_cents`, que a sessão não pode ler (migration 9764).
  it("o upsert de quem já existe grava pelo cliente de serviço", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", ["P1"]) as never);
    const { POST } = await import("./route");

    await POST(await pedido(csv("P1,Produto,10,00")));

    expect(sonda.upsertsPeloServico).toHaveLength(1);
    expect(sonda.upsertsPeloServico[0]![0]).toMatchObject({ codigo: "P1" });
  });

  /**
   * ⚠️ O CASO QUE O REVISOR ACHOU. Quatro textos do próprio PR afirmam que "o
   * produto guarda a moeda com que nasceu" — mas o upsert incluía `moeda` para
   * TODA linha, então reimportar a mesma planilha depois de trocar a moeda da
   * organização reescrevia produto já cadastrado. Este teste reprova esse
   * comportamento: para um código que já existe, a linha enviada ao upsert não
   * pode carregar a chave `moeda` — é o MESMO cuidado que o comentário do
   * arquivo já declara para `descricao`, `imagem_url` e `ativo`.
   */
  it("produto EXISTENTE não tem a moeda tocada, mesmo se a organização mudou de moeda", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("MXN", ["AND-01"]) as never);
    const { POST } = await import("./route");

    await POST(await pedido(csv("AND-01,Galaxy S24,3999,00")));

    const linhaExistente = upserts.flat().find((l) => l.codigo === "AND-01");
    expect(linhaExistente).toBeDefined();
    expect(linhaExistente).not.toHaveProperty("moeda");
  });

  it("planilha com os dois casos grava cada grupo no shape certo", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("USD", ["AND-01"]) as never);
    const { POST } = await import("./route");

    await POST(
      await pedido(csv("IP15,iPhone 15,5499,00\nAND-01,Galaxy S24,3999,00")),
    );

    const todas = upserts.flat();
    const novo = todas.find((l) => l.codigo === "IP15");
    const existente = todas.find((l) => l.codigo === "AND-01");
    expect(novo).toMatchObject({ moeda: "USD" });
    expect(existente).not.toHaveProperty("moeda");
  });
});

describe("POST /api/v1/products/import — optional catalog columns", () => {
  it("leaves cost, brand and category out of a price-only update", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", ["P1"]) as never);
    const { POST } = await import("./route");

    const response = await POST(await pedido(csv("P1,Coffee,12")));

    expect(response.status).toBe(200);
    const product = upserts.flat()[0];
    expect(product).toMatchObject({ codigo: "P1", preco_cents: 1200 });
    expect(product).not.toHaveProperty("custo_cents");
    expect(product).not.toHaveProperty("marca");
    expect(product).not.toHaveProperty("categoria");
  });

  it("updates only the supplied columns, including zero costs and explicit blank cells", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", ["P1", "P2"]) as never);
    const { POST } = await import("./route");
    const sheet = new File(["codigo;nome;preco;compra;fabricante\nP1;Coffee;12;0;Blue\nP2;Tea;8;;"], "prices.csv", {
      type: "text/csv",
    });

    const response = await POST(await pedido(sheet));

    expect(response.status).toBe(200);
    expect(upserts).toEqual([[
      expect.objectContaining({ codigo: "P1", custo_cents: 0, marca: "Blue" }),
      expect.objectContaining({ codigo: "P2", custo_cents: null, marca: null }),
    ]]);
    for (const product of upserts.flat()) expect(product).not.toHaveProperty("categoria");
  });
});

describe("POST /api/v1/products/import — stock on price sheet imports", () => {
  it("preserves saved stock when the sheet only supplies new prices", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", ["P1"]) as never);
    const { POST } = await import("./route");

    const res = await POST(await pedido(csv("P1,Existing product,25\nP2,New product,10")));

    expect(res.status).toBe(200);
    const existente = upserts.flat().find((p) => p.codigo === "P1");
    expect(existente).toMatchObject({ preco_cents: 2500 });
    expect(existente).not.toHaveProperty("controla_estoque");
    expect(existente).not.toHaveProperty("quantidade");
    expect(insercoes.flat()).toEqual([
      expect.objectContaining({ codigo: "P2", controla_estoque: false, quantidade: 0 }),
    ]);
  });

  it("accepts an explicit zero as a stock update", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", ["P1"]) as never);
    const { POST } = await import("./route");
    const arquivo = new File(["codigo,nome,preco,quantidade\nP1,Existing product,25,0"], "catalogo.csv", {
      type: "text/csv",
    });

    const res = await POST(await pedido(arquivo));

    expect(res.status).toBe(200);
    expect(upserts.flat()).toEqual([
      expect.objectContaining({ codigo: "P1", controla_estoque: true, quantidade: 0 }),
    ]);
  });
});

describe("POST /api/v1/products/import — o resumo conta só gravações confirmadas", () => {
  it.each([
    {
      caso: "existente recusado não esconde o produto novo que entrou",
      existentes: ["ANTIGO"],
      recusados: ["ANTIGO"],
      linhas: ["ANTIGO,Antigo,10.00", "NOVO,Novo,20.00"],
      criados: 1,
      atualizados: 0,
    },
    {
      caso: "lote parcialmente recusado conta só o existente que passou no reteste",
      existentes: ["ANTIGO", "RECUSADO"],
      recusados: ["RECUSADO"],
      linhas: ["ANTIGO,Antigo,10.00", "RECUSADO,Recusado,30.00", "NOVO,Novo,20.00"],
      criados: 1,
      atualizados: 1,
    },
    {
      caso: "nenhuma gravação confirmada resulta em zero criados e atualizados",
      existentes: ["ANTIGO"],
      recusados: ["ANTIGO"],
      linhas: ["ANTIGO,Antigo,10.00"],
      criados: 0,
      atualizados: 0,
    },
    {
      caso: "produto novo recusado preserva a contagem do existente atualizado",
      existentes: ["ANTIGO"],
      recusados: ["NOVO"],
      linhas: ["ANTIGO,Antigo,10.00", "NOVO,Novo,20.00"],
      criados: 0,
      atualizados: 1,
    },
    {
      caso: "sem falhas continua contando novos e existentes",
      existentes: ["ANTIGO"],
      recusados: [],
      linhas: ["ANTIGO,Antigo,10.00", "NOVO,Novo,20.00"],
      criados: 1,
      atualizados: 1,
    },
  ])("$caso", async ({ existentes, recusados, linhas, criados, atualizados }) => {
    vi.mocked(createClient).mockResolvedValue(
      supabaseCom("BRL", existentes, { codigosRecusados: recusados }) as never,
    );
    const { POST } = await import("./route");

    const resposta = await POST(await pedido(csv(linhas.join("\n"))));
    const corpo = await resposta.json();

    expect(resposta.status).toBe(200);
    expect(corpo.data.erros).toHaveLength(recusados.length);
    expect(corpo.data).toMatchObject({ total_linhas: linhas.length, criados, atualizados });
    expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({
      action: "catalog_product.imported",
      metadata: expect.objectContaining({ criados, atualizados, erros: recusados.length }),
    }));
  });
});

/**
 * "ip15" NA PLANILHA COM "IP15" NO CATÁLOGO (#482, decisão do mantenedor de 22/09/2026).
 *
 * O índice do banco compara o texto exato e aceitaria os dois — mas a busca do
 * agente ignora a caixa, e o cliente ouviria dois preços para o mesmo produto.
 * A linha é recusada com aviso no resumo, e nada chega ao upsert.
 */
describe("POST /api/v1/products/import — o código não diferencia maiúsculas", () => {
  async function importar(codigosExistentes: string[], linhas: string) {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", codigosExistentes) as never);
    const { POST } = await import("./route");
    const res = await POST(await pedido(csv(linhas)));
    return { status: res.status, corpo: (await res.json()) as { data: Record<string, unknown> } };
  }

  it("ip15 com IP15 já cadastrado é recusado com aviso, não vira um segundo produto", async () => {
    const { corpo } = await importar(["IP15"], "ip15,iPhone 15,4999");

    expect(upserts.flat()).toEqual([]);
    expect(corpo.data).toMatchObject({ criados: 0, atualizados: 0, total_linhas: 1 });
    expect(corpo.data.erros).toEqual([
      {
        linha: 2,
        motivo:
          '"ip15": este código já está no catálogo escrito "IP15". Maiúsculas e minúsculas não mudam o código — escreva igual ao do catálogo para atualizar o produto.',
      },
    ]);
  });

  it("o código escrito IGUAL ao do catálogo continua atualizando", async () => {
    const { corpo } = await importar(["IP15"], "IP15,iPhone 15,4999");

    expect(upserts.flat().map((l) => l.codigo)).toEqual(["IP15"]);
    expect(corpo.data).toMatchObject({ criados: 0, atualizados: 1, erros: [] });
  });

  it("só a linha em outra caixa sai: o resto da planilha entra", async () => {
    const { corpo } = await importar(["IP15"], "IP16,iPhone 16,6499\nip15,iPhone 15,4999");

    expect(upserts.flat().map((l) => l.codigo)).toEqual(["IP16"]);
    expect(corpo.data).toMatchObject({ criados: 1, atualizados: 0 });
    expect(corpo.data.erros).toHaveLength(1);
  });

  it("confere o catálogo INTEIRO, não só a primeira página", async () => {
    const catalogo = [...Array.from({ length: 1000 }, (_, i) => `A${String(i).padStart(4, "0")}`), "IP15"];
    const { corpo } = await importar(catalogo, "ip15,iPhone 15,4999");

    expect(upserts.flat()).toEqual([]);
    expect(corpo.data.erros).toHaveLength(1);
  });

  it("sem conseguir ler o catálogo, nada é gravado", async () => {
    vi.mocked(createClient).mockResolvedValue(
      supabaseCom("BRL", [], { falhaNaLeitura: true }) as never,
    );
    const { POST } = await import("./route");

    const res = await POST(await pedido(csv("ip15,iPhone 15,4999")));

    expect(res.status).toBe(500);
    expect(upserts).toEqual([]);
  });
});

describe("POST /api/v1/products/import — estoque inválido não chega ao banco", () => {
  it("reimportar estoque negativo não sobrescreve o produto; as outras linhas seguem", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", ["P1"]) as never);
    const { POST } = await import("./route");
    const arquivo = new File([
      "codigo;nome;preco;estoque\nP1;Produto existente;10;-5\nP2;Produto novo;20;3\n",
    ], "catalogo.csv", { type: "text/csv" });

    const res = await POST(await pedido(arquivo));
    const corpo = await res.json();

    expect(res.status).toBe(200);
    expect(upserts.flat()).toEqual([
      expect.objectContaining({ codigo: "P2", quantidade: 3, organization_id: ORG_ID }),
    ]);
    expect(corpo.data).toMatchObject({ total_linhas: 2, criados: 1, atualizados: 0 });
    expect(corpo.data.erros).toEqual([{
      linha: 2,
      motivo: 'quantidade inválida ("-5") — use um inteiro de 0 a 2147483647',
    }]);
  });
});

/**
 * FOTO POR URL (#3587, fatia 1) — a planilha da revenda traz o link da foto.
 *
 * O agente manda as fotos do produto na apresentação, e o que ele lê é
 * `catalog_products.fotos`: CAMINHOS dentro de `catalog-photos`, no formato que
 * a tela grava e que `fotoPertenceAoProduto` exige (`<org>/<produto>/<uuid>.<ext>`).
 * Por isso a URL da planilha é BAIXADA e guardada como arquivo nosso — gravar a
 * URL na coluna não serviria: o agente a descartaria na conferência de dono, e a
 * foto continuaria sem aparecer (é a segunda representação que esta fatia não
 * cria).
 */
const sonda = vi.hoisted(() => ({
  uploads: [] as Array<{ caminho: string; bytes: Uint8Array; opcoes: Record<string, unknown> }>,
  removidos: [] as string[][],
  guardadas: [] as string[],
  upsertsPeloServico: [] as unknown[][],
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const daSessao = ultimoFake!.from(tabela) as { upsert: (linhas: unknown[]) => unknown };
      return {
        ...daSessao,
        upsert: (linhas: unknown[]) => {
          sonda.upsertsPeloServico.push(linhas);
          return daSessao.upsert(linhas);
        },
      };
    },
    storage: {
      from: () => ({
        upload: async (caminho: string, bytes: Uint8Array, opcoes: Record<string, unknown>) => {
          sonda.uploads.push({ caminho, bytes, opcoes });
          return { error: null };
        },
        remove: async (caminhos: string[]) => {
          sonda.removidos.push(caminhos);
          return { error: null };
        },
      }),
    },
  }),
}));

// A guarda anti-SSRF resolve o hostname por DNS: exercitada na suíte dela, aqui
// o que se prende é que ela está NO CAMINHO, antes de qualquer fetch.
vi.mock("@/lib/messaging/media/url-de-midia-externa", () => ({
  assertUrlDeMidiaSegura: async (url: string) => {
    sonda.guardadas.push(url);
  },
}));
// O salto de rede conecta no endereço conferido e tem teste próprio
// (saida-conecta-no-endereco-conferido.test.ts); aqui ele é o `fetch` do caso.
vi.mock("@/lib/messaging/media/nota-de-voz-por-url", () => ({
  buscarUmSalto: (alvo: string, signal: AbortSignal) => fetch(alvo, { redirect: "manual", signal }),
}));

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const URL_DA_FOTO = "https://cdn.revenda.com.br/carro-1/frente.jpg";

/**
 * `Response` só aceita `ArrayBuffer` de verdade — o `Uint8Array<ArrayBufferLike>`
 * que os testes montam não é `BodyInit` para o `lib.dom` deste projeto.
 */
const corpoDe = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer as ArrayBuffer;

/** Servidor de fotos: cada URL responde o que o caso mandar (default: 404). */
function servidorDeFotos(
  respostas: Record<string, { status?: number; corpo?: Uint8Array; tipo?: string }> = {},
): string[] {
  const pedidas: string[] = [];
  vi.stubGlobal(
    "fetch",
    async (url: string) => {
      pedidas.push(url);
      const r = respostas[url] ?? { status: 404 };
      return new Response(corpoDe(r.corpo ?? new Uint8Array()), {
        status: r.status ?? 200,
        headers: { "content-type": r.tipo ?? "image/jpeg" },
      });
    },
  );
  return pedidas;
}

function planilhaComFoto(linhas: string): File {
  return new File([`codigo,nome,preco,foto\n${linhas}\n`], "catalogo.csv", { type: "text/csv" });
}

describe("POST /api/v1/products/import — foto por URL", () => {
  it("produto novo: guarda a foto como arquivo NOSSO e grava o caminho no produto", async () => {
    servidorDeFotos({ [URL_DA_FOTO]: { corpo: JPEG } });
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", []) as never);
    const { POST } = await import("./route");

    const res = await POST(await pedido(planilhaComFoto(`IP15,iPhone 15,5499,${URL_DA_FOTO}`)));
    const corpo = await res.json();

    expect(res.status).toBe(200);
    expect(corpo.data).toMatchObject({ criados: 1, atualizados: 0, erros: [] });

    const linha = upserts.flat().find((l) => l.codigo === "IP15")!;
    expect(linha.fotos).toHaveLength(1);

    // O caminho é o da TELA — é ele que a leitura do agente aceita
    // (`fotoPertenceAoProduto`), e é a mesma ida ao bucket, não uma segunda.
    const caminho = (linha.fotos as string[])[0]!;
    expect(fotoPertenceAoProduto(caminho, ORG_ID, linha.id as string)).toBe(true);

    expect(sonda.uploads).toHaveLength(1);
    expect(sonda.uploads[0]!.caminho).toBe(caminho);
    expect(sonda.uploads[0]!.bytes).toEqual(JPEG);
    expect(sonda.uploads[0]!.opcoes).toMatchObject({ contentType: "image/jpeg" });

    // Vai por `insert`, não por upsert: o `id` da pasta da foto não pode ser
    // reescrito pelo `DO UPDATE` de um código que já existisse por corrida.
    expect(insercoes.flat().map((l) => l.codigo)).toEqual(["IP15"]);
  });

  it("a URL é conferida pela guarda de saída ANTES do download", async () => {
    const pedidas = servidorDeFotos({ [URL_DA_FOTO]: { corpo: JPEG } });
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", []) as never);
    const { POST } = await import("./route");

    await POST(await pedido(planilhaComFoto(`IP15,iPhone 15,5499,${URL_DA_FOTO}`)));

    expect(sonda.guardadas).toEqual([URL_DA_FOTO]);
    expect(pedidas).toEqual([URL_DA_FOTO]);
  });

  it("linha sem a coluna de foto grava no shape de hoje — sem `fotos`, sem `id`", async () => {
    servidorDeFotos();
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", []) as never);
    const { POST } = await import("./route");

    await POST(await pedido(csv("IP15,iPhone 15,5499,00")));

    const linha = upserts.flat().find((l) => l.codigo === "IP15")!;
    expect(linha).not.toHaveProperty("fotos");
    expect(linha).not.toHaveProperty("id");
    expect(sonda.uploads).toEqual([]);
  });

  it("foto que não baixa recusa SÓ aquela linha, com o motivo, e o resto entra", async () => {
    servidorDeFotos({ [URL_DA_FOTO]: { status: 404 } });
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", []) as never);
    const { POST } = await import("./route");

    const res = await POST(
      await pedido(
        new File(
          [
            `codigo,nome,preco,foto\nIP15,iPhone 15,5499,${URL_DA_FOTO}\nPERF,212 VIP,449.90,\n`,
          ],
          "catalogo.csv",
          { type: "text/csv" },
        ),
      ),
    );
    const corpo = await res.json();

    expect(res.status).toBe(200);
    expect(corpo.data).toMatchObject({ criados: 1, atualizados: 0 });
    expect(corpo.data.erros).toEqual([
      { linha: 2, motivo: `não consegui baixar a foto (HTTP 404): ${URL_DA_FOTO}` },
    ]);
    // A linha recusada não chega ao banco, e nada sobra no bucket.
    expect(upserts.flat().map((l) => l.codigo)).toEqual(["PERF"]);
    expect(sonda.uploads).toEqual([]);
  });

  it.each(["conexao", "prazo", "redirecionamento"] as const)(
    "falha de %s depois dos headers recusa a linha e deixa a seguinte entrar",
    async (falha) => {
      vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", []) as never);
      const segundaFoto = URL_DA_FOTO + "?foto=2";
      let pedacos = 0;
      vi.stubGlobal("fetch", async (url: string) => {
        if (url === URL_DA_FOTO) return new Response(corpoDe(JPEG), { status: 200 });
        if (falha === "redirecionamento") {
          return new Response(null, { status: 302, headers: { location: "http://[" } });
        }
        // Os headers chegaram: só a leitura do corpo revela a interrupção.
        const corpo = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (pedacos++ === 0) controller.enqueue(JPEG);
            else controller.error(falha === "prazo"
              ? new DOMException("tempo esgotado", "AbortError")
              : new TypeError("conexão interrompida"));
          },
        });
        return new Response(corpo, { status: 200 });
      });
      const { POST } = await import("./route");

      const resposta = await POST(await pedido(planilhaComFoto(
        "RUIM,Carro incompleto,100.00," + URL_DA_FOTO + "|" + segundaFoto +
        "\nBOA,Carro sem foto,200.00,",
      )));
      const corpo = await resposta.json();

      expect(resposta.status).toBe(200);
      expect(corpo.data).toMatchObject({ criados: 1, atualizados: 0, total_linhas: 2 });
      expect(corpo.data.erros).toEqual([{
        linha: 2,
        motivo: expect.stringContaining(segundaFoto),
      }]);
      expect(upserts.flat().map((linha) => linha.codigo)).toEqual(["BOA"]);
      expect(sonda.guardadas).toEqual([URL_DA_FOTO, segundaFoto]);
      expect(pedacos).toBe(falha === "redirecionamento" ? 0 : 2);
      // A primeira foto da linha recusada já subiu: a lista parcial sai inteira.
      expect(sonda.uploads).toHaveLength(1);
      expect(sonda.removidos.flat()).toEqual(sonda.uploads.map((foto) => foto.caminho));
    },
  );

  it("link que devolve HTML não vira foto no catálogo", async () => {
    servidorDeFotos({
      [URL_DA_FOTO]: { corpo: new TextEncoder().encode("<html>página</html>"), tipo: "text/html" },
    });
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", []) as never);
    const { POST } = await import("./route");

    const res = await POST(await pedido(planilhaComFoto(`IP15,iPhone 15,5499,${URL_DA_FOTO}`)));
    const corpo = await res.json();

    expect(res.status).toBe(200);
    expect(corpo.data.erros).toEqual([
      { linha: 2, motivo: `o endereço não devolveu uma foto JPG ou PNG: ${URL_DA_FOTO}` },
    ]);
    expect(upserts.flat()).toEqual([]);
    expect(sonda.uploads).toEqual([]);
  });

  it("corpo sem content-length para de ser lido ao passar de 5 MB, e a linha é recusada", async () => {
    // `content-length` é opcional: uma origem em `chunked` manda o que quiser.
    // O teto tem de valer ENQUANTO o corpo chega — conferido só no fim, o corpo
    // inteiro já estaria na memória. A origem aqui oferece 20 MB, em pedaços de 1 MB.
    const MEGA = 1024 * 1024;
    let servidos = 0;
    let cancelado = false;
    vi.stubGlobal("fetch", async () => {
      const corpo = new ReadableStream<Uint8Array>({
        pull(controle) {
          if (servidos >= 20) return controle.close();
          const pedaco = new Uint8Array(MEGA);
          if (servidos === 0) pedaco.set(JPEG);
          servidos += 1;
          controle.enqueue(pedaco);
        },
        cancel() {
          cancelado = true;
        },
      });
      return new Response(corpo, { status: 200, headers: { "content-type": "image/jpeg" } });
    });
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", []) as never);
    const { POST } = await import("./route");

    const res = await POST(await pedido(planilhaComFoto(`IP15,iPhone 15,5499,${URL_DA_FOTO}`)));
    const corpo = await res.json();

    expect(res.status).toBe(200);
    expect(corpo.data.erros).toEqual([
      { linha: 2, motivo: `a foto passa de 5 MB: ${URL_DA_FOTO}` },
    ]);
    expect(cancelado).toBe(true);
    // 6 pedaços bastam para passar do teto; a folga é a leitura antecipada do stream.
    expect(servidos).toBeLessThan(10);
    expect(upserts.flat()).toEqual([]);
    expect(sonda.uploads).toEqual([]);
  });

  it("produto que já existe: a pasta é a do id dele e as fotos antigas saem do bucket", async () => {
    const idAntigo = idDe("AND-01");
    const fotoAntiga = `${ORG_ID}/${idAntigo}/11111111-1111-4111-8111-111111111111.jpg`;
    servidorDeFotos({ [URL_DA_FOTO]: { corpo: JPEG } });
    vi.mocked(createClient).mockResolvedValue(
      supabaseCom("BRL", ["AND-01"], { fotosPorCodigo: { "AND-01": [fotoAntiga] } }) as never,
    );
    const { POST } = await import("./route");

    await POST(await pedido(planilhaComFoto(`AND-01,Galaxy S24,3999,${URL_DA_FOTO}`)));

    const linha = upserts.flat().find((l) => l.codigo === "AND-01")!;
    // Produto existente NÃO ganha `id` no shape (não reescreve a chave dele).
    expect(linha).not.toHaveProperty("id");
    const caminho = (linha.fotos as string[])[0]!;
    expect(fotoPertenceAoProduto(caminho, ORG_ID, idAntigo)).toBe(true);
    expect(insercoes).toEqual([]);
    // A foto que a planilha substituiu não fica órfã no bucket.
    expect(sonda.removidos).toEqual([[fotoAntiga]]);
  });

  it("redirecionamento é seguido com a guarda rodando de novo no endereço novo", async () => {
    // O salto é o buraco clássico da checagem anti-SSRF: o primeiro endereço é
    // público, o segundo é o metadata da nuvem. `redirect: "manual"` + guarda
    // por salto é o que impede a segunda casa de passar sem conferência.
    const destino = "https://169.254.169.254/latest/meta-data";
    const pedidas: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      pedidas.push(url);
      if (url === URL_DA_FOTO) {
        return new Response(null, { status: 302, headers: { location: destino } });
      }
      return new Response(corpoDe(JPEG), { status: 200, headers: { "content-type": "image/jpeg" } });
    });
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", []) as never);
    const { POST } = await import("./route");

    await POST(await pedido(planilhaComFoto(`IP15,iPhone 15,5499,${URL_DA_FOTO}`)));

    expect(sonda.guardadas).toEqual([URL_DA_FOTO, destino]);
    expect(pedidas).toEqual([URL_DA_FOTO, destino]);
  });

  it("GET devolve o modelo com a coluna de foto, e o modelo é planilha que o importador lê", async () => {
    const { GET } = await import("./route");

    const texto = (await (await GET(new NextRequest("http://localhost/api/v1/products/import"))).text()).replace("\ufeff", "");

    expect(texto.split("\n")[0]).toBe("codigo,nome,marca,categoria,preco,custo,estoque,descricao,foto");
    const lido = lerPlanilha(texto);
    if ("erro" in lido) throw new Error(`o modelo devolvido não é lido pelo importador: ${lido.erro}`);
    // As linhas do modelo trazem a coluna VAZIA: importado como vem, o modelo
    // não baixa nada de ninguém e nenhuma linha volta recusada.
    expect(lido.produtos).toHaveLength(2);
    for (const produto of lido.produtos) expect(produto).not.toHaveProperty("fotos");
    expect(texto).not.toMatch(/https?:\/\//);
    // A coluna de descrição do modelo é DESCRIÇÃO, não um segundo nome.
    expect(lido.produtos.map((p) => [p.nome, p.descricao])).toEqual([
      ["iPhone 15 128GB", "Tela de 6,1 polegadas, 128 GB"],
      ["212 VIP Men 100ml", undefined],
    ]);
  });
});

/**
 * A DESCRIÇÃO PELA PLANILHA — o texto que o atendente de IA conta ao cliente.
 *
 * Antes a coluna de descrição ao lado da de nome não entrava em lugar nenhum
 * (no máximo disputava o posto de nome). Agora entra num passo À PARTE, depois
 * do upsert, e só onde a célula traz texto: a descrição escrita pela tela não
 * pode sumir porque alguém reimportou a lista de preços sem a coluna.
 */
describe("POST /api/v1/products/import — a descrição da planilha", () => {
  function planilha(conteudo: string): File {
    return new File([conteudo], "catalogo.csv", { type: "text/csv" });
  }

  it("célula com texto escreve a descrição à parte, filtrando a organização; o upsert não a carrega", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", ["AND-01"]) as never);
    const { POST } = await import("./route");

    const res = await POST(
      await pedido(planilha("codigo,nome,descricao,preco\nIP15,iPhone 15,Tela de 6 polegadas,5499\nAND-01,Galaxy S24,,3999\n")),
    );
    const corpo = (await res.json()) as { data: { descricoes: number } };

    expect(upserts.flat().every((l) => !("descricao" in l))).toBe(true);
    expect(atualizacoes).toEqual([
      {
        valores: { descricao: "Tela de 6 polegadas" },
        filtros: [
          ["organization_id", ORG_ID],
          ["codigo", "IP15"],
        ],
      },
    ]);
    expect(corpo.data.descricoes).toBe(1);
  });

  it("rejects an unclosed CSV field before any catalog writes", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", ["P1", "P2", "P3"]) as never);
    const { POST } = await import("./route");
    const response = await POST(await pedido(planilha(
      'codigo;nome;preco;descricao\nP1;Coffee;12;Ground coffee\nP2;Tea;8;"Herbal tea\nP3;Milk;5;Whole milk\n',
    )));

    expect(response.status).toBe(422);
    expect((await response.json()).error.message).toBe(
      "O CSV terminou com aspas abertas. Feche as aspas do campo e tente novamente.",
    );
    expect(upserts).toEqual([]);
    expect(atualizacoes).toEqual([]);
  });

  it("accepts a correctly closed multiline description and imports the following product", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", ["P1", "P2"]) as never);
    const { POST } = await import("./route");
    const response = await POST(await pedido(planilha(
      'codigo;nome;preco;descricao\nP1;Coffee;12;"Ground coffee\nFresh roast"\nP2;Tea;8;Herbal tea\n',
    )));

    expect(response.status).toBe(200);
    expect(upserts.flat().map((product) => product.codigo)).toEqual(["P1", "P2"]);
    expect(atualizacoes.map(({ valores }) => valores.descricao)).toEqual([
      "Ground coffee\nFresh roast",
      "Herbal tea",
    ]);
  });

  it("planilha sem a coluna de descrição não toca a descrição de ninguém", async () => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", ["AND-01"]) as never);
    const { POST } = await import("./route");

    await POST(await pedido(csv("AND-01,Galaxy S24,3999")));

    expect(upserts.flat()).toHaveLength(1);
    expect(atualizacoes).toEqual([]);
  });
});
vi.mock("@/lib/impersonate/support", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/impersonate/support")>(),
  requireSupportWrite: vi.fn(async () => null),
  authenticatedSessionId: vi.fn(async () => "f2200000-0000-4000-8000-000000000099"),
}));

describe("POST /api/v1/products/import — a porta do catálogo de serviços (doc 212, #3480)", () => {
  async function importar(linhas: string) {
    vi.mocked(createClient).mockResolvedValue(supabaseCom("BRL", ["SOCIAL", "IP15"]) as never);
    const { POST } = await import("./route");
    const res = await POST(await pedido(csv(linhas)));
    return { status: res.status, corpo: (await res.json()) as { data: Record<string, unknown> } };
  }

  it("módulo desligado: a planilha é a de sempre e não pergunta nada ao módulo", async () => {
    vi.mocked(moduloLigado).mockResolvedValue(false);
    const { corpo } = await importar("SOCIAL,Social media,100");
    expect(corpo.data).toMatchObject({ atualizados: 1, erros: [] });
    expect(sinaisFixosQueTravamPreco).not.toHaveBeenCalled();
  });

  it("módulo ligado: a linha que baixaria o preço abaixo do sinal fixo sai com motivo; as outras entram", async () => {
    vi.mocked(moduloLigado).mockResolvedValue(true);
    vi.mocked(sinaisFixosQueTravamPreco).mockResolvedValue(new Map([[idDe("SOCIAL"), 30_000]]));
    const { corpo } = await importar("SOCIAL,Social media,299.99\nIP15,iPhone 15,4999");
    expect(upserts.flat().map((l) => l.codigo)).toEqual(["IP15"]);
    expect(corpo.data.erros).toEqual([
      { linha: 2, motivo: '"SOCIAL": o preço ficaria abaixo do sinal fixo do serviço.' },
    ]);
  });

  it("módulo ligado e conferência falhou: nada é gravado", async () => {
    vi.mocked(moduloLigado).mockResolvedValue(true);
    vi.mocked(sinaisFixosQueTravamPreco).mockRejectedValue(new Error("boom"));
    const { status } = await importar("SOCIAL,Social media,999");
    expect(status).toBe(500);
    expect(upserts).toEqual([]);
  });
});
