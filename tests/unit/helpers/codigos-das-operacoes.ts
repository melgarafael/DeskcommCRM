import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

import ts from "typescript";

/**
 * O que as operações escrevem no antes e no depois de um item, e os motivos que elas devolvem, lidos do
 * próprio código: um campo ou motivo novo aparece aqui sem ninguém lembrar de listar.
 */
const PASTA = "lib/trabalhadores/operacoes";
const LADOS = ["antes", "depois"];
type Declaracao = ts.VariableDeclaration | ts.FunctionDeclaration | ts.InterfaceDeclaration | ts.TypeAliasDeclaration;

const ler = () =>
  readdirSync(PASTA)
    .filter((f) => f.endsWith(".ts") && !f.includes(".test."))
    .map((f) => ts.createSourceFile(f, readFileSync(join(PASTA, f), "utf8"), ts.ScriptTarget.Latest, true));
const nomeDe = (n: ts.Node | undefined): string => (n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) ? n.text : "");
const ehLado = (n: ts.Expression): boolean =>
  ts.isAsExpression(n) || ts.isParenthesizedExpression(n) ? ehLado(n.expression) : ts.isPropertyAccessExpression(n) && LADOS.includes(n.name.text);

export function camposDosItens(): string[] {
  const declaracoes: Declaracao[] = [];
  const raizes: ts.Node[] = [];
  const procurar = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) declaracoes.push(n);
    if ((ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n) || ts.isPropertySignature(n)) && LADOS.includes(nomeDe(n.name))) {
      if (!ts.isPropertyAssignment(n) && n.type) raizes.push(n.type);
      if (!ts.isPropertySignature(n) && n.initializer) raizes.push(n.initializer);
    }
    // `item.depois as DepoisDeMover`: o tipo diz o que se espera encontrar lá.
    if (ts.isAsExpression(n) && ehLado(n.expression)) raizes.push(n.type);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ehLado(n.left)) raizes.push(n.right);
    ts.forEachChild(n, procurar);
  };
  ler().forEach(procurar);

  const campos = new Set<string>();
  const vistos = new Set<ts.Node>();
  const retornos = (corpo: ts.Node | undefined): void => {
    corpo?.forEachChild(function andar(n) {
      if (ts.isReturnStatement(n)) colher(n.expression);
      else if (!ts.isFunctionLike(n)) n.forEachChild(andar);
    });
  };
  const colher = (n: ts.Node | undefined): void => {
    if (!n || vistos.has(n)) return;
    vistos.add(n);
    if (ts.isObjectLiteralExpression(n) || ts.isTypeLiteralNode(n) || ts.isInterfaceDeclaration(n)) {
      for (const p of ts.isObjectLiteralExpression(n) ? n.properties : n.members) {
        if (ts.isSpreadAssignment(p)) colher(p.expression);
        else if (nomeDe(p.name)) campos.add(nomeDe(p.name));
        if (ts.isPropertyAssignment(p)) colher(p.initializer);
        if (ts.isShorthandPropertyAssignment(p)) colher(p.name);
        if (ts.isPropertySignature(p)) colher(p.type);
      }
      if (ts.isInterfaceDeclaration(n)) n.heritageClauses?.forEach((h) => h.types.forEach((x) => colher(x.expression)));
    } else if (ts.isIdentifier(n)) {
      const todas = declaracoes.filter((d) => nomeDe(d.name) === n.text);
      const daqui = todas.filter((d) => d.getSourceFile() === n.getSourceFile());
      for (const d of daqui.length > 0 ? daqui : todas) {
        if (ts.isFunctionDeclaration(d)) retornos(d.body);
        else if (ts.isInterfaceDeclaration(d)) colher(d);
        else [d.type, ts.isVariableDeclaration(d) ? d.initializer : undefined].forEach(colher);
      }
    } else if (ts.isTypeReferenceNode(n)) {
      colher(n.typeName);
      n.typeArguments?.forEach(colher);
    } else if (ts.isCallExpression(n)) {
      colher(n.expression);
      // `lista.map((x) => ({ ... }))`
      n.arguments.filter(ts.isArrowFunction).forEach(colher);
    } else if (ts.isArrowFunction(n)) {
      if (ts.isBlock(n.body)) retornos(n.body);
      else colher(n.body);
    } else if (ts.isConditionalExpression(n)) {
      [n.whenTrue, n.whenFalse].forEach(colher);
    } else if (!ts.isPropertyAccessExpression(n) && !ts.isQualifiedName(n)) {
      n.forEachChild(colher);
    }
  };
  raizes.forEach(colher);
  return [...campos];
}

/** Todo o servidor do módulo, menos o que tem tabela própria na tela (o veredito do teste) e o que só o programa lê. */
const lerServidor = () =>
  readdirSync("lib/trabalhadores", { withFileTypes: true, recursive: true })
    .filter((f) => f.isFile() && f.name.endsWith(".ts") && !f.name.includes(".test."))
    .map((f) => join(f.parentPath, f.name))
    .filter((f) => !/^lib\/trabalhadores\/(ensaio\/|ferramentas\/|execucao-viva\.ts)/.test(f))
    .map((f) => ts.createSourceFile(f, readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true));

const NOMES_DE_MOTIVO = ["motivo", "motivo_falha", "motivo_pausa", "motivo_fora", "p_motivo", "recusa", "fora"];

/**
 * Cada código que sai como motivo, de uma palavra ou de várias: devolvido, guardado em `motivo`, escrito no tipo dele ou
 * passado a quem o recebe com esse nome.
 */
export function motivosDoServidor(): string[] {
  const motivos = new Set<string>();
  const guardar = (n: ts.Node | undefined): void => {
    if (!n) return;
    if (ts.isStringLiteralLike(n)) {
      if (/^[a-z_]+$/.test(n.text)) motivos.add(n.text);
    } else if (ts.isConditionalExpression(n)) [n.whenTrue, n.whenFalse].forEach(guardar);
    else if (ts.isBinaryExpression(n)) [n.left, n.right].forEach(guardar);
    else if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isAwaitExpression(n)) guardar(n.expression);
    else if (ts.isUnionTypeNode(n)) n.types.forEach(guardar);
    else if (ts.isLiteralTypeNode(n)) guardar(n.literal);
  };
  /** `const [situacao, motivo] = achou ? ["aplicado", null] : ["recusado", "nao_aconteceu"]` */
  const guardarNaPosicao = (n: ts.Node, i: number): void => {
    if (ts.isArrayLiteralExpression(n)) guardar(n.elements[i]);
    else if (ts.isConditionalExpression(n)) [n.whenTrue, n.whenFalse].forEach((x) => guardarNaPosicao(x, i));
  };
  /** Em que posição cada função recebe o motivo. */
  const recebe = new Map<string, number>([["pulado", 0]]);
  const anotar = (n: ts.Node): void => {
    if (ts.isFunctionLike(n)) {
      const i = n.parameters.findIndex((p) => nomeDe(p.name) === "motivo");
      const nome = nomeDe(n.name) || (ts.isVariableDeclaration(n.parent) ? nomeDe(n.parent.name) : "");
      if (i >= 0 && nome) recebe.set(nome, i);
    }
    n.forEachChild(anotar);
  };
  const devolveMotivo = (f: ts.Node | undefined) => !!f && ts.isFunctionLike(f) && /string \| null/.test(f.type?.getText() ?? "");
  const andar = (n: ts.Node): void => {
    if (ts.isReturnStatement(n) && devolveMotivo(ts.findAncestor(n, ts.isFunctionLike))) guardar(n.expression);
    if (ts.isArrowFunction(n) && !ts.isBlock(n.body) && devolveMotivo(n)) guardar(n.body);
    if ((ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) && NOMES_DE_MOTIVO.includes(nomeDe(n.name))) guardar(n.initializer);
    if ((ts.isPropertySignature(n) || ts.isTypeAliasDeclaration(n)) && nomeDe(n.name).toLowerCase() === "motivo") guardar(n.type);
    if (ts.isVariableDeclaration(n) && ts.isArrayBindingPattern(n.name) && n.initializer) {
      const i = n.name.elements.findIndex((e) => ts.isBindingElement(e) && nomeDe(e.name) === "motivo");
      if (i >= 0) guardarNaPosicao(n.initializer, i);
    }
    if (ts.isCallExpression(n) && recebe.has(nomeDe(n.expression))) guardar(n.arguments[recebe.get(nomeDe(n.expression))!]);
    n.forEachChild(andar);
  };
  const arquivos = lerServidor();
  arquivos.forEach(anotar);
  arquivos.forEach(andar);
  return [...motivos];
}

const abertos = new Map<string, ts.SourceFile | null>();
/** Só arquivo do projeto. Pasta com índice (tipos e esquemas) e pacote de fora ficam sem leitura. */
function abrir(caminho: string): ts.SourceFile | null {
  if (!abertos.has(caminho)) {
    abertos.set(caminho, existsSync(caminho) ? ts.createSourceFile(caminho, readFileSync(caminho, "utf8"), ts.ScriptTarget.Latest, true) : null);
  }
  return abertos.get(caminho)!;
}

const semEmbrulho = (n: ts.Node): ts.Node =>
  ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isAwaitExpression(n) || ts.isNonNullExpression(n) ? semEmbrulho(n.expression) : n;
const cadaNo = (raiz: ts.Node, fazer: (n: ts.Node) => void): void => {
  fazer(raiz);
  raiz.forEachChild((n) => cadaNo(n, fazer));
};
/** Quem declara o nome, do bloco de quem o usa para fora; e, se ele veio de outro arquivo, quem o declara lá. */
function declaracaoDe(nome: string, uso: ts.Node): ts.Node | null {
  for (let bloco: ts.Node | undefined = uso.parent; bloco; bloco = bloco.parent) {
    if (ts.isFunctionLike(bloco)) {
      const parametro = bloco.parameters.find((p) => nomeDe(p.name) === nome);
      if (parametro) return parametro;
    }
    if (!ts.isBlock(bloco) && !ts.isSourceFile(bloco)) continue;
    for (const s of bloco.statements) {
      if (ts.isFunctionDeclaration(s) && nomeDe(s.name) === nome) return s;
      const v = ts.isVariableStatement(s) && s.declarationList.declarations.find((d) => nomeDe(d.name) === nome);
      if (v) return v;
    }
  }
  const arquivo = uso.getSourceFile();
  for (const s of arquivo.statements) {
    if (!ts.isImportDeclaration(s) || !s.importClause?.namedBindings || !ts.isNamedImports(s.importClause.namedBindings)) continue;
    const item = s.importClause.namedBindings.elements.find((e) => e.name.text === nome);
    const de = nomeDe(s.moduleSpecifier);
    const outro = item && (de.startsWith("@/") ? abrir(`${de.slice(2)}.ts`) : de.startsWith(".") ? abrir(`${join(dirname(arquivo.fileName), de)}.ts`) : null);
    if (outro) return declaracaoDe((item.propertyName ?? item.name).text, outro.endOfFileToken);
  }
  return null;
}

/** Os códigos que a expressão pode valer. `null`: não dá para saber de onde ela vem. */
function valoresDe(bruto: ts.Node): string[] | null {
  const n = semEmbrulho(bruto);
  const juntos = (partes: ts.Node[]) => {
    const lidos = partes.map(valoresDe);
    return lidos.some((x) => x === null) ? null : lidos.flatMap((x) => x!);
  };
  if (ts.isStringLiteralLike(n)) return [n.text];
  if (n.kind === ts.SyntaxKind.NullKeyword) return [];
  if (ts.isConditionalExpression(n)) return juntos([n.whenTrue, n.whenFalse]);
  if (ts.isIdentifier(n)) {
    // `if (CODIGOS.has(codigo)) return { ok: false, codigo }`
    const guarda = ts.findAncestor(n, ts.isIfStatement)?.expression;
    if (guarda && ts.isCallExpression(guarda) && ts.isPropertyAccessExpression(guarda.expression) && guarda.expression.name.text === "has" && nomeDe(guarda.arguments[0]) === n.text) {
      const lista = declaracaoDe(nomeDe(guarda.expression.expression), n);
      const conjunto = lista && ts.isVariableDeclaration(lista) ? lista.initializer : undefined;
      const itens = conjunto && ts.isNewExpression(conjunto) ? conjunto.arguments?.[0] : undefined;
      return itens && ts.isArrayLiteralExpression(itens) ? juntos([...itens.elements]) : null;
    }
    const d = declaracaoDe(n.text, n);
    // Com `let`, o valor pode ter mudado no caminho.
    return d && ts.isVariableDeclaration(d) && d.initializer && d.parent.flags & ts.NodeFlags.Const ? valoresDe(d.initializer) : null;
  }
  // `recusa.codigo`, em que `recusa` é o que uma função devolveu: vale todo código escrito no arquivo dela.
  if (ts.isPropertyAccessExpression(n) && ["codigo", "code"].includes(n.name.text) && ts.isIdentifier(n.expression)) {
    const d = declaracaoDe(n.expression.text, n);
    const chamada = d && ts.isVariableDeclaration(d) && d.initializer ? semEmbrulho(d.initializer) : null;
    const funcao = chamada && ts.isCallExpression(chamada) ? declaracaoDe(nomeDe(chamada.expression), n) : null;
    if (!funcao) return null;
    const escritos: ts.Node[] = [];
    cadaNo(funcao.getSourceFile(), (x) => {
      if (ts.isPropertyAssignment(x) && nomeDe(x.name) === n.name.text) escritos.push(x.initializer);
    });
    return escritos.length > 0 ? juntos(escritos) : null;
  }
  return null;
}

/** Os códigos que um arquivo recusa com 4xx, e o que ele recusa sem dar para saber com que código. */
export function recusasDoArquivo(arquivo: ts.SourceFile): { codigos: string[]; semOrigem: string[] } {
  const codigos: string[] = [];
  const semOrigem: string[] = [];
  const guardar = (n: ts.Node) => {
    const valores = valoresDe(n);
    if (valores) codigos.push(...valores);
    else semOrigem.push(`${arquivo.fileName}: ${n.parent.getText()}`);
  };
  cadaNo(arquivo, (n) => {
    if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && ["ApiError", "FalhaExplicada", "recusa"].includes(nomeDe(n.expression)) && n.arguments?.[1]) {
      const [status, codigo] = n.arguments as unknown as [ts.Node, ts.Node];
      // Em `const recusa = (status, code) => new ApiError(status, code)`, o código está em quem chama `recusa`.
      const seta = ts.findAncestor(n, ts.isArrowFunction);
      const repassa = nomeDe(codigo) && seta && ts.isVariableDeclaration(seta.parent) && nomeDe(seta.parent.name) === "recusa"
        && seta.parameters.some((p) => nomeDe(p.name) === nomeDe(codigo));
      if (!repassa && !/^5\d\d$/.test(status.getText())) guardar(codigo);
    }
    if (ts.isObjectLiteralExpression(n)) {
      const campo = (...nomes: string[]) => n.properties.find((p) => nomes.includes(nomeDe(p.name)));
      const valor = (p: ts.ObjectLiteralElementLike | undefined) => (p && ts.isPropertyAssignment(p) ? p.initializer : p?.name);
      const codigo = valor(campo("codigo", "code"));
      // 5xx não é recusa: o item não vira "recusado" por ele.
      const ok = valor(campo("ok"));
      if (codigo && ok && semEmbrulho(ok).kind === ts.SyntaxKind.FalseKeyword && !/^5\d\d$/.test(valor(campo("status"))?.getText() ?? "")) guardar(codigo);
    }
  });
  return { codigos, semOrigem };
}

/** O que as funções do sistema que as operações chamam recusam: sem motivo próprio, o código vira o motivo do item. */
export function recusasDoSistema(): { codigos: string[]; semOrigem: string[] } {
  const arquivos = new Set(ler().flatMap((f) => [...f.text.matchAll(/from "@\/((?:lib|app)\/[^"]+)"/g)].map((m) => `${m[1]}.ts`)));
  const lidos = [...arquivos].map(abrir).filter((a) => a !== null).map(recusasDoArquivo);
  return { codigos: [...new Set(lidos.flatMap((l) => l.codigos))], semOrigem: lidos.flatMap((l) => l.semOrigem) };
}
