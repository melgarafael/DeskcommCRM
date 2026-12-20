/**
 * O conector Bling do catálogo (#5217) — OAuth, cliente da API de produtos e
 * sincronização contra a API falsa.
 *
 * O que este arquivo cobra, e por quê:
 *  - o aplicativo troca código/renova token com Basic auth e preserva o
 *    refresh_token quando o Bling não manda um novo;
 *  - a lista de produtos pagina até o fim e um 401 é ERRO de token, nunca lista
 *    vazia (lista vazia desativaria o catálogo inteiro);
 *  - o segredo é gravado cifrado (cofre `fn_encrypt_oauth`) e nunca em claro;
 *  - a primeira rodada CRIA casando por `bling:<id>`; a segunda ATUALIZA preço
 *    e estoque sem duplicar; produto manual com o mesmo SKU é ADOTADO em vez
 *    de ganhar um gêmeo;
 *  - token recusado não escreve no catálogo e marca `token_expirado`; token
 *    vencido renova e guarda o par rotacionado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { createAdminClient } from "@/lib/supabase/admin";

const ORG = "11111111-1111-4111-8111-111111111111";
const AGORA = new Date("2026-12-17T12:00:00.000Z");

type Linha = Record<string, unknown>;

const estado = vi.hoisted(() => ({
  credenciais: [] as Linha[],
  produtos: [] as Linha[],
  organizacoes: [] as Linha[],
  escritas: [] as { tabela: string; tipo: string; valor: unknown }[],
  moduloLigado: true,
}));

const tabelaDe = (nome: string): Linha[] => {
  if (nome === "bling_credentials") return estado.credenciais;
  if (nome === "catalog_products") return estado.produtos;
  if (nome === "organizations") return estado.organizacoes;
  return [];
};

function cadeia(tabela: string) {
  const filtros: Array<(linha: Linha) => boolean> = [];
  let ordenar: { coluna: string; ascendente: boolean } | null = null;
  let limite: number | null = null;
  let operacao: "select" | "insert" | "update" | "upsert" = "select";
  let payload: unknown = null;

  const selecionadas = (): Linha[] => {
    let linhas = tabelaDe(tabela)
      .filter((linha) => filtros.every((filtro) => filtro(linha)))
      .map((linha) => ({ ...linha }));
    if (ordenar) {
      const { coluna, ascendente } = ordenar;
      linhas = linhas.sort(
        (a, b) =>
          String(a[coluna] ?? "").localeCompare(String(b[coluna] ?? "")) * (ascendente ? 1 : -1),
      );
    }
    if (limite !== null) linhas = linhas.slice(0, limite);
    return linhas;
  };

  const passo: Record<string, unknown> = {};
  passo.select = () => {
    operacao = "select";
    return passo;
  };
  passo.insert = (valor: unknown) => {
    operacao = "insert";
    payload = valor;
    return passo;
  };
  passo.update = (valor: unknown) => {
    operacao = "update";
    payload = valor;
    return passo;
  };
  passo.upsert = (valor: unknown) => {
    operacao = "upsert";
    payload = valor;
    return passo;
  };
  passo.eq = (coluna: string, valor: unknown) => {
    filtros.push((linha) => linha[coluna] === valor);
    return passo;
  };
  passo.neq = (coluna: string, valor: unknown) => {
    filtros.push((linha) => linha[coluna] !== valor);
    return passo;
  };
  passo.is = (coluna: string, valor: unknown) => {
    filtros.push((linha) => (valor === null ? linha[coluna] == null : linha[coluna] === valor));
    return passo;
  };
  passo.not = (coluna: string, op: string, valor: unknown) => {
    if (op === "is" && valor === null) {
      filtros.push((linha) => linha[coluna] != null);
    }
    if (op === "like") {
      const prefixo = String(valor ?? "").replace(/%$/, "");
      filtros.push(
        (linha) => !(typeof linha[coluna] === "string" && (linha[coluna] as string).startsWith(prefixo)),
      );
    }
    return passo;
  };
  passo.like = (coluna: string, valor: unknown) => {
    const prefixo = String(valor ?? "").replace(/%$/, "");
    filtros.push(
      (linha) => typeof linha[coluna] === "string" && (linha[coluna] as string).startsWith(prefixo),
    );
    return passo;
  };
  passo.in = (coluna: string, valores: unknown[]) => {
    filtros.push((linha) => valores.includes(linha[coluna]));
    return passo;
  };
  passo.gt = (coluna: string, valor: unknown) => {
    filtros.push((linha) => String(linha[coluna] ?? "") > String(valor ?? ""));
    return passo;
  };
  passo.order = (coluna: string, opcoes?: { ascending?: boolean }) => {
    ordenar = { coluna, ascendente: opcoes?.ascending !== false };
    return passo;
  };
  passo.limit = (n: number) => {
    limite = n;
    return passo;
  };
  passo.maybeSingle = async () => ({ data: selecionadas()[0] ?? null, error: null });
  passo.single = async () => ({ data: selecionadas()[0] ?? null, error: null });
  passo.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
    try {
      if (operacao === "select") {
        return Promise.resolve({ data: selecionadas(), error: null }).then(resolve, reject);
      }
      if (operacao === "insert") {
        const linhas = (Array.isArray(payload) ? payload : [payload]) as Linha[];
        for (const linha of linhas) {
          estado.escritas.push({ tabela, tipo: "insert", valor: linha });
          tabelaDe(tabela).push({ ...linha });
        }
        return Promise.resolve({ data: null, error: null }).then(resolve, reject);
      }
      if (operacao === "update") {
        const alvos = tabelaDe(tabela).filter((linha) => filtros.every((filtro) => filtro(linha)));
        for (const alvo of alvos) Object.assign(alvo, payload as Linha);
        estado.escritas.push({
          tabela,
          tipo: "update",
          valor: { payload, alvos: alvos.length },
        });
        return Promise.resolve({ data: null, error: null }).then(resolve, reject);
      }
      if (operacao === "upsert") {
        const nova = payload as Linha;
        estado.escritas.push({ tabela, tipo: "upsert", valor: nova });
        const indice = tabelaDe(tabela).findIndex(
          (linha) => linha.organization_id === nova.organization_id,
        );
        if (indice >= 0) Object.assign(tabelaDe(tabela)[indice]!, nova);
        else tabelaDe(tabela).push({ ...nova });
        return Promise.resolve({ data: null, error: null }).then(resolve, reject);
      }
      return Promise.resolve({ data: null, error: null }).then(resolve, reject);
    } catch (erro) {
      return Promise.reject(erro);
    }
  };
  return passo;
}

const clienteFalso = {
  from: (tabela: string) => cadeia(tabela),
  rpc: async (nome: string, args: Record<string, unknown>) => {
    if (nome === "fn_encrypt_oauth") {
      const texto = String(args.plaintext ?? "");
      return { data: `\\x${Buffer.from(texto, "utf8").toString("base64")}`, error: null };
    }
    if (nome === "fn_decrypt_oauth") {
      const cifra = String(args.ciphertext ?? "");
      const limpo = cifra.startsWith("\\x") ? cifra.slice(2) : cifra;
      return { data: Buffer.from(limpo, "base64").toString("utf8"), error: null };
    }
    return { data: null, error: null };
  },
};

type Admin = ReturnType<typeof createAdminClient>;
const admin = clienteFalso as unknown as Admin;

vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: vi.fn(
    async (_db: unknown, modulo: string) => modulo === "catalogo_por_feed" && estado.moduloLigado,
  ),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  idExternoDoProduto,
  listarProdutosDoBling,
  registrosDoFeedBling,
  type ProdutoDoBling,
} from "@/lib/integracoes/bling/cliente";
import { salvarCredenciaisBling } from "@/lib/integracoes/bling/credenciais";
import {
  renovarTokens,
  trocarCodigoPorTokens,
  urlDeAutorizacao,
} from "@/lib/integracoes/bling/oauth";
import { sincronizarBlingDaOrganizacao } from "@/lib/integracoes/bling/sincronizar";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

function respostaJson(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function conectar(
  opcoes: {
    accessToken?: string;
    refreshToken?: string;
    expiraEm?: Date;
  } = {},
): Promise<void> {
  const resultado = await salvarCredenciaisBling(admin, ORG, {
    clientId: "app-bling",
    clientSecret: "segredo-do-bling",
    tokens: {
      accessToken: opcoes.accessToken ?? "token-bom",
      refreshToken: opcoes.refreshToken ?? "refresh-1",
      expiraEm: opcoes.expiraEm ?? new Date(AGORA.getTime() + 3_600_000),
      escopo: "produtos",
    },
  });
  expect(resultado).toEqual({ ok: true });
}

async function textoDecifrado(cifra: unknown): Promise<string | null> {
  return decryptWebhookSecret(admin, String(cifra ?? ""));
}

beforeEach(() => {
  vi.clearAllMocks();
  estado.credenciais = [];
  estado.produtos = [];
  estado.organizacoes = [{ id: ORG, status: "operante", currency: "BRL" }];
  estado.escritas = [];
  estado.moduloLigado = true;
});

describe("OAuth do Bling", () => {
  it("monta a URL de autorização com response_type, client_id e state", () => {
    const url = new URL(
      urlDeAutorizacao({
        clientId: "app-bling",
        state: "estado-123",
        redirectUri: "https://crm.exemplo/bling",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://www.bling.com.br/Api/v3/oauth/authorize");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("app-bling");
    expect(url.searchParams.get("state")).toBe("estado-123");
    expect(url.searchParams.get("redirect_uri")).toBe("https://crm.exemplo/bling");
  });

  it("troca o código usando Basic auth e corpo form-urlencoded", async () => {
    const fetchFalso = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.bling.com.br/Api/v3/oauth/token");
      expect(init?.method).toBe("POST");
      const cabecalhos = init?.headers as Record<string, string>;
      expect(cabecalhos.Authorization).toBe(
        `Basic ${Buffer.from("app-bling:segredo-do-bling").toString("base64")}`,
      );
      const corpo = new URLSearchParams(String(init?.body ?? ""));
      expect(corpo.get("grant_type")).toBe("authorization_code");
      expect(corpo.get("code")).toBe("codigo-abc");
      return respostaJson({
        access_token: "tok-1",
        refresh_token: "ref-1",
        expires_in: 3600,
        scope: "produtos",
      });
    });

    const resultado = await trocarCodigoPorTokens({
      clientId: "app-bling",
      clientSecret: "segredo-do-bling",
      codigo: "codigo-abc",
      fetchImpl: fetchFalso,
      agora: AGORA,
    });

    expect(resultado.ok).toBe(true);
    if (resultado.ok) {
      expect(resultado.tokens.accessToken).toBe("tok-1");
      expect(resultado.tokens.refreshToken).toBe("ref-1");
      expect(resultado.tokens.expiraEm.getTime()).toBe(AGORA.getTime() + 3_600_000);
    }
  });

  it("preserva o refresh_token anterior quando a renovação não traz um novo", async () => {
    const fetchFalso = vi.fn(async () =>
      respostaJson({ access_token: "tok-2", expires_in: 21600 }),
    );
    const resultado = await renovarTokens({
      clientId: "app-bling",
      clientSecret: "segredo-do-bling",
      refreshToken: "ref-antigo",
      fetchImpl: fetchFalso,
      agora: AGORA,
    });
    expect(resultado.ok).toBe(true);
    if (resultado.ok) expect(resultado.tokens.refreshToken).toBe("ref-antigo");
  });
});

describe("cliente de produtos do Bling", () => {
  it("traduz produto para registro do feed: id prefixado, preço em texto, saldo em quantidade", () => {
    const produto: ProdutoDoBling = {
      id: 42,
      codigo: "SKU-42",
      nome: "  Filtro   de óleo ",
      preco: 49.9,
      descricao: "  Elemento filtrante ",
      estoque: { saldoVirtualTotal: 5 },
    };
    expect(idExternoDoProduto(produto)).toBe("bling:42");
    expect(registrosDoFeedBling([produto])).toEqual([
      {
        id_externo: "bling:42",
        nome: "Filtro de óleo",
        preco: "49.90",
        descricao: "Elemento filtrante",
        quantidade: 5,
      },
    ]);
  });

  it("saldo negativo vira zero e saldo ausente não fala do estoque", () => {
    const registros = registrosDoFeedBling([
      { id: 1, nome: "A", preco: 10, estoque: { saldoVirtualTotal: -3 } },
      { id: 2, nome: "B", preco: 10 },
    ]);
    expect(registros[0]?.quantidade).toBe(0);
    expect("quantidade" in (registros[1] ?? {})).toBe(false);
  });

  it("pagina até a página curta final", async () => {
    const fetchFalso = vi.fn(async (url: string) => {
      const pagina = new URL(url).searchParams.get("pagina");
      if (pagina === "1") {
        return respostaJson({
          data: [
            { id: 1, nome: "A" },
            { id: 2, nome: "B" },
          ],
        });
      }
      return respostaJson({ data: [{ id: 3, nome: "C" }] });
    });
    const lista = await listarProdutosDoBling({
      accessToken: "tok",
      fetchImpl: fetchFalso,
      limite: 2,
    });
    expect(lista.ok).toBe(true);
    if (lista.ok) expect(lista.produtos.map((p) => p.id)).toEqual([1, 2, 3]);
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });

  it("401 é erro de token, não lista vazia", async () => {
    const fetchFalso = vi.fn(async () => respostaJson({ error: { message: "expirado" } }, 401));
    const lista = await listarProdutosDoBling({ accessToken: "tok-velho", fetchImpl: fetchFalso });
    expect(lista.ok).toBe(false);
    if (!lista.ok) {
      expect(lista.erroDeToken).toBe(true);
      expect(lista.motivo).toContain("401");
    }
  });
});

describe("sincronização do catálogo com o Bling", () => {
  it("guarda o segredo cifrado no cofre — nunca em claro", async () => {
    await conectar();
    const linha = estado.credenciais[0]!;
    expect(linha.organization_id).toBe(ORG);
    expect(String(linha.client_secret_enc)).toMatch(/^\\x/);
    expect(String(linha.client_secret_enc)).not.toContain("segredo-do-bling");
    expect(await textoDecifrado(linha.client_secret_enc)).toBe("segredo-do-bling");
    expect(await textoDecifrado(linha.access_token_enc)).toBe("token-bom");
    expect(await textoDecifrado(linha.refresh_token_enc)).toBe("refresh-1");
  });

  it("cria no primeiro ciclo, atualiza preço e estoque no segundo sem duplicar", async () => {
    await conectar();

    let precoDoDiesel = 129.9;
    let saldoDoDiesel = 7;
    const fetchFalso = vi.fn(async (url: string) => {
      if (!url.includes("/produtos")) return respostaJson({}, 404);
      return respostaJson({
        data: [
          {
            id: 10,
            codigo: "SKU-10",
            nome: "Pastilha de freio",
            preco: precoDoDiesel,
            descricao: "Jogo dianteiro",
            estoque: { saldoVirtualTotal: saldoDoDiesel },
          },
          {
            id: 11,
            codigo: "SKU-11",
            nome: "Óleo 5W30",
            preco: 39.5,
            estoque: { saldoVirtualTotal: 0 },
          },
        ],
      });
    });

    const primeira = await sincronizarBlingDaOrganizacao(admin, ORG, {
      fetchImpl: fetchFalso,
      agora: AGORA,
    });
    expect(primeira).toMatchObject({ criados: 2, atualizados: 0, erros: 0, vinculados: 0 });
    expect(estado.produtos).toHaveLength(2);

    const diesel = estado.produtos.find((p) => p.id_externo === "bling:10");
    expect(diesel).toMatchObject({
      codigo: "bling:10",
      nome: "Pastilha de freio",
      preco_cents: 12990,
      quantidade: 7,
      controla_estoque: true,
      ativo: true,
      origem: "feed",
    });

    precoDoDiesel = 119.9;
    saldoDoDiesel = 3;
    const segunda = await sincronizarBlingDaOrganizacao(admin, ORG, {
      fetchImpl: fetchFalso,
      agora: AGORA,
    });
    expect(segunda).toMatchObject({ criados: 0, atualizados: 1, inalterados: 1, vinculados: 0 });
    expect(estado.produtos).toHaveLength(2);
    const dieselAtualizado = estado.produtos.find((p) => p.id_externo === "bling:10");
    expect(dieselAtualizado).toMatchObject({ preco_cents: 11990, quantidade: 3 });

    const terceira = await sincronizarBlingDaOrganizacao(admin, ORG, {
      fetchImpl: fetchFalso,
      agora: AGORA,
    });
    expect(terceira).toMatchObject({ criados: 0, atualizados: 0, inalterados: 2 });

    const credencial = estado.credenciais[0]!;
    expect(credencial.status).toBe("conectado");
    expect(credencial.ultimo_erro).toBeNull();
    expect(credencial.ultima_sincronizacao_em).toBeTruthy();
  });

  it("adota produto manual de mesmo SKU em vez de criar um gêmeo", async () => {
    await conectar();
    estado.produtos = [
      {
        id: "manual-1",
        organization_id: ORG,
        codigo: "SKU-20",
        nome: "Kit revisão",
        descricao: null,
        preco_cents: 5000,
        moeda: "BRL",
        fotos: null,
        quantidade: 1,
        controla_estoque: true,
        ativo: true,
        origem: "manual",
        id_externo: null,
      },
    ];
    const fetchFalso = vi.fn(async () =>
      respostaJson({
        data: [
          {
            id: 20,
            codigo: "SKU-20",
            nome: "Kit revisão",
            preco: 55.5,
            estoque: { saldoVirtualTotal: 4 },
          },
        ],
      }),
    );

    const resultado = await sincronizarBlingDaOrganizacao(admin, ORG, {
      fetchImpl: fetchFalso,
      agora: AGORA,
    });

    expect(resultado).toMatchObject({ criados: 0, atualizados: 1, vinculados: 1 });
    expect(estado.produtos).toHaveLength(1);
    expect(estado.produtos[0]).toMatchObject({
      id: "manual-1",
      id_externo: "bling:20",
      preco_cents: 5550,
      quantidade: 4,
    });
  });

  it("não desativa produto do feed na mesma organização", async () => {
    await conectar();
    estado.produtos = [
      {
        id: "feed-1",
        organization_id: ORG,
        codigo: "SKU-FEED-1",
        nome: "Produto do feed",
        descricao: null,
        preco_cents: 1990,
        moeda: "BRL",
        fotos: null,
        quantidade: 3,
        controla_estoque: true,
        ativo: true,
        origem: "feed",
        id_externo: "SKU-FEED-1",
      },
    ];
    const fetchFalso = vi.fn(async () =>
      respostaJson({
        data: [
          {
            id: 10,
            codigo: "SKU-10",
            nome: "Pastilha de freio",
            preco: 129.9,
            estoque: { saldoVirtualTotal: 7 },
          },
        ],
      }),
    );

    const resultado = await sincronizarBlingDaOrganizacao(admin, ORG, {
      fetchImpl: fetchFalso,
      agora: AGORA,
    });

    expect(resultado).toMatchObject({ criados: 1, atualizados: 0, desativados: 0, erros: 0 });
    const produtoDoFeed = estado.produtos.find((p) => p.id === "feed-1");
    expect(produtoDoFeed).toMatchObject({ ativo: true, preco_cents: 1990 });
    expect(estado.produtos.some((p) => p.id_externo === "bling:10")).toBe(true);
  });

  it("token recusado não toca no catálogo e marca token_expirado", async () => {
    await conectar({ accessToken: "token-velho", refreshToken: "refresh-ruim" });
    estado.produtos = [
      {
        id: "existente-1",
        organization_id: ORG,
        codigo: "bling:10",
        nome: "Pastilha",
        descricao: null,
        preco_cents: 12990,
        moeda: "BRL",
        fotos: null,
        quantidade: 7,
        controla_estoque: true,
        ativo: true,
        origem: "feed",
        id_externo: "bling:10",
      },
    ];
    const fetchFalso = vi.fn(async (url: string) => {
      if (url.endsWith("/oauth/token")) {
        return respostaJson(
          { error: { type: "invalid_grant", message: "refresh token inválido" } },
          400,
        );
      }
      if (url.includes("/produtos")) {
        return respostaJson({ error: { type: "unauthorized", message: "token expirado" } }, 401);
      }
      return respostaJson({}, 404);
    });

    const resultado = await sincronizarBlingDaOrganizacao(admin, ORG, {
      fetchImpl: fetchFalso,
      agora: AGORA,
    });

    expect(resultado.criados).toBe(0);
    expect(resultado.atualizados).toBe(0);
    expect(resultado.falhou).toContain("token do Bling");
    expect(estado.produtos).toHaveLength(1);
    expect(estado.produtos[0]).toMatchObject({ preco_cents: 12990, quantidade: 7 });
    expect(estado.escritas.filter((e) => e.tabela === "catalog_products")).toEqual([]);
    const credencial = estado.credenciais[0]!;
    expect(credencial.status).toBe("token_expirado");
    expect(String(credencial.ultimo_erro)).toContain("OAuth do Bling respondeu 400");
  });

  it("token vencido renova, guarda o par rotacionado e usa o token novo na leitura", async () => {
    await conectar({
      accessToken: "token-velho",
      refreshToken: "refresh-1",
      expiraEm: new Date(AGORA.getTime() - 1_000),
    });
    const fetchFalso = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/oauth/token")) {
        const corpo = new URLSearchParams(String(init?.body ?? ""));
        expect(corpo.get("grant_type")).toBe("refresh_token");
        expect(corpo.get("refresh_token")).toBe("refresh-1");
        return respostaJson({
          access_token: "token-novo",
          refresh_token: "refresh-2",
          expires_in: 21600,
        });
      }
      if (url.includes("/produtos")) {
        const cabecalhos = init?.headers as Record<string, string>;
        if (cabecalhos.Authorization !== "Bearer token-novo") {
          return respostaJson({ error: { message: "token antigo" } }, 401);
        }
        return respostaJson({
          data: [
            {
              id: 30,
              codigo: "SKU-30",
              nome: "Correia dentada",
              preco: 20,
              estoque: { saldoVirtualTotal: 2 },
            },
          ],
        });
      }
      return respostaJson({}, 404);
    });

    const resultado = await sincronizarBlingDaOrganizacao(admin, ORG, {
      fetchImpl: fetchFalso,
      agora: AGORA,
    });

    expect(resultado).toMatchObject({ criados: 1, erros: 0 });
    const credencial = estado.credenciais[0]!;
    expect(await textoDecifrado(credencial.access_token_enc)).toBe("token-novo");
    expect(await textoDecifrado(credencial.refresh_token_enc)).toBe("refresh-2");
    expect(credencial.status).toBe("conectado");
  });
});
