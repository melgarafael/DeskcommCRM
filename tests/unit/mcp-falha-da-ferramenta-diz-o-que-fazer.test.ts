import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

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
 * e por desestruturação, e conta como "indo para o log" o que está escrito
 * dentro dos argumentos de `logger.x(...)` ou de `falhaInterna(...)`.
 */

type Achado = { arquivo: string; linha: number; trecho: string; codigo: string };

/** `logger.x(...)` e `falhaInterna(...)`: os dois destinos que não pedem declaração. */
function vaiParaOLog(chamada: ts.CallExpression): boolean {
  const f = chamada.expression;
  if (ts.isIdentifier(f)) return f.text === "falhaInterna";
  return ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === "logger";
}

function mensagensForaDoLog(arquivo: string, texto: string): Achado[] {
  const fonte = ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true);
  const linhas = texto.split("\n");
  const achados: Achado[] = [];
  const anotar = (no: ts.Node) => {
    const linha = fonte.getLineAndCharacterOfPosition(no.getStart(fonte)).line;
    achados.push({ arquivo, linha: linha + 1, trecho: no.getText(fonte), codigo: (linhas[linha] ?? "").trim() });
  };
  const visitar = (no: ts.Node, noLog: boolean): void => {
    const aqui = noLog || (ts.isCallExpression(no) && vaiParaOLog(no));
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
    ts.forEachChild(no, (filho) => visitar(filho, aqui));
  };
  visitar(fonte, false);
  return achados;
}

/**
 * Mensagens que NÓS escrevemos para quem chamou ler. `codigo` é a linha inteira
 * onde o `.message` está, sem a indentação.
 */
const MENSAGENS_ESCRITAS_PARA_QUEM_CHAMOU: ReadonlyArray<{ arquivo: string; codigo: string; motivo: string }> = [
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
    arquivo: "lib/mcp/tools/retencao.ts",
    codigo: 'mensagem: err.status >= 500 ? falhaInterna(ctx, "crm_close_demand", err) : err.message,',
    motivo:
      "`crm_close_demand`: recusa de negócio de `encerraDemanda` (status abaixo de 500). " +
      "De 500 para cima a mesma linha vai por `falhaInterna`.",
  },
  {
    arquivo: "lib/mcp/tools/retencao.ts",
    codigo: "if (r.status >= 500) throw new ApiError(r.status, r.code, undefined, ctx.requestId, r.message);",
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
        throw new ApiError(r.status, r.code, undefined, ctx.requestId, falhaInterna(ctx, "x", r.message));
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
    const medido = fontes
      .flatMap(({ arquivo, texto }) => mensagensForaDoLog(arquivo, texto))
      .map((a) => chave(a.arquivo, a.codigo))
      .sort();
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
});
