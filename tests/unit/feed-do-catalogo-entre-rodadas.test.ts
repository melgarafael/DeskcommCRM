/**
 * O FEED RODA DE NOVO — o que a rodada seguinte faz com o que a anterior gravou
 * (#5604 e #5605).
 *
 * ─── Por que um teste de RODADAS, e não de uma rodada ──────────────────────
 *
 * `lib/catalogo/feed.test.ts` mede o planner com o catálogo escrito à mão. Os
 * dois bugs só aparecem quando o catálogo é o que a rodada ANTERIOR gravou:
 *
 *  - #5604: o banco guarda CAMINHOS do bucket e o feed manda URLs. O planner
 *    comparava um com o outro, e o feed sem mudança nenhuma baixava e trocava
 *    as mesmas fotos a cada sincronização.
 *  - #5605: o item sem quantidade nascia com `controla_estoque = true` e saldo
 *    zero (os defaults da tabela), e a busca do agente o dava como `sem_estoque`.
 *
 * Aqui o planner, o `aplicarPlano` e o downloader são os DE VERDADE; só o
 * banco (o trio `BancoDoFeed`), o bucket, o `fetch` e a guarda de DNS são
 * dublês. O bucket recusa caminho repetido como o Storage faz com
 * `upsert: false`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { type ProdutoDoCatalogo, planejarRodada } from "@/lib/catalogo/feed";
import {
  aplicarPlano,
  type BancoDoFeed,
  type CamposDoUpdate,
  type LinhaDoProduto,
} from "@/lib/catalogo/feed-aplicacao";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
// A guarda anti-SSRF tem teste próprio (url-de-midia-externa.test.ts); aqui
// resolver DNS seria rede.
vi.mock("@/lib/messaging/media/url-de-midia-externa", () => ({
  assertUrlDeMidiaSegura: vi.fn(async () => undefined),
}));
// O salto de rede conecta no endereço conferido e tem teste próprio
// (saida-conecta-no-endereco-conferido.test.ts); aqui ele é o `fetch` do caso.
vi.mock("@/lib/messaging/media/nota-de-voz-por-url", () => ({
  buscarUmSalto: (alvo: string, signal: AbortSignal) => fetch(alvo, { redirect: "manual", signal }),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const URL_A = "https://cdn.revenda.test/fone/frente.jpg";
const URL_B = "https://cdn.revenda.test/fone/lado.jpg";
const URL_C = "https://cdn.revenda.test/fone/caixa.jpg";

/** Assinatura JPEG de verdade — o tipo sai dos bytes. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

type Linha = LinhaDoProduto & { controla_estoque: boolean; quantidade: number };

let linhas: Map<string, Linha>;
let bucket: Map<string, Uint8Array>;
let uploads: string[];
let baixadas: string[];

const banco: BancoDoFeed = {
  async criar(linha) {
    // Os defaults da tabela: `controla_estoque default true`, `quantidade default 0`.
    const enviada: Partial<Linha> = linha;
    linhas.set(linha.id, {
      ...linha,
      controla_estoque: enviada.controla_estoque ?? true,
      quantidade: enviada.quantidade ?? 0,
    } as Linha);
    return null;
  },
  async atualizar(id: string, campos: CamposDoUpdate) {
    const atual = linhas.get(id)!;
    linhas.set(id, { ...atual, ...campos } as Linha);
    return null;
  },
  async desativar(ids) {
    for (const id of ids) linhas.set(id, { ...linhas.get(id)!, ativo: false });
    return null;
  },
};

/** O que `lerProdutosDoFeed` devolveria: a linha como o banco a guarda. */
function existentes(): ProdutoDoCatalogo[] {
  return [...linhas.values()].map((l) => ({
    id: l.id,
    id_externo: l.id_externo,
    nome: l.nome,
    descricao: l.descricao,
    preco_cents: l.preco_cents,
    fotos: l.fotos ?? null,
    quantidade: l.quantidade,
    controla_estoque: l.controla_estoque,
    ativo: l.ativo,
  }));
}

async function rodar(itens: Record<string, unknown>[]) {
  const plano = planejarRodada(itens, { existentes: existentes() });
  expect(plano.recusa).toBeNull();
  expect(plano.errosPorItem).toEqual([]);
  const resultado = await aplicarPlano(banco, plano, {
    orgId: ORG,
    moeda: "BRL",
    t: (texto) => texto,
    requestId: "teste",
  });
  expect(resultado.falhas).toEqual([]);
  return { plano, resultado };
}

function produto(idExterno: string): Linha {
  const linha = [...linhas.values()].find((l) => l.id_externo === idExterno);
  expect(linha).toBeDefined();
  return linha!;
}

beforeEach(() => {
  linhas = new Map();
  bucket = new Map();
  uploads = [];
  baixadas = [];

  vi.mocked(createAdminClient).mockReturnValue({
    storage: {
      from: () => ({
        upload: async (caminho: string, bytes: Uint8Array, opts?: { upsert?: boolean }) => {
          if (bucket.has(caminho) && !opts?.upsert) return { error: { message: "The resource already exists" } };
          bucket.set(caminho, bytes);
          uploads.push(caminho);
          return { error: null };
        },
        remove: async (caminhos: string[]) => {
          for (const c of caminhos) bucket.delete(c);
          return { error: null };
        },
      }),
    },
  } as never);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      baixadas.push(url);
      return new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
    }),
  );
});

const fone = (extra: Record<string, unknown> = {}) => ({
  id: "SKU-1",
  nome: "Fone Bluetooth",
  preco: "199,90",
  quantidade: 3,
  ...extra,
});

describe("#5604 — o feed sem mudança não baixa nem troca as fotos", () => {
  it("o MESMO feed três vezes: baixa uma vez, e as rodadas seguintes não mudam nada", async () => {
    const primeira = await rodar([fone({ fotos: [URL_A, URL_B] })]);
    expect(primeira.resultado.criados).toEqual(["SKU-1"]);
    const fotosDaPrimeira = produto("SKU-1").fotos;
    expect(fotosDaPrimeira).toHaveLength(2);
    expect(baixadas).toEqual([URL_A, URL_B]);

    for (const _ of [2, 3]) {
      const seguinte = await rodar([fone({ fotos: [URL_A, URL_B] })]);
      expect(seguinte.plano.atualizar).toEqual([]);
      expect(seguinte.plano.inalterados).toBe(1);
      expect(seguinte.resultado.atualizados).toEqual([]);
    }

    expect(baixadas).toEqual([URL_A, URL_B]);
    expect(uploads).toHaveLength(2);
    expect(produto("SKU-1").fotos).toEqual(fotosDaPrimeira);
  });

  it("trocar a CAPA (mesmas URLs, outra ordem) reordena os caminhos que já existem, sem baixar", async () => {
    await rodar([fone({ fotos: [URL_A, URL_B] })]);
    const [caminhoA, caminhoB] = produto("SKU-1").fotos!;

    const reordenada = await rodar([fone({ fotos: [URL_B, URL_A] })]);
    expect(reordenada.plano.atualizar[0]!.mudou).toEqual(["fotos"]);
    expect(produto("SKU-1").fotos).toEqual([caminhoB, caminhoA]);
    expect(baixadas).toEqual([URL_A, URL_B]);
  });

  it("foto NOVA no feed: só ela é baixada; a que continua mantém o caminho", async () => {
    await rodar([fone({ fotos: [URL_A] })]);
    const [caminhoA] = produto("SKU-1").fotos!;

    await rodar([fone({ fotos: [URL_A, URL_C] })]);
    const fotos = produto("SKU-1").fotos!;
    expect(fotos[0]).toBe(caminhoA);
    expect(fotos).toHaveLength(2);
    expect(baixadas).toEqual([URL_A, URL_C]);
  });

  it("a foto que saiu e VOLTOU ao feed é guardada de novo sem esbarrar no arquivo antigo", async () => {
    await rodar([fone({ fotos: [URL_A, URL_B] })]);
    await rodar([fone({ fotos: [URL_A] })]);
    await rodar([fone({ fotos: [URL_A, URL_B] })]);

    expect(produto("SKU-1").fotos).toHaveLength(2);
    for (const caminho of produto("SKU-1").fotos!) expect(bucket.has(caminho)).toBe(true);
    // E a rodada seguinte, sem mudança, volta a não fazer nada.
    const quieta = await rodar([fone({ fotos: [URL_A, URL_B] })]);
    expect(quieta.plano.atualizar).toEqual([]);
  });

  it("foto guardada antes deste conserto (nome aleatório) é baixada UMA vez, e daí em diante fica", async () => {
    linhas.set("p-antigo", {
      id: "p-antigo",
      organization_id: ORG,
      codigo: "SKU-1",
      nome: "Fone Bluetooth",
      descricao: null,
      preco_cents: 19_990,
      moeda: "BRL",
      origem: "feed",
      id_externo: "SKU-1",
      ativo: true,
      fotos: [`${ORG}/p-antigo/0b6f7d1e-2a4c-4f8e-9d3b-5c7a1e2f4d6b.jpg`],
      quantidade: 3,
      controla_estoque: true,
    });

    const migra = await rodar([fone({ fotos: [URL_A] })]);
    expect(migra.resultado.atualizados).toEqual(["SKU-1"]);
    const quieta = await rodar([fone({ fotos: [URL_A] })]);
    expect(quieta.plano.atualizar).toEqual([]);
    expect(baixadas).toEqual([URL_A]);
  });
});

describe("#5605 — quantidade AUSENTE no feed não vira 'sem estoque'", () => {
  it("cria sem quantidade sem controlar estoque; zero explícito e positivo controlam", async () => {
    await rodar([
      { id: "NO-QTY", nome: "Adaptador Nimbus", preco: 10 },
      { id: "ZERO-QTY", nome: "Monitor Terra", preco: 20, quantidade: 0 },
      { id: "POSITIVE-QTY", nome: "Teclado Mira", preco: 30, quantidade: 1 },
    ]);

    expect([produto("NO-QTY").controla_estoque, produto("NO-QTY").quantidade]).toEqual([false, 0]);
    expect([produto("ZERO-QTY").controla_estoque, produto("ZERO-QTY").quantidade]).toEqual([true, 0]);
    expect([produto("POSITIVE-QTY").controla_estoque, produto("POSITIVE-QTY").quantidade]).toEqual([true, 1]);
  });

  it("quando o feed PASSA a mandar quantidade (mesmo zero), o estoque passa a ser controlado", async () => {
    await rodar([{ id: "NO-QTY", nome: "Adaptador Nimbus", preco: 10 }]);
    expect(produto("NO-QTY").controla_estoque).toBe(false);

    const comZero = await rodar([{ id: "NO-QTY", nome: "Adaptador Nimbus", preco: 10, quantidade: 0 }]);
    expect(comZero.resultado.atualizados).toEqual(["NO-QTY"]);
    expect([produto("NO-QTY").controla_estoque, produto("NO-QTY").quantidade]).toEqual([true, 0]);

    const igual = await rodar([{ id: "NO-QTY", nome: "Adaptador Nimbus", preco: 10, quantidade: 0 }]);
    expect(igual.plano.atualizar).toEqual([]);
  });

  it("rodada sem quantidade não mexe no estoque que já existe", async () => {
    await rodar([{ id: "SKU-7", nome: "Cabo", preco: 5, quantidade: 7 }]);
    const semQuantidade = await rodar([{ id: "SKU-7", nome: "Cabo", preco: 5 }]);
    expect(semQuantidade.plano.atualizar).toEqual([]);
    expect([produto("SKU-7").controla_estoque, produto("SKU-7").quantidade]).toEqual([true, 7]);
  });
});
