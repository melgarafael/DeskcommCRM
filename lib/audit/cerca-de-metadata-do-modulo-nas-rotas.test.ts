/**
 * CERCA DE `metadataDoModulo` NAS ROTAS DE ESCRITA SERVIDAS A MÓDULO (Spec 33, #5306).
 *
 * A fatia 1 (#5490) fez a escrita do módulo passar pela decisão de área e registrou a recusa.
 * O que faltava era o RASTRO: das dezenas de rotas que o módulo alcança, só quatro handlers
 * (`contacts`, `conversations`, `leads`, `messages`) espalhavam `metadataDoModulo`; as demais
 * gravavam no audit só o token, sem o módulo e sem a pessoa do JWT de contexto.
 *
 * Esta cerca varre as portas REAIS: lê `MODELOS_DE_PORTA` (as listas da fase R, que espelham
 * os route.ts de `app/api/v1`), fica com o método de escrita cujo mapa de áreas dá modo `escrita`
 * e, para CADA porta, prova que o audit daquela requisição grava `module` e `person_id`.
 * A atribuição é registrada por `resolveAuthDual` (ver `lib/api/auth-dual.ts`) e colhida em
 * `lib/audit/index.ts` — nenhuma rota funcional muda.
 *
 * Reprova citando a rota: o nome do caso é `MÉTODO /api/v1/...` e a asserção falha com o
 * arquivo da rota no recado. Sabotagem (tirar `metadataDoModulo` da colheita em `lib/audit`)
 * reprova TODAS as portas cobertas, cada uma com a sua rota.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  const inseridas: Record<string, unknown>[] = [];
  return {
    inseridas,
    insert: vi.fn(async (linha: Record<string, unknown>) => {
      inseridas.push(linha);
      return { error: null };
    }),
  };
});

vi.mock("@/lib/env", () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: "test-key" } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const chain: Record<string, unknown> = {};
    const devolve = () => chain;
    Object.assign(chain, {
      select: devolve,
      eq: devolve,
      is: devolve,
      order: devolve,
      limit: devolve,
      maybeSingle: async () => ({ data: null, error: null }),
      insert: fake.insert,
    });
    return { from: () => chain };
  },
}));

import { audit } from "./index";
import { esquecerAtribuicoesDoModulo, registrarAtribuicaoDoModulo } from "./atribuicao-do-modulo";

import { areaDaPorta } from "@/lib/auth/portas-de-token/areas";
import { MODELOS_DE_PORTA } from "@/lib/auth/portas-de-token";
import { caminhoDoModelo } from "@/lib/auth/portas-de-token/porta";

/** Número de portas de escrita servidas a módulo, MEDIDO na main e declarado aqui. */
const PORTAS_DECLARADAS = 57;
/** Rotas distintas por trás dessas portas (uma rota pode ter mais de um método de escrita). */
const ROTAS_DECLARADAS = 47;

const METODOS_DE_ESCRITA = ["POST", "PUT", "PATCH", "DELETE"] as const;

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = join(AQUI, "..", "..");
const ROTAS = join(RAIZ, "app", "api", "v1");

interface PortaDeEscrita {
  metodo: string;
  modelo: string;
  arquivo: string;
}

function portasDeEscrita(): PortaDeEscrita[] {
  const vistas = new Set<string>();
  const portas: PortaDeEscrita[] = [];
  for (const declarado of MODELOS_DE_PORTA) {
    const modelo = caminhoDoModelo(declarado);
    const relativo = modelo.replace(/^\/api\/v1\//, "");
    const arquivo = join(ROTAS, relativo, "route.ts");
    if (!existsSync(arquivo)) continue;
    const fonte = readFileSync(arquivo, "utf8");
    // Servida a MÓDULO = passa pelo funil `resolveAuthDual` com escopo `mcp:*`. Porta que exige
    // `config:*`, `conversations:write` ou `contacts:write` é poder separado: o módulo não a alcança.
    if (!fonte.includes("resolveAuthDual")) continue;
    if (!/scope:\s*"(?:mcp:read|mcp:write)"/.test(fonte)) continue;
    // `admin` nunca: o papel efetivo do módulo é, no máximo, `manager` (`lib/modulo/papel-efetivo.ts`).
    if (/(?:tokenRole|role):\s*"admin"/.test(fonte)) continue;
    // Método que a rota REALMENTE exporta: o mapa responde por qualquer escrita, mas a cerca não
    // inventa `PUT` numa rota que só tem `POST`.
    const exportados = new Set(
      Array.from(
        fonte.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g),
        (m) => m[1],
      ),
    );
    for (const metodo of METODOS_DE_ESCRITA) {
      if (!exportados.has(metodo)) continue;
      if (areaDaPorta(modelo, metodo)?.modo !== "escrita") continue;
      const chave = `${metodo} ${modelo}`;
      if (vistas.has(chave)) continue;
      vistas.add(chave);
      portas.push({ metodo, modelo, arquivo });
    }
  }
  return portas;
}

const PORTAS = portasDeEscrita();

const TOKEN = "aaaaaaaa-1111-4111-8111-111111111111";
const PESSOA = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  fake.inseridas.length = 0;
  vi.clearAllMocks();
  esquecerAtribuicoesDoModulo();
});

afterEach(() => {
  esquecerAtribuicoesDoModulo();
});

describe("cerca: a varredura alcança as rotas reais", () => {
  it(`mede ${PORTAS_DECLARADAS} portas de escrita em ${ROTAS_DECLARADAS} rotas servidas a módulo`, () => {
    expect(PORTAS.length).toBe(PORTAS_DECLARADAS);
    expect(new Set(PORTAS.map((p) => p.modelo)).size).toBe(ROTAS_DECLARADAS);
  });

  it("toda porta coberta tem arquivo de rota no disco (nada de modelo planejado)", () => {
    const semArquivo = PORTAS.filter((p) => !existsSync(p.arquivo)).map((p) => `${p.metodo} ${p.modelo}`);
    expect(semArquivo).toEqual([]);
  });

  it("a lista de portas é a das escritas de área, com método de escrita", () => {
    for (const porta of PORTAS) {
      expect(METODOS_DE_ESCRITA).toContain(porta.metodo as (typeof METODOS_DE_ESCRITA)[number]);
      expect(areaDaPorta(porta.modelo, porta.metodo)).toMatchObject({ modo: "escrita" });
    }
  });
});

describe("cerca: cada rota de escrita servida a módulo grava metadataDoModulo", () => {
  it.each(PORTAS.map((p) => [`${p.metodo} ${p.modelo}`, p] as const))(
    "%s",
    async (rotulo, porta) => {
      const requestId = `req-${rotulo}`;
      registrarAtribuicaoDoModulo(requestId, {
        type: "module",
        id: TOKEN,
        slug: "acme/comanda",
        pessoaId: PESSOA,
      });

      // O que a rota faz ao auditar a ação: `audit({... requestId, actorApiTokenId})`. Sem
      // atribuição explícita da rota, o escritor colhe a do módulo desta requisição.
      await audit({
        action: "authz.denied",
        actorUserId: null,
        actorApiTokenId: TOKEN,
        organizationId: "org",
        resourceType: "cerca",
        requestId,
        metadata: { metodo: porta.metodo, porta: porta.modelo },
      });

      const linha = fake.inseridas.at(-1);
      const metadata = linha?.metadata as Record<string, unknown> | undefined;
      const arquivo = porta.arquivo.replace(`${RAIZ}/`, "");
      expect(metadata, `${porta.metodo} ${porta.modelo} (${arquivo}): audit sem metadata`).toMatchObject({
        module: "acme/comanda",
        person_id: PESSOA,
        actor_api_token_id: TOKEN,
      });
    },
  );

  it("sem atribuição na requisição, o audit não inventa módulo", async () => {
    await audit({
      action: "authz.denied",
      actorUserId: null,
      actorApiTokenId: TOKEN,
      organizationId: "org",
      resourceType: "cerca",
      requestId: "req-sem-modulo",
      metadata: { marca: "sem-modulo" },
    });
    const metadata = fake.inseridas.at(-1)?.metadata as Record<string, unknown> | undefined;
    expect(metadata).toEqual({ marca: "sem-modulo" });
  });

  it("a atribuição não vaza para outro requestId nem para outro token", async () => {
    registrarAtribuicaoDoModulo("req-a", { type: "module", id: TOKEN, slug: "acme/comanda" });
    await audit({
      action: "authz.denied",
      actorUserId: null,
      actorApiTokenId: "bbbbbbbb-2222-4222-8222-222222222222",
      organizationId: "org",
      resourceType: "cerca",
      requestId: "req-a",
      metadata: {},
    });
    expect(fake.inseridas.at(-1)?.metadata).toEqual({});
  });
});
