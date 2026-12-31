/**
 * A SUPERFÍCIE do cliente de serviço no subgrafo do MCP.
 *
 * Este helper NÃO prova procedência: ele mede quais funções recebem
 * `ctx.supabase` / `cfg.supabase` e com que TIPO o parâmetro foi declarado. É a
 * metade estática do problema — "quem pode receber o cliente admin" — e o teste
 * irmão (`superficie-do-cliente-admin-no-mcp.test.ts`) congela o resultado.
 *
 * Por que precisa existir: `lib/mcp/types.ts` tipa `ctx.supabase` como
 * `ReturnType<typeof createAdminClient>`, mas a ferramenta MCP chama o handler
 * por despacho dinâmico (`await tool.handler(args, ctx)`). Sem esse mapa, uma
 * função nova que recebe o cliente admin passa a existir sem ninguém declarar.
 *
 * Limitações declaradas (o teste não as esconde):
 *   - resolução por NOME + import: reexport (`export { x } from`) e `export *`
 *     não são seguidos, então a entrada sai `indefinido` em vez de chutada;
 *   - sombra de nome no mesmo arquivo (uma função local com o nome de uma
 *     importada) resolve a local, não a importada;
 *   - não segue alias de variável (`const db = ctx.supabase`);
 *   - despacho por propriedade (`obj.fn(ctx.supabase)`) não é medido.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

import { RAIZ_DO_REPO, arquivosDeCodigo, caminhoRelativo } from "./varrer-codigo";

export type ClasseDaSuperficie = "admin" | "dual" | "indefinido";

export type ChamadaDaSuperficie = {
  /** Nome da função chamada com o cliente. */
  funcao: string;
  /** Arquivo onde a chamada aparece. */
  chamador: string;
  /** Arquivo que DECLARA a função (import resolvido), ou "(icone)". */
  origem: string;
  classe: ClasseDaSuperficie;
};

export type Fonte = { arquivo: string; texto: string };

/** Argumentos que carregam o cliente admin do MCP. */
const RECEPTORES = new Set(["ctx.supabase", "cfg.supabase", "deps.crmCfg.supabase"]);

/** Toda fonte de produção (sem `.test.`) sob app/, lib/ e workers/. */
export function fontesDoRepo(): Fonte[] {
  return arquivosDeCodigo(["app", "lib", "workers"]).map((absoluto) => ({
    arquivo: caminhoRelativo(absoluto),
    texto: readFileSync(absoluto, "utf8"),
  }));
}

function normalizar(arquivo: string): string {
  return arquivo.replaceAll("\\", "/");
}

/** `@/lib/x` / `./x` → caminho relativo à raiz, com extensão existente. */
function resolverModulo(de: string, chamador: string): string | null {
  let base: string;
  if (de.startsWith("@/")) base = de.slice(2);
  else if (de.startsWith(".")) base = path.posix.join(path.posix.dirname(chamador), de);
  else return null;

  const candidatos = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`];
  for (const c of candidatos) {
    const absoluto = path.join(RAIZ_DO_REPO, c);
    if (existsSync(absoluto) && statSync(absoluto).isFile()) return normalizar(c);
  }
  return null;
}

function nomeDoNo(no: ts.Node): string | null {
  if (ts.isFunctionDeclaration(no) && no.name !== undefined) return no.name.text;
  if (ts.isMethodDeclaration(no) && ts.isIdentifier(no.name)) return no.name.text;
  if (ts.isFunctionExpression(no) || ts.isArrowFunction(no)) {
    const pai = no.parent;
    if (pai !== undefined && ts.isVariableDeclaration(pai) && ts.isIdentifier(pai.name)) {
      return pai.name.text;
    }
    if (pai !== undefined && ts.isPropertyAssignment(pai) && ts.isIdentifier(pai.name)) {
      return pai.name.text;
    }
  }
  return null;
}

type Analise = {
  fonte: ts.SourceFile;
  /** Nome local → módulo de onde veio. */
  imports: Map<string, string>;
  /** Nome local → nome importado que ele embrulha (`const f = deps.f ?? importado`). */
  apelidos: Map<string, string>;
  /** Aliases locais de `SupabaseClient`. */
  sessao: Set<string>;
  /** Aliases locais de `ReturnType<typeof createAdminClient>`. */
  admin: Set<string>;
  /** Funções declaradas no arquivo, por nome. */
  funcoes: Map<string, ts.SignatureDeclaration>;
};

function analisar(fonte: Fonte): Analise {
  const source = ts.createSourceFile(fonte.arquivo, fonte.texto, ts.ScriptTarget.Latest, true);
  const imports = new Map<string, string>();
  const apelidos = new Map<string, string>();
  const sessao = new Set<string>(["SupabaseClient"]);
  const admin = new Set<string>();
  const funcoes = new Map<string, ts.SignatureDeclaration>();

  const visitar = (no: ts.Node): void => {
    if (
      ts.isVariableDeclaration(no) &&
      ts.isIdentifier(no.name) &&
      no.initializer !== undefined &&
      ts.isBinaryExpression(no.initializer)
    ) {
      // `const f = deps.f ?? importado` — a função real é a importada.
      const lados = [no.initializer.left, no.initializer.right];
      for (const lado of lados) {
        if (ts.isIdentifier(lado)) apelidos.set(no.name.text, lado.text);
      }
    }
    if (ts.isImportDeclaration(no) && ts.isStringLiteral(no.moduleSpecifier)) {
      const de = no.moduleSpecifier.text;
      const clausula = no.importClause;
      const bindings = clausula?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          const original = el.propertyName?.text ?? el.name.text;
          imports.set(el.name.text, de);
          if (de === "@supabase/supabase-js" && original === "SupabaseClient") {
            sessao.add(el.name.text);
          }
          if (de === "@/lib/supabase/admin" && original === "createAdminClient") {
            admin.add(el.name.text);
          }
        }
      }
    }
    if (ts.isTypeAliasDeclaration(no)) {
      const t = no.type.getText(source);
      if (/\bSupabaseClient\b/.test(t)) sessao.add(no.name.text);
      if (/ReturnType<typeof createAdminClient>/.test(t)) admin.add(no.name.text);
    }
    if (ts.isFunctionLike(no) && no.name !== undefined && !ts.isConstructorDeclaration(no)) {
      const nome = nomeDoNo(no);
      if (nome !== null && !funcoes.has(nome)) funcoes.set(nome, no);
    }
    ts.forEachChild(no, visitar);
  };
  visitar(source);

  return { fonte: source, imports, apelidos, sessao, admin, funcoes };
}

function classificarAssinatura(assinatura: ts.SignatureDeclaration, a: Analise): ClasseDaSuperficie {
  let viuCliente = false;
  for (const p of assinatura.parameters) {
    if (p.type === undefined) continue;
    const tipo = p.type.getText(a.fonte);
    // `McpContext` carrega `supabase` já tipado como admin (lib/mcp/types.ts).
    if (/\bMcpContext\b/.test(tipo)) return "admin";
    for (const nome of a.admin) {
      if (new RegExp(`\\b${nome}\\b`).test(tipo)) return "admin";
    }
    for (const nome of a.sessao) {
      if (new RegExp(`\\b${nome}\\b`).test(tipo)) viuCliente = true;
    }
  }
  return viuCliente ? "dual" : "indefinido";
}

/**
 * Mede a superfície a partir de fontes em memória. Aceita fontes sintéticas para
 * os controles — a mesma função que mede o repositório prova o mecanismo.
 */
export function medirSuperficie(fontes: readonly Fonte[]): ChamadaDaSuperficie[] {
  const analises = new Map<string, Analise>();
  for (const f of fontes) analises.set(normalizar(f.arquivo), analisar(f));

  const achadas = new Map<string, ChamadaDaSuperficie>();

  for (const [arquivo, a] of analises) {
    const visitar = (no: ts.Node): void => {
      if (ts.isCallExpression(no) && ts.isIdentifier(no.expression)) {
        const chamada = no.expression.text;
        // `const sync = deps.sync ?? sincronizaEstagioDoAgente` — o nome que
        // resolve a assinatura é o importado, não o apelido local.
        const funcao = a.apelidos.get(chamada) ?? chamada;
        const recebe = no.arguments.some((arg) => RECEPTORES.has(arg.getText(a.fonte).trim()));
        if (recebe) {
          const local = a.funcoes.get(funcao);
          const de = a.imports.get(funcao);
          const origem = local !== undefined ? arquivo : de !== undefined ? resolverModulo(de, arquivo) : null;
          const alvo = origem !== null ? analises.get(origem) : undefined;
          const assinatura = alvo?.funcoes.get(funcao);
          const classe =
            local !== undefined
              ? classificarAssinatura(local, a)
              : alvo !== undefined && assinatura !== undefined
                ? classificarAssinatura(assinatura, alvo)
                : "indefinido";
          const chave = `${funcao}|${origem ?? "(nao-resolvido)"}`;
          // Mesma função chamada de dois arquivos: a classe vem da DECLARAÇÃO,
          // então é a mesma — a primeira chamada basta.
          if (!achadas.has(chave)) {
            achadas.set(chave, {
              funcao,
              chamador: arquivo,
              origem: origem ?? "(nao-resolvido)",
              classe,
            });
          }
        }
      }
      ts.forEachChild(no, visitar);
    };
    visitar(a.fonte);
  }

  return [...achadas.values()].sort(
    (x, y) => x.funcao.localeCompare(y.funcao) || x.origem.localeCompare(y.origem),
  );
}
