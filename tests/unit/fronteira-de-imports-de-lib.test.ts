/**
 * FRONTEIRA DE IMPORTS ENTRE PASTAS DE `lib/` — O NÚCLEO NÃO IMPORTA MÓDULO OPCIONAL.
 *
 * ─── A regra escrita ───────────────────────────────────────────────────────────────────────────
 *
 * `lib/` é dividido em três coisas, pelo NOME da pasta de primeiro nível:
 *
 *   - pasta de MÓDULO OPCIONAL: o nome é o de um módulo de `MODULOS_OPCIONAIS`
 *     (`lib/instalacao/modulos.ts`), com `_` trocado por `-` (ex.: `cold_call` → `cold-call`);
 *   - pasta de NÚCLEO: qualquer outra pasta de primeiro nível de `lib/`;
 *   - arquivo solto na raiz de `lib/`: fora desta medida (não é pasta).
 *
 * A direção permitida:
 *
 *   - módulo opcional → núcleo: PERMITIDO (módulo pode depender do núcleo);
 *   - núcleo → módulo opcional: PROIBIDO, exceto pelas exceções declaradas abaixo;
 *   - módulo opcional → outro módulo opcional: não é vigiado nesta fatia (hoje há 1:
 *     `crm-b2b` → `cobranca`).
 *
 * O motivo de a direção ser essa está na spec 30 (`docs/specs/30-spec-prospeccao-importar-planilha.md`,
 * linha 85): o módulo pode estar desligado ou nem instalado; o núcleo que importa de dentro
 * dele passa a depender de código de algo que pode não estar lá.
 *
 * ─── O que este invariante mede ────────────────────────────────────────────────────────────────
 *
 * Varre `lib/**` (arquivos `.ts`/`.tsx`, SEM testes, `.d.ts`, `__tests__` e `__mocks__`) com o
 * parser do TypeScript do próprio repositório e lê SOMENTE imports que carregam VALOR em
 * execução: `import` (menos `import type` e `import { type X }`), `export ... from` (menos
 * `export type`) e `import()` dinâmico com especificador literal. Import de tipo não cruza
 * fronteira em runtime e não conta.
 *
 * A regex NÃO é usada: `import` escrito em comentário (ex.: cabeçalho desta pasta) e
 * `import type` são distinguidos pelo parser, como a medição do autor da issue (#6376) fez.
 *
 * ─── O baseline é o congelamento de HOJE, e só pode ENCOLHER ───────────────────────────────────
 *
 * `EXCECOES` lista as relações `arquivo → pasta de módulo opcional` que já existem na main.
 * O teste reprova em dois sentidos:
 *
 *   1. import novo do núcleo para uma pasta de módulo opcional que não esteja em `EXCECOES`
 *      → vermelho ("o núcleo cruzou a fronteira");
 *   2. entrada de `EXCECOES` que não existe mais em `lib/` → vermelho ("exceção sobrando; remova
 *      a linha ao limpar o arquivo") — a lista é catraca e não guarda exceção morta.
 *
 * A exceção é por ARQUIVO × PASTA do módulo (o mesmo recorte da medição da issue: 37 arquivos
 * em 11 pastas). Um import de um caminho novo dentro da MESMA pasta do módulo, no MESMO arquivo
 * já exceptuado, não é acusado nesta fatia; endurecer para arquivo × especificador é ampliação
 * declarada na issue, não desta fatia. As exceções e os motivos moram em
 * `docs/architecture/fronteira-de-imports-de-lib.md` — os dois têm de mudar juntos.
 *
 * Nada de `lib/` é movido ou consertado aqui: esta fatia só escreve a regra e congela o passivo.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const RAIZ = join(__dirname, "..", "..");
const LIB = join(RAIZ, "lib");
const ESTE_TESTE = relative(RAIZ, __filename).split(sep).join("/");
const DOC = "docs/architecture/fronteira-de-imports-de-lib.md";

/** O que fazer quando o vermelho vem — para quem leva a falha não precisar abrir este arquivo. */
const SE_CRUZOU = [
  "O núcleo de lib/ passou a importar pasta de módulo opcional (relações listadas abaixo, arquivo -> pasta).",
  "Duas saídas:",
  "  1. mova o código usado para uma pasta de núcleo e importe de lá;",
  `  2. se a dependência é intencional, declare a exceção com motivo, no mesmo PR: a linha em EXCECOES de ${ESTE_TESTE}`,
  `     E a linha com o motivo na tabela de ${DOC}.`,
  "     Se a pasta de origem é código de um módulo opcional com outro nome (ex.: lib/pagamentos = módulo",
  "     link_de_pagamento), a relação é módulo -> módulo: declare a exceção com esse motivo, sem mover código.",
  "",
].join("\n");
const SE_SOBROU = [
  "Estas exceções não existem mais em lib/ (o import saiu — ótimo).",
  `Apague a linha de EXCECOES em ${ESTE_TESTE} e a linha correspondente da tabela de ${DOC}.`,
  "",
].join("\n");

/** Uma relação congelada: `arquivo` (relativo à raiz, com `lib/`) → `pasta` do módulo. */
type Excecao = `${string} -> ${string}`;

/**
 * O congelamento das violações de 17/12/2026 no head base (013ff7f576).
 * Os motivos de cada linha estão em `docs/architecture/fronteira-de-imports-de-lib.md`.
 * Ao limpar um arquivo (mover o utilitário para o núcleo, trocar o import), APAGUE a linha:
 * exceção que sobra derruba o teste.
 */
const EXCECOES: readonly Excecao[] = [
  "lib/agenda/consulta.ts -> amigo",
  "lib/agent-engine/agent/estadia-do-contato.ts -> hotelaria",
  "lib/agent-engine/agent/feriado-nacional.ts -> propostas",
  "lib/agent-engine/agent/org-memory.ts -> propostas",
  "lib/assistente-gerencial/catalogo/agenda-clinica.ts -> amigo",
  "lib/assistente-gerencial/catalogo/agenda-clinica.ts -> feegow",
  "lib/assistente-gerencial/catalogo/alteracao-amigo.ts -> amigo",
  "lib/assistente-gerencial/catalogo/cadastro-comercial.ts -> crm-b2b",
  "lib/assistente-gerencial/catalogo/configuracao-de-ia.ts -> propostas",
  "lib/assistente-gerencial/catalogo/leituras-da-clinica.ts -> amigo",
  "lib/assistente-gerencial/catalogo/leituras-da-clinica.ts -> feegow",
  "lib/assistente-gerencial/catalogo/modelo-da-proposta.ts -> propostas",
  "lib/assistente-gerencial/catalogo/modulos-do-operador.ts -> hotelaria",
  "lib/assistente-gerencial/catalogo/paciente-da-clinica.ts -> amigo",
  "lib/assistente-gerencial/catalogo/reserva-clinica.ts -> amigo",
  "lib/assistente-gerencial/catalogo/reserva-clinica.ts -> feegow",
  "lib/assistente-gerencial/empresa/alertas-e-modelos.ts -> propostas",
  "lib/assistente-gerencial/empresa/cadencia.ts -> cadencias",
  "lib/assistente-gerencial/empresa/lojas.ts -> loja-integrada",
  "lib/assistente-gerencial/empresa/lojas.ts -> yampi",
  "lib/assistente-gerencial/empresa/lotes.ts -> crm-b2b",
  "lib/assistente-gerencial/empresa/operacoes.ts -> crm-b2b",
  "lib/assistente-gerencial/empresa/operacoes.ts -> propostas",
  "lib/assistente-gerencial/empresa/paineis.ts -> cobranca",
  "lib/assistente-gerencial/empresa/pessoas.ts -> crm-b2b",
  "lib/assistente-gerencial/empresa/versao-de-proposta.ts -> propostas",
  "lib/auth/provision.ts -> cobranca",
  "lib/automation/desenho-da-regra.ts -> hotelaria",
  "lib/automation/engine.ts -> hotelaria",
  "lib/automation/itens-do-negocio.ts -> financeiro",
  "lib/automation/resumo-para-a-equipe.ts -> propostas",
  "lib/channels/conexao-um-clique.ts -> cobranca",
  "lib/channels/connect-waha.ts -> cobranca",
  "lib/channels/meta/gravar-canal-oficial.ts -> cobranca",
  "lib/channels/social/store.ts -> cobranca",
  "lib/contacts/diagnostico-do-contato.ts -> crm-b2b",
  "lib/conversas/exporta-pdf.ts -> propostas",
  "lib/conversoes/historico.ts -> propostas",
  "lib/conversoes/leitura-da-atribuicao.ts -> cadencias",
  "lib/conversoes/valor-da-conversa.ts -> propostas",
  "lib/event-log/register-handlers.ts -> cobranca",
  "lib/event-log/register-handlers.ts -> financeiro",
  "lib/event-log/register-handlers.ts -> propostas",
  "lib/followup/atendimento.ts -> revisao-por-km",
  "lib/inbox/painel-de-atendimento.ts -> propostas",
  "lib/leads/encerramento.ts -> financeiro",
  "lib/leads/previsao.ts -> propostas",
  "lib/lgpd/export-collector.ts -> hotelaria",
  "lib/mcp/tools/agendamento.ts -> amigo",
  "lib/mcp/tools/amigo.ts -> amigo",
  "lib/mcp/tools/catalogo/feegow.ts -> feegow",
  "lib/mcp/tools/evolucao.ts -> propostas",
  "lib/mcp/tools/feegow.ts -> feegow",
  "lib/mcp/tools/hotelaria.ts -> hotelaria",
  "lib/mcp/tools/propostas.ts -> propostas",
  "lib/modulos/desvios-da-entrada.ts -> ouvidoria",
  "lib/prospecting/exportar.ts -> propostas",
  "lib/schemas/cobranca-plano.ts -> cobranca",
  "lib/schemas/cobranca-indicacao-repasse.ts -> cobranca",
  "lib/schemas/tenant-creation.ts -> agencias",
  "lib/schemas/webhooks.ts -> hotelaria",
  "lib/tenants/exclusao.ts -> cobranca",
];

function pastasDePrimeiroNivel(base: string): string[] {
  return readdirSync(base)
    .filter((nome) => statSync(join(base, nome)).isDirectory())
    .sort();
}

/** Os nomes de `MODULOS_OPCIONAIS`, lidos do array no próprio TS — nunca transcritos. */
function modulosOpcionais(): string[] {
  const arquivo = join(RAIZ, "lib/instalacao/modulos.ts");
  const sf = ts.createSourceFile(arquivo, readFileSync(arquivo, "utf8"), ts.ScriptTarget.Latest, true);
  let nomes: string[] = [];
  const visitar = (no: ts.Node): void => {
    if (
      ts.isVariableDeclaration(no) &&
      ts.isIdentifier(no.name) &&
      no.name.text === "MODULOS_OPCIONAIS" &&
      no.initializer
    ) {
      let expr: ts.Expression = no.initializer;
      while (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) expr = expr.expression;
      if (ts.isArrayLiteralExpression(expr)) {
        nomes = expr.elements.filter(ts.isStringLiteral).map((e) => e.text);
      }
    }
    ts.forEachChild(no, visitar);
  };
  visitar(sf);
  if (nomes.length === 0) {
    throw new Error("MODULOS_OPCIONAIS não foi lido de lib/instalacao/modulos.ts — o extrator parou.");
  }
  return nomes;
}

/** Pastas de `lib/` que têm nome de módulo opcional (`_` → `-`). */
function pastasDeModuloOpcional(): Set<string> {
  const nomes = new Set(modulosOpcionais().map((n) => n.replace(/_/g, "-")));
  return new Set(pastasDePrimeiroNivel(LIB).filter((p) => nomes.has(p)));
}

/** Os arquivos de valor de `lib/`: `.ts`/`.tsx`, sem testes, sem declarações, sem `__tests__`. */
function arquivosDeLib(): string[] {
  const saida: string[] = [];
  const andar = (dir: string): void => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const nome = item.name;
      if (nome === "__tests__" || nome === "__mocks__") continue;
      const caminho = join(dir, nome);
      if (item.isDirectory() || (item.isSymbolicLink() && statSync(caminho).isDirectory())) {
        andar(caminho);
      } else if (
        /\.(ts|tsx)$/.test(nome) &&
        !/\.(test|spec)\.[cm]?[tj]sx?$/.test(nome) &&
        !/\.d\.[cm]?ts$/.test(nome)
      ) {
        saida.push(caminho);
      }
    }
  };
  andar(LIB);
  return saida;
}

function declaracaoSoDeTipo(no: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(no)) {
    if (no.isTypeOnly) return true;
    if (
      no.exportClause &&
      ts.isNamedExports(no.exportClause) &&
      no.exportClause.elements.length > 0 &&
      no.exportClause.elements.every((e) => e.isTypeOnly)
    ) {
      return true;
    }
    return false;
  }
  const clausula = no.importClause;
  if (!clausula) return false;
  if (clausula.isTypeOnly) return true;
  if (clausula.name) return false;
  const ligacoes = clausula.namedBindings;
  if (!ligacoes || !ts.isNamedImports(ligacoes) || ligacoes.elements.length === 0) return false;
  return ligacoes.elements.every((e) => e.isTypeOnly);
}

/**
 * Os especificadores que carregam valor em execução, lidos pelo parser do TypeScript.
 * Usado pelo teste sintético do instrumento abaixo e pela varredura real.
 */
function especificadoresDeValor(fonte: string, arquivo: string): string[] {
  const sf = ts.createSourceFile(
    arquivo,
    fonte,
    ts.ScriptTarget.Latest,
    false, // A visita usa apenas os filhos, sem consultar o nó pai.
    arquivo.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const specs: string[] = [];
  const visitar = (no: ts.Node): void => {
    if (ts.isImportDeclaration(no) && ts.isStringLiteral(no.moduleSpecifier)) {
      if (!declaracaoSoDeTipo(no)) specs.push(no.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(no) &&
      no.moduleSpecifier &&
      ts.isStringLiteral(no.moduleSpecifier) &&
      !declaracaoSoDeTipo(no)
    ) {
      specs.push(no.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(no) &&
      !no.isTypeOnly &&
      ts.isExternalModuleReference(no.moduleReference) &&
      ts.isStringLiteral(no.moduleReference.expression)
    ) {
      specs.push(no.moduleReference.expression.text);
    } else if (ts.isCallExpression(no) && no.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const alvo = no.arguments[0];
      if (alvo !== undefined && ts.isStringLiteral(alvo)) specs.push(alvo.text);
    }
    ts.forEachChild(no, visitar);
  };
  visitar(sf);
  return specs;
}

/** A pasta de primeiro nível de `lib/` que o especificador alcança, ou `null`. */
function pastaAlvo(arquivo: string, especificador: string): string | null {
  let base: string;
  if (especificador.startsWith("@/lib/")) base = join(RAIZ, especificador.slice(2));
  else if (especificador.startsWith(".")) base = resolve(dirname(arquivo), especificador);
  else return null;
  const rel = relative(LIB, base);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  const primeira = rel.split(sep).filter(Boolean)[0];
  return primeira ?? null;
}

/** Todas as relações núcleo → pasta de módulo opcional, no formato do baseline. */
function varrerRelacoes(): Excecao[] {
  const pastas = new Set(pastasDePrimeiroNivel(LIB));
  const modulos = pastasDeModuloOpcional();
  const relacoes = new Set<Excecao>();
  for (const arquivo of arquivosDeLib()) {
    const relativo = relative(RAIZ, arquivo).split(sep).join("/");
    const origem = relativo.slice("lib/".length).split("/")[0];
    if (!pastas.has(origem ?? "") || modulos.has(origem ?? "")) continue;
    for (const spec of especificadoresDeValor(readFileSync(arquivo, "utf8"), arquivo)) {
      const alvo = pastaAlvo(arquivo, spec);
      if (alvo && modulos.has(alvo)) {
        relacoes.add(`${relativo} -> ${alvo}` as Excecao);
      }
    }
  }
  return [...relacoes].sort();
}

describe("fronteira de imports de lib/ — núcleo não importa módulo opcional", () => {
  // Os três testes comparam a mesma árvore, sem escrever nela. A primeira
  // chamada ainda mede a varredura dentro do tempo normal do teste.
  let relacoes: readonly Excecao[] | undefined;
  function violacoesAtuais() {
    return (relacoes ??= Object.freeze(varrerRelacoes()));
  }

  it("o extrator lê import de valor e ignora import de tipo (controle do instrumento)", () => {
    const fonte = [
      'import type { A } from "@/lib/propostas/moeda";',
      'import { type B } from "@/lib/propostas/data-no-fuso";',
      'import { formatarMoeda } from "@/lib/propostas/moeda";',
      'export type { C } from "@/lib/cobranca/vocabulario";',
      'export { type E } from "@/lib/cobranca/vocabulario";',
      'export { D } from "@/lib/cobranca/limites";',
      'const e = import("@/lib/hotelaria/gatilhos");',
      '// import { F } from "@/lib/propostas/nao-conta" — comentário não é import',
    ].join("\n");
    expect(especificadoresDeValor(fonte, join(RAIZ, "lib/exemplo.ts"))).toEqual([
      "@/lib/propostas/moeda",
      "@/lib/cobranca/limites",
      "@/lib/hotelaria/gatilhos",
    ]);
  });

  it("o scanner enxerga lib/, as pastas de módulo e as violações congeladas (controle positivo)", () => {
    const modulos = pastasDeModuloOpcional();
    const atuais = violacoesAtuais();
    // Controles: sem eles, um extrator quebrado devolveria zero violação e o teste passaria medindo nada.
    expect(modulos.size).toBeGreaterThanOrEqual(11);
    expect(modulos.has("propostas")).toBe(true);
    expect(modulos.has("hotelaria")).toBe(true);
    expect(modulos.has("revisao-por-km")).toBe(true);
    expect(pastasDePrimeiroNivel(LIB).filter((p) => !modulos.has(p)).length).toBeGreaterThan(50);
    expect(arquivosDeLib().length).toBeGreaterThan(1000);
    expect(atuais.length).toBeGreaterThan(0);
    // As comparações abaixo são por conjunto e não veem linha repetida em EXCECOES.
    const repetidas = EXCECOES.filter((relacao, i) => EXCECOES.indexOf(relacao) !== i);
    expect(repetidas, `linha repetida em EXCECOES de ${ESTE_TESTE}: apague a repetição`).toEqual([]);
  });

  it("nenhum arquivo do núcleo importa pasta de módulo opcional fora do baseline", () => {
    const declaradas = new Set<string>(EXCECOES);
    const novas = violacoesAtuais().filter((relacao) => !declaradas.has(relacao));
    expect(novas, SE_CRUZOU).toEqual([]);
  });

  it("cada dependência do assistente em módulo opcional tem justificativa no mapa", () => {
    const linhas = readFileSync(join(RAIZ, DOC), "utf8").split(/\r?\n/);
    for (const relacao of violacoesAtuais()) {
      if (!relacao.startsWith("lib/assistente-gerencial/")) continue;
      const [arquivo, modulo] = relacao.split(" -> ");
      const prefixo = "| `" + arquivo + "` | `" + modulo + "` |";
      const motivos = linhas.filter((linha) => linha.startsWith(prefixo));
      expect(motivos, relacao).toHaveLength(1);
      expect(motivos[0]?.slice(prefixo.length).replaceAll("|", "").trim(), relacao).toBeTruthy();
    }
  });

  it("o baseline não guarda exceção sobrando — a lista só encolhe", () => {
    const atuais = new Set<string>(violacoesAtuais());
    const sobrando = [...EXCECOES].filter((relacao) => !atuais.has(relacao)).sort();
    expect(sobrando, SE_SOBROU).toEqual([]);
  });
});
