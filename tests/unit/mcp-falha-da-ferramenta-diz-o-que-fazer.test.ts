import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import { logger } from "@/lib/logger";
import { falhaInterna } from "@/lib/mcp/falha-interna";

import { RAIZ_DO_REPO, arquivosDeCodigo, caminhoRelativo } from "./helpers/varrer-codigo";

/**
 * A FALHA DE UMA FERRAMENTA DO MCP DIZ O QUE FAZER — e o detalhe técnico fica no log.
 *
 * ## A regra
 *
 * Em `lib/mcp/tools/**`, o `.message` de um erro só tem dois destinos sem
 * declaração: o `logger` e `falhaInterna` (`lib/mcp/falha-interna.ts`), que
 * registra o detalhe com o `request_id` e devolve a orientação para quem
 * chamou. Todo outro uso — num `throw new Error`, num `new ApiError`, num
 * objeto devolvido — precisa estar em `MENSAGENS_ESCRITAS_PARA_QUEM_CHAMOU`,
 * com o motivo: é mensagem que nós escrevemos para ser lida por quem chamou
 * (validação do pedido, recusa de regra).
 *
 * ## Por que a lista é exata, e não uma dispensa por arquivo
 *
 * Cada entrada é a LINHA de código inteira onde o `.message` está, sem a
 * indentação. Ocorrência nova reprova (quem a escreveu decide: é mensagem
 * nossa, e entra na lista com motivo, ou é falha interna, e vai por
 * `falhaInterna`); linha que sobrou também reprova, para a lista não guardar
 * permissão de código que já saiu. E o mesmo `.message` mudado de lugar na
 * linha — para fora da condição que o separava da falha interna, por exemplo —
 * é outra linha: reprova até alguém conferir e declarar de novo.
 *
 * ## Onde mede
 *
 * As ferramentas em `lib/mcp/tools` e a inscrição em fluxo
 * (`lib/followup/enroll.ts`), de onde `crm_enroll_followup_flow` repassa a
 * mensagem. Mede o `.message` escrito por ponto, por colchete com texto literal
 * e por desestruturação, e o erro de um `catch` virando texto inteiro
 * (`String(e)`, `${e}`). Conta como "indo para o log" o que está escrito dentro
 * dos argumentos de `logger.x(...)` ou de `falhaInterna(...)`.
 *
 * ## As duas metades da regra
 *
 * A varredura confere a forma do código: nestes arquivos, o `.message` de um
 * erro só aparece nos dois destinos ou numa linha declarada. Que o detalhe
 * chega ao log, com o `request_id`, e que a resposta é a orientação, quem prova
 * é o teste de `falhaInterna` no fim deste arquivo — uma vez, para todas as
 * chamadas — junto da conferência de que toda chamada passa uma causa.
 *
 * ## A exceção que leva a mensagem
 *
 * `mensagemDaExcecao` (`lib/mcp/falha-interna.ts`) registra por `falhaInterna`
 * o `ApiError` de status 500 ou maior que não é `FalhaExplicada`. Por isso, em
 * `lib/mcp/tools/**`, a ferramenta que já chamou `falhaInterna` lança
 * `FalhaExplicada` com o retorno, e a falha fica registrada uma vez:
 * `new ApiError(` com `falhaInterna(` na mensagem reprova. E, em `lib/**` e
 * `app/**`, a mensagem de todo `new FalhaExplicada(` é texto escrito ali (ver
 * `ehTextoLiteral`) ou chamada de `falhaInterna`; a que vem pronta de outro
 * lugar entra em `FALHAS_EXPLICADAS_COM_MENSAGEM_PRONTA`, com o motivo.
 */

type Achado = { arquivo: string; linha: number; trecho: string; codigo: string };

/** `logger.x(...)` e `falhaInterna(...)`: os dois destinos que não pedem declaração. */
function vaiParaOLog(chamada: ts.CallExpression): boolean {
  const f = chamada.expression;
  if (ts.isIdentifier(f)) return f.text === "falhaInterna";
  return ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === "logger";
}

/**
 * O erro de um `catch` virando texto inteiro: `String(e)` ou `${e}`. Devolve o
 * trecho a apontar (a chamada, ou o texto montado), ou `null`.
 */
function erroViraTexto(no: ts.Node, doCatch: ReadonlySet<string>): ts.Node | null {
  const ehODoCatch = (alvo: ts.Node | undefined) => alvo !== undefined && ts.isIdentifier(alvo) && doCatch.has(alvo.text);
  if (ts.isCallExpression(no) && ts.isIdentifier(no.expression) && no.expression.text === "String") {
    return ehODoCatch(no.arguments[0]) ? no : null;
  }
  return ts.isTemplateSpan(no) && ehODoCatch(no.expression) ? no.parent : null;
}

function mensagensForaDoLog(arquivo: string, texto: string): Achado[] {
  const fonte = ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true);
  const linhas = texto.split("\n");
  const achados: Achado[] = [];
  const anotar = (no: ts.Node) => {
    const linha = fonte.getLineAndCharacterOfPosition(no.getStart(fonte)).line;
    achados.push({ arquivo, linha: linha + 1, trecho: no.getText(fonte), codigo: (linhas[linha] ?? "").trim() });
  };
  const visitar = (no: ts.Node, noLog: boolean, doCatch: ReadonlySet<string>): void => {
    const aqui = noLog || (ts.isCallExpression(no) && vaiParaOLog(no));
    // O erro do `catch` tem nome dentro do bloco dele.
    const nomeDoErro = ts.isCatchClause(no) ? no.variableDeclaration?.name : undefined;
    const nomes =
      nomeDoErro !== undefined && ts.isIdentifier(nomeDoErro) ? new Set([...doCatch, nomeDoErro.text]) : doCatch;
    const inteiro = aqui ? null : erroViraTexto(no, nomes);
    if (inteiro !== null) anotar(inteiro);
    if (!aqui) {
      if (ts.isPropertyAccessExpression(no) && no.name.text === "message") anotar(no);
      else if (
        ts.isElementAccessExpression(no) &&
        ts.isStringLiteralLike(no.argumentExpression) &&
        no.argumentExpression.text === "message"
      ) {
        anotar(no);
      } else if (
        ts.isBindingElement(no) &&
        ts.isObjectBindingPattern(no.parent) &&
        ((no.propertyName ?? no.name) as ts.Node).getText(fonte) === "message"
      ) {
        anotar(no);
      }
    }
    ts.forEachChild(no, (filho) => visitar(filho, aqui, nomes));
  };
  visitar(fonte, false, new Set());
  return achados;
}

/**
 * Mensagens que NÓS escrevemos para quem chamou ler. `codigo` é a linha inteira
 * onde o `.message` está, sem a indentação.
 */
const MENSAGENS_ESCRITAS_PARA_QUEM_CHAMOU: ReadonlyArray<{ arquivo: string; codigo: string; motivo: string }> = [
  {
    arquivo: "lib/mcp/tools/agendamento.ts",
    codigo: "if (e instanceof FalhaExplicada) mensagem = e.message;",
    motivo:
      "`semDerrubarOTurno`: a mensagem de `FalhaExplicada` foi escrita para quem chamou. " +
      "O outro `ApiError` de status 500 ou maior vai por `falhaInterna`, no ramo seguinte.",
  },
  {
    arquivo: "lib/mcp/tools/agentes.ts",
    codigo:
      'return r.error === "internal_error" ? falhaInterna(ctx, onde, r.message, "en", jaGravouParte) : (r.message ?? padrao);',
    motivo:
      "`mensagemDaEdicao`: recusa de regra escrita em `lib/ai/agents/edicao.ts` (escopo, validação). " +
      "O ramo `internal_error` da mesma linha vai por `falhaInterna`.",
  },
  {
    arquivo: "lib/mcp/tools/agentes.ts",
    codigo:
      'if (!pedido.success) return { erro: "pedido_invalido", mensagem: pedido.error.issues.map((i) => i.message).join("; ") };',
    motivo: "validação do pedido de teste (zod): diz a quem chamou qual campo corrigir.",
  },
  {
    arquivo: "lib/mcp/tools/dados-externos.ts",
    codigo: "detalhe: err.message,",
    motivo:
      "`LeituraInvalidaError`: código nosso sobre o pedido (`coluna_inexistente:<coluna pedida>`), " +
      "escrito em `lib/external-db/montagem.ts`.",
  },
  {
    arquivo: "lib/mcp/tools/hotelaria.ts",
    codigo: "return falhou(err instanceof Error ? err.message : String(err));",
    motivo: "vai para `falhou(...)`, que só o entrega ao `logger.warn`; a resposta é a orientação fixa.",
  },
  {
    arquivo: "lib/mcp/tools/midia.ts",
    codigo: "decodificado.message,",
    motivo: "recusa do arquivo enviado (tamanho, base64), escrita em `lib/messaging/media/upload-da-conversa.ts`.",
  },
  {
    arquivo: "lib/mcp/tools/midia.ts",
    codigo: "resultado.message,",
    motivo: "recusa do upload, texto fixo de `subirMidiaDaConversa` (o erro do armazenamento fica no log de lá).",
  },
  {
    arquivo: "lib/mcp/tools/operacao.ts",
    codigo:
      'throw new ApiError(422, "validation_failed", undefined, ctx.requestId, corpo.error.issues[0]?.message ?? "Lista inválida.");',
    motivo: "validação da lista enviada (zod), a mesma mensagem da rota.",
  },
  {
    arquivo: "lib/mcp/tools/receitas-externas.ts",
    codigo: "detalhe: err instanceof Error ? err.message : String(err),",
    motivo: "é sobre o pedido: os parâmetros de busca que não batem com a receita (zod).",
  },
  {
    arquivo: "lib/mcp/tools/receitas-externas.ts",
    codigo: 'return { erro: "filtro_invalido", mensagem: err.message };',
    motivo: "é sobre o pedido: `ErroDeFiltroDesconhecido`, escrito em `lib/external-db/receitas/tabela-direta.ts`.",
  },
  {
    arquivo: "lib/mcp/tools/start-conversation.ts",
    codigo: 'if (erro instanceof Error && erro.message === "sem_canal_de_telefone") {',
    motivo:
      "não devolve o `.message`: compara o código que `lib/messaging/open-shared-contact-conversation.ts` lança e troca pela " +
      "frase de `FRASES_DE_FALHA.sem_canal_de_telefone`, escrita para quem chamou.",
  },
  {
    arquivo: "lib/mcp/tools/retencao.ts",
    codigo: 'mensagem: err.status >= 500 ? falhaInterna(ctx, "crm_close_demand", err) : err.message,',
    motivo:
      "`crm_close_demand`: recusa de negócio de `encerraDemanda` (status abaixo de 500). " +
      "De 500 para cima a mesma linha vai por `falhaInterna`.",
  },
  {
    arquivo: "lib/mcp/tools/retencao.ts",
    codigo: "if (r.status >= 500) throw new FalhaExplicada(r.status, r.code, undefined, ctx.requestId, r.message);",
    motivo:
      "`crm_enroll_followup_flow`, de 500 para cima: a frase vem pronta de `enrollFollowupFlow`, que registra o " +
      "detalhe no log de lá (`lib/followup/enroll.ts`, medido por este mesmo arquivo).",
  },
  {
    arquivo: "lib/mcp/tools/retencao.ts",
    codigo: "mensagem: r.message,",
    motivo: "`crm_enroll_followup_flow`: recusa de negócio de `enrollFollowupFlow` (status abaixo de 500).",
  },
];

const chave = (arquivo: string, codigo: string) => `${arquivo} :: ${codigo}`;

describe("a falha de uma ferramenta do MCP diz o que fazer, e o detalhe técnico fica no log", () => {
  const fontes = [...arquivosDeCodigo(["lib/mcp/tools"]), path.join(RAIZ_DO_REPO, "lib/followup/enroll.ts")].map(
    (absoluto) => ({ arquivo: caminhoRelativo(absoluto), texto: readFileSync(absoluto, "utf8") }),
  );

  it("CONTROLE POSITIVO: a varredura pega as três formas, e mais o colchete e a desestruturação", () => {
    const plantado = `
      async function a(ctx) {
        const { error } = await ctx.supabase.from("x").select("id");
        if (error) throw new Error(\`ler_falhou: \${error.message}\`);
      }
      async function b(ctx) {
        const { error } = await ctx.supabase.from("x").select("id");
        if (error) return { erro: "falha_na_leitura", mensagem: error.message };
      }
      async function c(ctx) {
        const r = await ctx.supabase.from("x").select("id");
        if (r.error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, r.error.message);
      }
      function d(erro) { return { mensagem: erro["message"] }; }
      function e(erro) { const { message } = erro; return message; }
      function f(erro) { const { message: texto } = erro; return texto; }
    `;
    expect(mensagensForaDoLog("plantado.ts", plantado).map((a) => a.trecho)).toEqual([
      "error.message",
      "error.message",
      "r.error.message",
      'erro["message"]',
      "message",
      "message: texto",
    ]);
  });

  it("CONTROLE POSITIVO: o erro do `catch` virando texto inteiro também é apontado, fora do log", () => {
    const plantado = `
      async function a() {
        try { await x(); } catch (err) { return { erro: "falhou", mensagem: String(err) }; }
      }
      async function b() {
        try { await x(); } catch (e) { throw new Error(\`ler_falhou: \${e}\`); }
      }
      async function c(ctx) {
        try { await x(); } catch (e) {
          logger.warn("[x] falhou", { error: String(e), texto: \`\${e}\` });
          throw new Error(falhaInterna(ctx, "x", String(e)));
        }
      }
      function d(valor, e) { return [String(valor), String(e), \`\${valor}\`]; }
    `;
    expect(mensagensForaDoLog("plantado.ts", plantado).map((a) => a.trecho)).toEqual([
      "String(err)",
      "`ler_falhou: ${e}`",
    ]);
  });

  it("CONTROLE POSITIVO: o mesmo trecho mudado de lugar é outra linha, e a linha declarada deixa de casar", () => {
    const guardada = `return r.error === "internal_error" ? falhaInterna(ctx, onde, r.message) : (r.message ?? padrao);`;
    const solta = `return r.message ?? padrao;`;
    const [antes] = mensagensForaDoLog("plantado.ts", `function m(ctx, onde, r, padrao) {\n  ${guardada}\n}`);
    const [depois] = mensagensForaDoLog("plantado.ts", `function m(ctx, onde, r, padrao) {\n  ${solta}\n}`);
    // Um `r.message` fora do log nos dois, e é isso que a contagem por trecho não separava.
    expect([antes?.trecho, depois?.trecho]).toEqual(["r.message", "r.message"]);
    expect(antes?.codigo).toBe(guardada);
    expect(depois?.codigo).toBe(solta);
  });

  it("CONTROLE NEGATIVO: o que vai para o log ou para `falhaInterna` não é apontado", () => {
    const plantado = `
      function a(ctx, error) {
        logger.error("[x] falhou", { request_id: ctx.requestId, error: error.message });
        logger.warn("[x] falhou", { error: error?.message ?? "sem linha" });
        throw new Error(\`ler_falhou: \${falhaInterna(ctx, "ler_falhou", error)}\`);
      }
      function b(ctx, r) {
        throw new FalhaExplicada(r.status, r.code, undefined, ctx.requestId, falhaInterna(ctx, "x", r.message));
      }
      function c(r) { return [r.messages, r.messageId, r.message_count]; }
    `;
    expect(mensagensForaDoLog("plantado.ts", plantado)).toEqual([]);
  });

  it("a varredura leu as ferramentas de verdade", () => {
    const arquivos = fontes.map((f) => f.arquivo);
    expect(arquivos.length).toBeGreaterThan(30);
    expect(arquivos).toContain("lib/mcp/tools/comercio.ts");
    expect(arquivos).toContain("lib/followup/enroll.ts");
    // E as ferramentas usam o caminho que a regra indica.
    const usam = fontes.filter((f) => /\bfalhaInterna\(/.test(f.texto)).map((f) => f.arquivo);
    expect(usam).toContain("lib/mcp/tools/comercio.ts");
    expect(usam.length).toBeGreaterThan(10);
  });

  it("todo `.message` fora do log está numa linha declarada, e toda linha declarada existe", () => {
    // Uma linha com dois achados (o `.message` e o `String(e)` do mesmo ternário) conta uma vez.
    const porLinha = new Map(
      fontes
        .flatMap(({ arquivo, texto }) => mensagensForaDoLog(arquivo, texto))
        .map((a) => [`${a.arquivo}:${a.linha}`, chave(a.arquivo, a.codigo)]),
    );
    const medido = [...porLinha.values()].sort();
    const declarado = MENSAGENS_ESCRITAS_PARA_QUEM_CHAMOU.map((d) => chave(d.arquivo, d.codigo)).sort();

    expect(
      medido,
      "Falha interna (banco, serviço de fora) vai por `falhaInterna(ctx, onde, erro)`: o detalhe fica no log com o " +
        "request_id e quem chamou recebe o que fazer. Se o `.message` é texto que NÓS escrevemos para quem chamou, " +
        "declare a linha em MENSAGENS_ESCRITAS_PARA_QUEM_CHAMOU com o motivo.",
    ).toEqual(declarado);
  });

  it("toda declaração tem motivo escrito", () => {
    for (const d of MENSAGENS_ESCRITAS_PARA_QUEM_CHAMOU) {
      expect(d.motivo.trim().length, chave(d.arquivo, d.codigo)).toBeGreaterThan(20);
    }
  });

  it("toda chamada de `falhaInterna` entrega a causa: é dela que o log tira o detalhe", () => {
    const semCausa: string[] = [];
    let chamadas = 0;
    for (const { arquivo, texto } of fontes) {
      const fonte = ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true);
      const visitar = (no: ts.Node): void => {
        if (ts.isCallExpression(no) && ts.isIdentifier(no.expression) && no.expression.text === "falhaInterna") {
          chamadas += 1;
          const causa = no.arguments[2];
          const vazia =
            causa === undefined ||
            causa.kind === ts.SyntaxKind.NullKeyword ||
            (ts.isIdentifier(causa) && causa.text === "undefined");
          if (vazia) semCausa.push(`${arquivo}:${fonte.getLineAndCharacterOfPosition(no.getStart(fonte)).line + 1}`);
        }
        ts.forEachChild(no, visitar);
      };
      visitar(fonte);
    }
    expect(chamadas).toBeGreaterThan(30);
    expect(semCausa).toEqual([]);
  });
});

/** A posição da mensagem em `new ApiError(status, code, details, requestId, message)`. */
const POSICAO_DA_MENSAGEM = 4;

type Novo = { arquivo: string; linha: number; codigo: string; mensagem: ts.Expression | undefined };

/** Todo `new <classe>(…)` do arquivo, com o argumento de mensagem. `codigo` é a linha onde o `new` começa. */
function novosDe(classe: string, arquivo: string, texto: string): Novo[] {
  const fonte = ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true);
  const linhas = texto.split("\n");
  const achados: Novo[] = [];
  const visitar = (no: ts.Node): void => {
    if (ts.isNewExpression(no) && ts.isIdentifier(no.expression) && no.expression.text === classe) {
      const linha = fonte.getLineAndCharacterOfPosition(no.getStart(fonte)).line;
      achados.push({
        arquivo,
        linha: linha + 1,
        codigo: (linhas[linha] ?? "").trim(),
        mensagem: no.arguments?.[POSICAO_DA_MENSAGEM],
      });
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return achados;
}

const ehChamadaDe = (no: ts.Node, nomes: readonly string[]): no is ts.CallExpression =>
  ts.isCallExpression(no) && ts.isIdentifier(no.expression) && nomes.includes(no.expression.text);

/** Há, dentro do nó, uma chamada de `falhaInterna(…)`? */
function chamaFalhaInterna(no: ts.Node): boolean {
  return ehChamadaDe(no, ["falhaInterna"]) || (ts.forEachChild(no, (filho) => chamaFalhaInterna(filho) || undefined) ?? false);
}

/** Há, dentro do nó, a leitura de um `.message`? */
function leMessage(no: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(no) && no.name.text === "message") return true;
  return ts.forEachChild(no, (filho) => leMessage(filho) || undefined) ?? false;
}

/** Texto literal: string, ou template sem `.message`; com ou sem `t(…)` / `traduzir(…)` em volta. */
function ehTextoLiteral(no: ts.Expression): boolean {
  if (ehChamadaDe(no, ["t", "traduzir"])) {
    const texto = no.arguments[0];
    return texto !== undefined && ehTextoLiteral(texto);
  }
  return ts.isStringLiteralLike(no) || (ts.isTemplateExpression(no) && !leMessage(no));
}

/** `new ApiError(…)` com `falhaInterna(…)` na mensagem. */
const apiErrorComFalhaInterna = (arquivo: string, texto: string) =>
  novosDe("ApiError", arquivo, texto).filter((n) => n.mensagem !== undefined && chamaFalhaInterna(n.mensagem));

/** `new FalhaExplicada(…)` cuja mensagem não é texto literal nem chamada de `falhaInterna(…)`. */
const falhaExplicadaComOutraMensagem = (arquivo: string, texto: string) =>
  novosDe("FalhaExplicada", arquivo, texto).filter(
    (n) => n.mensagem === undefined || !(ehTextoLiteral(n.mensagem) || ehChamadaDe(n.mensagem, ["falhaInterna"])),
  );

/**
 * `new FalhaExplicada(…)` cuja mensagem vem pronta de outro lugar. `codigo` é a
 * linha inteira onde o `new` começa, sem a indentação.
 */
const FALHAS_EXPLICADAS_COM_MENSAGEM_PRONTA: ReadonlyArray<{ arquivo: string; codigo: string; motivo: string }> = [
  {
    arquivo: "lib/mcp/tools/retencao.ts",
    codigo: "if (r.status >= 500) throw new FalhaExplicada(r.status, r.code, undefined, ctx.requestId, r.message);",
    motivo:
      "`crm_enroll_followup_flow`: a frase vem pronta de `enrollFollowupFlow` (`lib/followup/enroll.ts`), que a " +
      "escreve para quem chamou e registra o detalhe no log de lá.",
  },
];

describe("a exceção que leva a mensagem: `FalhaExplicada`, e não `ApiError` com `falhaInterna`", () => {
  const ler = (absoluto: string) => ({ arquivo: caminhoRelativo(absoluto), texto: readFileSync(absoluto, "utf8") });
  const ferramentas = arquivosDeCodigo(["lib/mcp/tools"]).map(ler);
  const comAMarca = arquivosDeCodigo(["lib", "app"])
    .map(ler)
    .filter(({ texto }) => texto.includes("new FalhaExplicada("));

  it("CONTROLE POSITIVO: `new ApiError(…, falhaInterna(…))` é apontado, e as outras formas não", () => {
    const plantado = `
      function a(ctx, error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, falhaInterna(ctx, "x", error));
      }
      function b(ctx, error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, \`ler_falhou: \${falhaInterna(ctx, "x", error)}\`);
      }
      function c(ctx, error) {
        throw new FalhaExplicada(500, "internal_error", undefined, ctx.requestId, falhaInterna(ctx, "x", error));
      }
      function d(ctx) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, "Não foi possível ler a lista.");
      }
    `;
    expect(apiErrorComFalhaInterna("plantado.ts", plantado).map((n) => n.linha)).toEqual([3, 6]);
  });

  it("em `lib/mcp/tools`, nenhum `new ApiError(` leva `falhaInterna(` na mensagem", () => {
    // A forma que a regra indica existe nas ferramentas de verdade: a varredura leu o que tinha de ler.
    const comAFormaIndicada = ferramentas.flatMap(({ arquivo, texto }) =>
      novosDe("FalhaExplicada", arquivo, texto).filter((n) => n.mensagem !== undefined && chamaFalhaInterna(n.mensagem)),
    );
    expect(comAFormaIndicada.length).toBeGreaterThan(0);

    expect(
      ferramentas
        .flatMap(({ arquivo, texto }) => apiErrorComFalhaInterna(arquivo, texto))
        .map((n) => `${n.arquivo}:${n.linha} :: ${n.codigo}`),
      "A ferramenta que já chamou `falhaInterna` lança `new FalhaExplicada(…, falhaInterna(…))`: com `new ApiError`, " +
        "`mensagemDaExcecao` registra a falha uma segunda vez.",
    ).toEqual([]);
  });

  it("CONTROLE POSITIVO: a mensagem de `new FalhaExplicada(` que não é texto literal nem `falhaInterna(` é apontada", () => {
    const plantado = `
      function a(id, error) {
        throw new FalhaExplicada(500, "internal_error", undefined, id, error.message);
      }
      function b(id, error) {
        throw new FalhaExplicada(500, "internal_error", undefined, id, \`Não consegui salvar: \${error.message}\`);
      }
      function c(id, mensagem) {
        throw new FalhaExplicada(500, "internal_error", undefined, id, mensagem);
      }
      function d(id) {
        throw new FalhaExplicada(500, "internal_error", undefined, id);
      }
      function e(id, etapa, idioma, ctx, error) {
        throw new FalhaExplicada(500, "internal_error", undefined, id, "A etapa continua no quadro.");
        throw new FalhaExplicada(500, "internal_error", undefined, id, \`A etapa «\${etapa.name}» continua no quadro.\`);
        throw new FalhaExplicada(503, "indisponivel", undefined, id, t("Nada foi enviado."));
        throw new FalhaExplicada(503, "indisponivel", undefined, id, traduzir("Nada foi enviado.", idioma));
        throw new FalhaExplicada(500, "internal_error", undefined, id, falhaInterna(ctx, "x", error));
      }
    `;
    expect(falhaExplicadaComOutraMensagem("plantado.ts", plantado).map((n) => n.linha)).toEqual([3, 6, 9, 12]);
  });

  it("em `lib` e `app`, a mensagem de todo `new FalhaExplicada(` é texto literal ou `falhaInterna(`, salvo as linhas declaradas", () => {
    const todos = comAMarca.flatMap(({ arquivo, texto }) => novosDe("FalhaExplicada", arquivo, texto));
    expect(todos.length).toBeGreaterThan(5);
    expect(todos.map((n) => n.arquivo)).toContain("lib/leads/stage-operations.ts");

    const medido = comAMarca
      .flatMap(({ arquivo, texto }) => falhaExplicadaComOutraMensagem(arquivo, texto))
      .map((n) => chave(n.arquivo, n.codigo))
      .sort();
    const declarado = FALHAS_EXPLICADAS_COM_MENSAGEM_PRONTA.map((d) => chave(d.arquivo, d.codigo)).sort();

    expect(
      medido,
      "A mensagem de `FalhaExplicada` sai inteira para quem chamou: escreva o texto no próprio `new`, ou passe o " +
        "retorno de `falhaInterna(ctx, onde, erro)`. Se a frase vem pronta de outro lugar, declare a linha em " +
        "FALHAS_EXPLICADAS_COM_MENSAGEM_PRONTA com o motivo.",
    ).toEqual(declarado);
  });

  it("toda declaração tem motivo escrito", () => {
    for (const d of FALHAS_EXPLICADAS_COM_MENSAGEM_PRONTA) {
      expect(d.motivo.trim().length, chave(d.arquivo, d.codigo)).toBeGreaterThan(20);
    }
  });
});

/**
 * A outra metade da regra, provada uma vez para todas as chamadas: o que
 * `falhaInterna` recebe como causa vai para o log, com o `request_id`, e o que
 * ela devolve é a orientação.
 */
describe("`falhaInterna`: o detalhe vai para o log, e a resposta é a orientação", () => {
  const ctx = { organizationId: "org-1", requestId: "req-9" };
  const DETALHE = "detalhe-sentinela do teste 5a1d, linha 2";

  function chamar(causa: unknown, idioma?: "pt" | "en", jaGravouParte?: boolean) {
    const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});
    const frase = falhaInterna(ctx, "ferramenta.passo", causa, idioma, jaGravouParte);
    const linhas = noLog.mock.calls.map(([mensagem, campos]) => ({ mensagem, campos }));
    noLog.mockRestore();
    return { frase, linhas };
  }

  const CAUSAS: Array<[string, unknown]> = [
    ["o erro do banco", { message: DETALHE, code: "57014", details: "linha 3", hint: "h" }],
    ["um Error", new Error(DETALHE)],
    ["um texto", DETALHE],
  ];

  it.each(CAUSAS)("%s: a frase manda tentar de novo e leva o request_id, e o detalhe está só no log", (_nome, causa) => {
    const { frase, linhas } = chamar(causa);

    expect(frase).toContain("Tente de novo em instantes");
    expect(frase).toContain("request_id req-9 ");
    expect(frase).not.toContain(DETALHE);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.mensagem).toBe("[mcp] a ferramenta não concluiu");
    expect(linhas[0]?.campos).toMatchObject({
      onde: "ferramenta.passo",
      organization_id: "org-1",
      request_id: "req-9",
      error: DETALHE,
    });
  });

  it("o código do erro do banco vai junto no log, e o resto do erro não vai para a resposta", () => {
    const { frase, linhas } = chamar({ message: DETALHE, code: "57014", details: "linha 3 do registro", hint: "dica" });

    expect(linhas[0]?.campos).toMatchObject({ code: "57014" });
    expect(frase).not.toContain("linha 3 do registro");
    expect(frase).not.toContain("dica");
  });

  it("com parte já gravada: a frase manda conferir antes de repetir, e não manda tentar de novo", () => {
    const { frase, linhas } = chamar({ message: DETALHE }, "pt", true);

    expect(frase).toContain("JÁ foi gravada");
    expect(frase).toContain("request_id req-9 ");
    expect(frase).not.toMatch(/tente de novo/i);
    expect(frase).not.toContain(DETALHE);
    expect(linhas[0]?.campos).toMatchObject({ request_id: "req-9", error: DETALHE });
  });

  it("em inglês: a mesma orientação, e o detalhe está só no log", () => {
    const { frase, linhas } = chamar({ message: DETALHE }, "en");

    expect(frase).toContain("Try again in a moment");
    expect(frase).toContain("request_id req-9 ");
    expect(frase).not.toContain(DETALHE);
    expect(linhas[0]?.campos).toMatchObject({ error: DETALHE });
  });

  it("texto em forma de nome segue na resposta, e também fica no log", () => {
    const { frase, linhas } = chamar({ message: "assignee_not_eligible_member" });

    expect(frase).toBe("assignee_not_eligible_member");
    expect(linhas[0]?.campos).toMatchObject({ request_id: "req-9", error: "assignee_not_eligible_member" });
  });

  it("texto em forma de nome com parte já gravada: a resposta segue sendo o nome", () => {
    const { frase, linhas } = chamar({ message: "service_boundary_stale" }, "pt", true);

    expect(frase).toBe("service_boundary_stale");
    expect(linhas[0]?.campos).toMatchObject({ request_id: "req-9", error: "service_boundary_stale" });
  });

  it("o detalhe longo é cortado no log", () => {
    const { linhas } = chamar({ message: "x".repeat(2000) });

    expect((linhas[0]?.campos as { error: string }).error).toHaveLength(500);
  });

  it("sem causa: a frase é a mesma, e o log diz que não havia detalhe", () => {
    const { frase, linhas } = chamar(null);

    expect(frase).toContain("Tente de novo em instantes");
    expect(linhas[0]?.campos).toMatchObject({ request_id: "req-9", error: "sem detalhe" });
  });
});
