/**
 * CERCA DE `metadataDoModulo` NAS ROTAS DE ESCRITA SERVIDAS A MÓDULO (Spec 33, #5306).
 *
 * A fatia 1 (#5490) fez a escrita do módulo passar pela decisão de área e registrou a recusa.
 * O que faltava era o RASTRO: das dezenas de rotas que o módulo alcança, só quatro handlers
 * (`contacts`, `conversations`, `leads`, `messages`) espalhavam `metadataDoModulo`; as demais
 * gravavam no audit só o token, sem o módulo e sem a pessoa do JWT de contexto.
 *
 * Esta cerca OLHA A ROTA. A varredura sai de `MODELOS_DE_PORTA` (as listas da fase R, que
 * espelham os route.ts de `app/api/v1`), fica com o método de escrita cujo mapa de áreas dá modo
 * `escrita` e, para CADA rota, lê o fonte e prova a ligação que só existe dentro dela:
 *
 *  1. toda chamada a `resolveAuthDual` entrega o MESMO identificador de requisição — o
 *     `requestId` declarado na rota, nunca uma expressão nova (`randomUUID()`, `requestIdOf(...)`);
 *  2. todo `audit(...)` da rota leva esse mesmo identificador (o oposto da sabotagem: rota que
 *     audita com outro id continua sem a atribuição e antes passava despercebida);
 *  3. nenhum trecho da rota fabrica um `requestId` novo (`requestId: algo(...)`) — é assim que a
 *     atribuição registrada na autenticação deixa de ser encontrada pelo escritor de audit.
 *
 * Rota que delega o `audit(...)` a um `_handler.ts` ou a um módulo de `lib/` é seguida pelos
 * imports até esse módulo, e cada `audit(...)` dele tem de levar o `requestId` que recebeu
 * (caso por módulo; sabotagem medida: `requestId: undefined` reprova o caso daquele módulo).
 *
 * A cadeia completa fica: a rota usa o mesmo `requestId` nas duas pontas (aqui, caso por rota),
 * `resolveAuthDual` registra a atribuição na escrita de módulo aprovada
 * (`lib/api/auth-dual-modulo.test.ts`) e o escritor de audit a colhe pela requisição (os quatro
 * casos dinâmicos do último bloco). Cada elo reprova sozinho.
 *
 * Reprova citando a rota e o arquivo: o nome do caso é `MÉTODO /api/v1/...` e o recado da
 * asserção nomeia o `route.ts`. Sabotagem medida: trocar `requestId,` por `requestId: randomUUID(),`
 * na chamada de `resolveAuthDual` de uma rota reprova o caso DAQUELA rota.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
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

interface RotaCoberta {
  modelo: string;
  metodos: string[];
  arquivo: string;
}

/** Uma entrada por ROTA (não por porta): a checagem é do fonte, e o fonte é o mesmo. */
const ROTAS_COBERTAS: RotaCoberta[] = (() => {
  const porModelo = new Map<string, RotaCoberta>();
  for (const porta of PORTAS) {
    const atual = porModelo.get(porta.modelo);
    if (atual) {
      atual.metodos.push(porta.metodo);
      continue;
    }
    porModelo.set(porta.modelo, {
      modelo: porta.modelo,
      metodos: [porta.metodo],
      arquivo: porta.arquivo,
    });
  }
  return [...porModelo.values()].sort((a, b) => a.modelo.localeCompare(b.modelo));
})();

/**
 * Comentários fora: `audit()` aparece em prosa em algumas rotas ("Sem `audit()` próprio aqui"), e
 * a cerca mede código. Strings e template literals ficam intactos (um `//` dentro deles não é
 * comentário).
 */
function semComentarios(fonte: string): string {
  let saida = "";
  let i = 0;
  while (i < fonte.length) {
    const c = fonte[i];
    if (c === "/" && fonte[i + 1] === "/") {
      const fim = fonte.indexOf("\n", i);
      i = fim < 0 ? fonte.length : fim;
      continue;
    }
    if (c === "/" && fonte[i + 1] === "*") {
      const fim = fonte.indexOf("*/", i + 2);
      i = fim < 0 ? fonte.length : fim + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const aspas = c;
      saida += c;
      i += 1;
      while (i < fonte.length) {
        if (fonte[i] === "\\") {
          saida += fonte.slice(i, i + 2);
          i += 2;
          continue;
        }
        saida += fonte[i];
        if (fonte[i] === aspas) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    saida += c;
    i += 1;
  }
  return saida;
}

/** O texto de cada chamada `nome(...)`, com os parênteses balanceados. */
function chamadas(fonte: string, nome: string): string[] {
  const texto: string[] = [];
  const alvo = new RegExp(`(?<![\\w.])${nome}\\s*\\(`, "g");
  for (const achado of fonte.matchAll(alvo)) {
    const abre = (achado.index ?? 0) + achado[0].length - 1;
    let profundidade = 0;
    for (let i = abre; i < fonte.length; i += 1) {
      if (fonte[i] === "(") profundidade += 1;
      else if (fonte[i] === ")") {
        profundidade -= 1;
        if (profundidade === 0) {
          texto.push(fonte.slice(abre, i + 1));
          break;
        }
      }
    }
  }
  return texto;
}

/**
 * A expressão entregue como `requestId` numa chamada: `requestId,` (atalho) devolve o próprio
 * nome, `requestId: <expr>` devolve `<expr>`, e ausência devolve `null`.
 */
function expressaoDoRequestId(trecho: string): string | null {
  const nomeado = /\brequestId\s*:\s*([^,\n}]+)/.exec(trecho);
  if (nomeado) return nomeado[1]!.trim();
  if (/\brequestId\b\s*[,}\n]/.test(trecho)) return "requestId";
  return null;
}

const IDENTIFICADOR = /^[A-Za-z_$][\w$]*$/;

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

describe("cerca: cada rota entrega a resolveAuthDual o MESMO requestId que usa no seu audit", () => {
  it.each(ROTAS_COBERTAS.map((rota) => [`${rota.metodos.join(" / ")} ${rota.modelo}`, rota] as const))(
    "%s",
    (_rotulo, rota) => {
      const fonte = semComentarios(readFileSync(rota.arquivo, "utf8"));
      const onde = `${rota.arquivo.replace(`${RAIZ}/`, "")}`;

      // 1. A autenticação recebe o requestId da requisição. Expressão nova aqui (a sabotagem
      //    clássica, `requestId: randomUUID()`) registra a atribuição num id que nenhum audit da
      //    rota usa, e a escrita volta a ir sem módulo e sem pessoa.
      const resolvidas = chamadas(fonte, "resolveAuthDual");
      expect(resolvidas.length, `${rota.modelo}: não chama resolveAuthDual (${onde})`).toBeGreaterThan(0);
      const expressoes = [
        ...new Set(
          resolvidas.map(expressaoDoRequestId).filter((valor): valor is string => valor !== null),
        ),
      ];
      expect(expressoes, `${rota.modelo}: chamadas a resolveAuthDual sem requestId (${onde})`).toHaveLength(1);
      const requestId = expressoes[0]!;
      expect(
        requestId,
        `${rota.modelo}: resolveAuthDual recebe "${requestId}" — o identificador da requisição é o ` +
          `declarado na rota; uma expressão nova aqui desliga a atribuição do módulo no audit (${onde})`,
      ).toMatch(IDENTIFICADOR);
      expect(fonte, `${rota.modelo}: "${requestId}" não é declarado na rota (${onde})`).toMatch(
        new RegExp(`(?:const|let)\\s+${requestId}\\s*=`),
      );

      // 2. Todo `audit()` da rota leva ESSE identificador: auditar com outro id (ou sem) é a rota
      //    que continua sem módulo e antes passava despercebida.
      for (const chamada of chamadas(fonte, "audit")) {
        expect(
          expressaoDoRequestId(chamada),
          `${rota.modelo}: audit() sem o requestId da rota — a atribuição do módulo não é colhida (${onde})`,
        ).toBe(requestId);
      }

      // 3. Ninguém fabrica um requestId novo dentro da rota: `requestId: algo(...)` é sempre um
      //    segundo id, e a partir dele a colheita por requisição para de casar.
      const fabricados = Array.from(fonte.matchAll(/\brequestId\s*:\s*([^,\n}]+)/g))
        .map((m) => m[1]!.trim())
        .filter((valor) => valor.includes("("));
      expect(fabricados, `${rota.modelo}: fabrica requestId novo em vez de usar o da requisição (${onde})`).toEqual(
        [],
      );
    },
  );
});

/**
 * Uma rota coberta nem sempre audita no próprio `route.ts`: muitas delegam a escrita (e o
 * `audit(...)`) a um `_handler.ts` ou a um módulo de `lib/`. Ali o `requestId` chega por parâmetro
 * (`ctx.requestId`, `entrada.requestId`…), e a checagem por rota não o enxerga. Esta parte segue
 * os imports DE VALOR de cada rota coberta, transitivamente, dentro de `app/` e `lib/`, até todo
 * módulo que importa `audit` de `@/lib/audit`, e exige de cada `audit(...)` encontrado um
 * `requestId` que venha de fora: um caminho de propriedade (`ctx.requestId`), nunca ausente,
 * `undefined`, `null` ou fabricado (`algo(...)`).
 */
function arquivoDoImport(de: string, especificador: string): string | null {
  let base: string;
  if (especificador.startsWith("@/")) base = join(RAIZ, especificador.slice(2));
  else if (especificador.startsWith(".")) base = join(dirname(de), especificador);
  else return null;
  for (const candidato of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidato) && statSync(candidato).isFile()) return candidato;
  }
  return null;
}

function importsDeValor(arquivo: string): string[] {
  const fonte = semComentarios(readFileSync(arquivo, "utf8"));
  const alvos: string[] = [];
  for (const m of fonte.matchAll(/(?:^|[;\n])\s*(import|export)\s+(type\s+)?[^;]*?\sfrom\s+["']([^"']+)["']/g)) {
    if (m[2]) continue;
    const alvo = arquivoDoImport(arquivo, m[3]!);
    if (!alvo) continue;
    const relativo = alvo.replace(`${RAIZ}/`, "");
    if (!/^(?:app|lib)\//.test(relativo) || /\.test\.tsx?$/.test(relativo)) continue;
    alvos.push(alvo);
  }
  return alvos;
}

const ESCRITOR_DE_AUDIT = /import\s*\{[^}]*\baudit\b[^}]*\}\s*from\s*["']@\/lib\/audit["']/;

/**
 * Módulos alcançados cujo `audit(...)` NÃO é o da escrita da rota — e por isso não levam o
 * `requestId` dela. Cada entrada diz por quê; a lista só encolhe (uma entrada que deixou de ser
 * alcançada reprova abaixo).
 */
const AUDIT_QUE_NAO_E_DA_ESCRITA: Record<string, string> = {
  // Revoga no terceiro a credencial MCP de um contato que foi encerrado, anonimizado ou excluído.
  // É efeito da rodada do cron `mcp-oauth-revogacao` e da exclusão, sem ator: não grava quem
  // escreveu, então não há atribuição de módulo a colher.
  "lib/mcp/servidor-externo/do-agente/revogacao.ts":
    "revogação de credencial de terceiro, efeito sem ator (cron mcp-oauth-revogacao e exclusão do contato)",
};

/**
 * Módulos com `audit(...)` alcançados pelas rotas cobertas, MEDIDO e declarado aqui.
 * 15 desde o #6064 (#1506 F3): `lib/leads/contatos-relacionados.ts` passou a auditar o vínculo
 * de pessoa no lugar da rota `leads/[id]/contatos-relacionados`, com o `requestId` dela.
 * 16 com o A33: `lib/crm-b2b/pessoa-vazia.ts` audita `people.deleted` (pessoa que ficou sem contato),
 * com o `requestId` da exclusão do contato.
 */
const MODULOS_DECLARADOS = 16;

const MODULOS_QUE_AUDITAM: string[] = (() => {
  const cobertas = new Set(ROTAS_COBERTAS.map((rota) => rota.arquivo));
  const vistos = new Set<string>();
  const fila = [...cobertas];
  while (fila.length > 0) {
    const arquivo = fila.pop()!;
    if (vistos.has(arquivo)) continue;
    vistos.add(arquivo);
    for (const alvo of importsDeValor(arquivo)) if (!vistos.has(alvo)) fila.push(alvo);
  }
  return [...vistos]
    .filter((arquivo) => !cobertas.has(arquivo))
    .filter((arquivo) => ESCRITOR_DE_AUDIT.test(readFileSync(arquivo, "utf8")))
    .map((arquivo) => arquivo.replace(`${RAIZ}/`, ""))
    .sort();
})();

/** `audit(` e `deps.audit(`: o nome da função, solto ou como membro. */
function chamadasDeAudit(fonte: string): string[] {
  const texto: string[] = [];
  for (const achado of fonte.matchAll(/(?<![\w$])(?:[\w$]+\.)*audit\s*\(/g)) {
    const abre = (achado.index ?? 0) + achado[0].length - 1;
    let profundidade = 0;
    for (let i = abre; i < fonte.length; i += 1) {
      if (fonte[i] === "(") profundidade += 1;
      else if (fonte[i] === ")") {
        profundidade -= 1;
        if (profundidade === 0) {
          texto.push(fonte.slice(abre, i + 1));
          break;
        }
      }
    }
  }
  return texto;
}

const REQUEST_ID_DE_FORA = /^[A-Za-z_$][\w$]*(?:\??\.[\w$]+)*(?:\s*\?\?\s*null)?$/;

describe("cerca: o audit dos módulos que as rotas chamam leva o requestId da requisição", () => {
  it(`a varredura de imports alcança ${MODULOS_DECLARADOS} módulos que auditam`, () => {
    expect(MODULOS_QUE_AUDITAM.length, MODULOS_QUE_AUDITAM.join(" | ")).toBe(MODULOS_DECLARADOS);
  });

  it("toda exceção declarada ainda é alcançada (a lista só encolhe)", () => {
    expect(Object.keys(AUDIT_QUE_NAO_E_DA_ESCRITA).filter((m) => !MODULOS_QUE_AUDITAM.includes(m))).toEqual([]);
  });

  it.each(MODULOS_QUE_AUDITAM.filter((m) => !(m in AUDIT_QUE_NAO_E_DA_ESCRITA)).map((m) => [m] as const))(
    "%s",
    (modulo) => {
      const fonte = semComentarios(readFileSync(join(RAIZ, modulo), "utf8"));
      const auditorias = chamadasDeAudit(fonte);
      // Importa `audit` e nenhuma chamada casou: o módulo a chama por outro nome e a cerca ficou cega.
      expect(auditorias.length, `${modulo}: importa audit, mas a cerca não achou a chamada`).toBeGreaterThan(0);
      for (const chamada of auditorias) {
        const expressao = expressaoDoRequestId(chamada);
        expect(
          expressao !== null && expressao !== "undefined" && expressao !== "null" && REQUEST_ID_DE_FORA.test(expressao),
          `${modulo}: audit() com requestId "${expressao}" — sem o requestId da requisição, a atribuição ` +
            `do módulo não é colhida`,
        ).toBe(true);
      }
    },
  );
});

describe("cerca: o escritor de audit colhe a atribuição da requisição", () => {
  it("a atribuição da requisição entra na metadata do audit (módulo, pessoa e token)", async () => {
    registrarAtribuicaoDoModulo("req-colheita", {
      type: "module",
      id: TOKEN,
      slug: "acme/comanda",
      pessoaId: PESSOA,
    });

    // O que a rota faz ao auditar a ação: `audit({... requestId, actorApiTokenId})`. Sem metadata
    // explícita de módulo, o escritor colhe a da requisição.
    await audit({
      action: "contact.updated",
      actorUserId: null,
      actorApiTokenId: TOKEN,
      organizationId: "org",
      resourceType: "contact",
      requestId: "req-colheita",
      metadata: { campo: "telefone" },
    });

    expect(fake.inseridas.at(-1)?.metadata).toMatchObject({
      module: "acme/comanda",
      person_id: PESSOA,
      actor_api_token_id: TOKEN,
      campo: "telefone",
    });
  });

  it("sem atribuição na requisição, o audit não inventa módulo", async () => {
    await audit({
      action: "contact.updated",
      actorUserId: null,
      actorApiTokenId: TOKEN,
      organizationId: "org",
      resourceType: "contact",
      requestId: "req-sem-modulo",
      metadata: { marca: "sem-modulo" },
    });
    expect(fake.inseridas.at(-1)?.metadata).toEqual({ marca: "sem-modulo" });
  });

  it("a atribuição não vaza para outro requestId", async () => {
    registrarAtribuicaoDoModulo("req-da-escrita", {
      type: "module",
      id: TOKEN,
      slug: "acme/comanda",
      pessoaId: PESSOA,
    });
    await audit({
      action: "contact.updated",
      actorUserId: null,
      actorApiTokenId: TOKEN,
      organizationId: "org",
      resourceType: "contact",
      requestId: "req-de-outra",
      metadata: {},
    });
    expect(fake.inseridas.at(-1)?.metadata).toEqual({});
  });

  it("a atribuição não serve a audit de pessoa autenticada sem token", async () => {
    registrarAtribuicaoDoModulo("req-mesma", { type: "module", id: TOKEN, slug: "acme/comanda", pessoaId: PESSOA });
    await audit({
      action: "contact.updated",
      actorUserId: PESSOA,
      actorApiTokenId: null,
      organizationId: "org",
      resourceType: "contact",
      requestId: "req-mesma",
      metadata: {},
    });
    expect(fake.inseridas.at(-1)?.metadata).toEqual({});
  });

  it("a atribuição não serve a outro token", async () => {
    registrarAtribuicaoDoModulo("req-a", { type: "module", id: TOKEN, slug: "acme/comanda" });
    await audit({
      action: "contact.updated",
      actorUserId: null,
      actorApiTokenId: "bbbbbbbb-2222-4222-8222-222222222222",
      organizationId: "org",
      resourceType: "contact",
      requestId: "req-a",
      metadata: {},
    });
    expect(fake.inseridas.at(-1)?.metadata).toEqual({});
  });
});
