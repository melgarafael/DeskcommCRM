/**
 * CERCA: TODA CONSULTA QUE A CASCA ALCANÇA PASSA PELA MARCA DE HIDRATAÇÃO.
 *
 * A casca (`app/app/layout.tsx` e tudo o que ele importa) dispara consultas
 * react-query antes de a página hidratar. Quando uma página lê a MESMA chave no
 * primeiro render e a resposta chega antes, o cliente monta outra árvore que a
 * do HTML do servidor: React #418. Foram três no mesmo dia (#6555, #6697,
 * #6743), e cada um foi uma tela nova que não sabia que precisava de
 * `useDepoisDeMontar`. O conserto pôs a marca DENTRO dos hooks que a casca
 * compartilha (`useConsultaDepoisDeMontar`); esta cerca impede o próximo hook
 * da casca de nascer sem ela.
 *
 * A regra: em todo módulo alcançável a partir do layout, cada chamada a
 * `useQuery`/`useInfiniteQuery`/`useSuspenseQuery`/`useQueries` é o argumento
 * direto de `useConsultaDepoisDeMontar(...)`. Quem não passa está em
 * `SEM_A_MARCA` (por `arquivo#função`, não por arquivo: `useCases.ts` tem a
 * lista, com a marca, e o detalhe `useCase`, que a casca não busca) com o motivo
 * escrito — e a lista só encolhe: entrada que deixou de ser verdade (saiu da
 * casca, ou passou a ter a marca) reprova.
 *
 * O grafo é o dos imports de VALOR (`import type` não carrega código), lido pelo
 * parser do TypeScript — regex casava import escrito em comentário.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const RAIZ = resolve(__dirname, "../..");
const CASCA = "app/app/layout.tsx";
const MARCA = "useConsultaDepoisDeMontar";
const CONSULTAS = new Set(["useQuery", "useInfiniteQuery", "useSuspenseQuery", "useQueries"]);

/**
 * Módulos da casca com consulta SEM a marca, e por que isso não é a janela do #418.
 * Só encolhe: mover a marca para dentro de um deles é tirá-lo daqui.
 */
const SEM_A_MARCA: Record<string, string> = {
  "components/app/FaixaDeVersaoNova.tsx#FaixaDeVersaoNova":
    "chave `versao-da-aplicacao` lida só por esta faixa; a busca nasce no efeito dela, depois de ela hidratar",
  "components/app/SaldoDaIaBanner.tsx#SaldoDaIaBanner":
    "chave `ai-credit-health` lida só por esta faixa; a busca nasce no efeito dela, depois de ela hidratar",
  "components/tags/CoresDasEtiquetas.tsx#ProvedorDeCoresDasEtiquetas":
    "as cores descem por CONTEXTO do React, não por leitura do cache no render da página",
  "hooks/ai/useCases.ts#useCase": "o detalhe de UM caso (`ai-case`): a casca não o busca",
  "hooks/ai/useAgents.ts#useAgentsList":
    "na casca só a paleta de comandos consulta, e só ABERTA (`enabled: open`) — gesto, depois de hidratar",
  "hooks/contacts/useContact.ts#useContact": "na casca só os painéis de chamada consultam, e só com uma chamada em curso",
  "hooks/followup/useFollowupFlows.ts#useFollowupFlows": "na casca só a paleta de comandos consulta, e só ABERTA (`enabled: open`)",
  "hooks/pipelines/usePipelinesDaPaleta.ts#usePipelinesDaPaleta": "só a paleta de comandos consulta, e só ABERTA (`enabled`)",
  "hooks/system/useAtualizacaoAgendada.ts#useAtualizacaoAgendada":
    "lida só pela faixa e pelo modal da casca, que hidratam no mesmo passe; o painel de atualização só a invalida",
  "hooks/inbox/useConversationCounts.ts#useConversationCounts":
    "quem lê no render (`ContadorDaFila`, `InboxFilters`) tem a marca no componente — candidato a mover para o hook",
  "hooks/notifications/useSonsDaCentral.ts#useSonsDaCentral":
    "lê os sons só em efeito (toca o som), nunca no render; a tela de sons (`_sons.tsx`) passa pela marca",
};

function resolver(de: string, especificador: string): string | null {
  let base: string;
  if (especificador.startsWith("@/")) base = join(RAIZ, especificador.slice(2));
  else if (especificador.startsWith(".")) base = resolve(dirname(de), especificador);
  else return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const caminho = base + ext;
    if (existsSync(caminho) && statSync(caminho).isFile() && /\.tsx?$/.test(caminho)) return caminho;
  }
  return null;
}

function lerFonte(arquivo: string): ts.SourceFile {
  return ts.createSourceFile(arquivo, readFileSync(arquivo, "utf-8"), ts.ScriptTarget.Latest, true);
}

/** Os especificadores que carregam CÓDIGO: `import type`/`export type` ficam de fora. */
function importsDeValor(fonte: ts.SourceFile): string[] {
  const achados: string[] = [];
  const visitar = (no: ts.Node): void => {
    if (ts.isImportDeclaration(no) && !no.importClause?.isTypeOnly && ts.isStringLiteral(no.moduleSpecifier)) {
      achados.push(no.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(no) && !no.isTypeOnly && no.moduleSpecifier && ts.isStringLiteral(no.moduleSpecifier)) {
      achados.push(no.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(no) &&
      no.expression.kind === ts.SyntaxKind.ImportKeyword &&
      no.arguments[0] &&
      ts.isStringLiteral(no.arguments[0])
    ) {
      achados.push(no.arguments[0].text);
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return achados;
}

function nomeChamado(chamada: ts.CallExpression): string | null {
  return ts.isIdentifier(chamada.expression) ? chamada.expression.text : null;
}

/** A função de topo que contém o nó — `export function useX` ou `const useX = ...`. */
function funcaoDeTopo(no: ts.Node): string {
  let atual: ts.Node = no;
  while (atual.parent && !ts.isSourceFile(atual.parent)) atual = atual.parent;
  if (ts.isFunctionDeclaration(atual) && atual.name) return atual.name.text;
  if (ts.isVariableStatement(atual)) {
    const nome = atual.declarationList.declarations[0]?.name;
    if (nome && ts.isIdentifier(nome)) return nome.text;
  }
  return "(topo)";
}

/** As chamadas de consulta do módulo que NÃO são o argumento direto da marca: `função` → linhas. */
function consultasSemAMarca(fonte: ts.SourceFile): Map<string, number[]> {
  const achados = new Map<string, number[]>();
  const visitar = (no: ts.Node): void => {
    if (ts.isCallExpression(no) && CONSULTAS.has(nomeChamado(no) ?? "")) {
      const pai = no.parent;
      const passaPelaMarca = ts.isCallExpression(pai) && nomeChamado(pai) === MARCA && pai.arguments[0] === no;
      if (!passaPelaMarca) {
        const funcao = funcaoDeTopo(no);
        const linha = fonte.getLineAndCharacterOfPosition(no.getStart()).line + 1;
        achados.set(funcao, [...(achados.get(funcao) ?? []), linha]);
      }
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return achados;
}

function alcancaveisDaCasca(): Map<string, ts.SourceFile> {
  const vistos = new Map<string, ts.SourceFile>();
  const fila = [join(RAIZ, CASCA)];
  while (fila.length > 0) {
    const arquivo = fila.pop()!;
    const rel = relative(RAIZ, arquivo).split(sep).join("/");
    if (vistos.has(rel)) continue;
    const fonte = lerFonte(arquivo);
    vistos.set(rel, fonte);
    for (const especificador of importsDeValor(fonte)) {
      const alvo = resolver(arquivo, especificador);
      if (alvo) fila.push(alvo);
    }
  }
  return vistos;
}

describe("cerca › toda consulta alcançável pela casca passa pela marca de hidratação", () => {
  const alcancaveis = alcancaveisDaCasca();
  const semMarca = new Map<string, number[]>();
  for (const [rel, fonte] of alcancaveis) {
    for (const [funcao, linhas] of consultasSemAMarca(fonte)) semMarca.set(`${rel}#${funcao}`, linhas);
  }

  it("controle: o grafo chega aos cinco hooks que a casca compartilha", () => {
    for (const hook of [
      "hooks/channels/useChannelSessions.ts",
      "hooks/ai/useAgentInbox.ts",
      "hooks/ai/useCases.ts",
      "hooks/system/useSystemVersion.ts",
      "hooks/tasks/useTasks.ts",
    ]) {
      expect(alcancaveis.has(hook), `o grafo da casca não alcançou ${hook}: a cerca está cega`).toBe(true);
    }
  });

  it("nenhuma consulta da casca nasce sem a marca (ou sem o motivo escrito em SEM_A_MARCA)", () => {
    const violacoes = [...semMarca]
      .filter(([chave]) => !(chave in SEM_A_MARCA))
      .map(([chave, linhas]) => `${chave} (linha ${linhas.join(",")})`);
    expect(
      violacoes,
      `consulta alcançável pela casca sem passar por ${MARCA}(useQuery(...)) — envolva-a, ou escreva o motivo em SEM_A_MARCA`,
    ).toEqual([]);
  });

  it("SEM_A_MARCA só encolhe: entrada que não é mais verdade sai da lista", () => {
    const vencidas = Object.keys(SEM_A_MARCA).filter((chave) => !semMarca.has(chave));
    expect(vencidas, "módulo da lista saiu da casca ou já passa pela marca: tire-o de SEM_A_MARCA").toEqual([]);
  });
});
