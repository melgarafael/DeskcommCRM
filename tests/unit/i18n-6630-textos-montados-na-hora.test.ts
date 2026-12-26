import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";

/**
 * LOTE DA #6630 — OS TEXTOS MONTADOS NA HORA PASSAM POR `t("chave fixa")`.
 *
 * Após o #6720, 14 textos e 6 rótulos acessíveis em 10 arquivos usavam um template
 * literal com `${...}` e nunca virava chave de catálogo. Quem escolhia inglês,
 * francês ou espanhol continuava vendo a frase em português — a auditoria só
 * olhava quem já chamava `t()`.
 *
 * O conserto é a montagem com placeholder no literal e `.replace("{x}", () => …)`,
 * com a chave em `en.json`, em `fr.json` e na coluna `es` do `DICIONARIO`.
 *
 * Este arquivo tem dentes nos dois lados:
 *
 *   - os templates antigos não podem sobrar nos 10 arquivos do lote;
 *   - cada chave do lote precisa existir em `en.json`, em `fr.json` e no
 *     dicionário, e uma única vez em cada catálogo.
 *
 * O `theme-toggle` usa as três chaves fixas que já existiam no dicionário
 * (`Tema: light/dark/system…`) em vez de um template dinâmico — medido: as três
 * já tinham tradução em en/fr/es.
 */

const RAIZ = join(__dirname, "..", "..");

const ARQUIVOS_DO_LOTE = [
  "app/admin/(protected)/cobranca/page.tsx",
  "app/admin/(protected)/google/_form.tsx",
  "app/app/ai/agents/[id]/_actions.ts",
  "app/app/ai/followups/[id]/_components/forms/MatchReplyForm.tsx",
  "app/app/operacao/relatorios/[dia]/page.tsx",
  "app/app/products/page.tsx",
  "app/app/team/_components/AttendantsClient.tsx",
  "components/agenda/PainelDeMarcacao.tsx",
  "components/ai/KnowledgeSourceCard.tsx",
  "components/theme/theme-toggle.tsx",
];

/**
 * As chaves do lote. As três do tema já existiam (os três ramos fixos do
 * aria-label); as demais nasceram neste conserto. São 22 chaves para 20
 * montagens porque o tema tem três valores estáticos.
 */
const CHAVES_DO_LOTE = [
  "cobrança: leitura falhou ({codigo})",
  "Última alteração em {data}.",
  "O rascunho foi salvo, mas o cadastro do agente não: {erro}",
  "Texto da regra {n}",
  "Remover regra {n}",
  "Rótulo da regra {n}",
  "relatório do dia não lido: {erro}",
  "Não consegui ler o catálogo: {erro}",
  "Não consegui ler a fonte do catálogo: {erro}",
  "Capacidade de {nome}",
  "Sem limite de conversas de {nome}",
  "Recebe conversa a qualquer hora: {nome}",
  "Disponibilidade de {nome}",
  "Editar horário de {nome}",
  "A agenda conectada {nome} não atualiza desde {desde}. Os horários dela seguem bloqueados por precaução.",
  "{n} agendas conectadas não estão atualizando. Os horários delas seguem bloqueados por precaução.",
  "há {n} min",
  "há {n} h",
  "há {n} d",
  "Tema: light. Cmd+Shift+L para alternar.",
  "Tema: dark. Cmd+Shift+L para alternar.",
  "Tema: system. Cmd+Shift+L para alternar.",
];

/** Os 20 templates antigos, um por montagem — nenhum pode sobrar no arquivo. */
const MONTAGENS_ANTIGAS: { arquivo: string; trecho: string }[] = [
  {
    arquivo: "app/app/ai/followups/[id]/_components/forms/MatchReplyForm.tsx",
    trecho: "Texto da regra ${index + 1}",
  },
  {
    arquivo: "app/app/ai/followups/[id]/_components/forms/MatchReplyForm.tsx",
    trecho: "Remover regra ${index + 1}",
  },
  {
    arquivo: "app/app/team/_components/AttendantsClient.tsx",
    trecho: "Capacidade de ${a.name}",
  },
  {
    arquivo: "app/app/team/_components/AttendantsClient.tsx",
    trecho: "Sem limite de conversas de ${a.name}",
  },
  {
    arquivo: "app/app/team/_components/AttendantsClient.tsx",
    trecho: "Recebe conversa a qualquer hora: ${a.name}",
  },
  {
    arquivo: "app/app/team/_components/AttendantsClient.tsx",
    trecho: "Disponibilidade de ${a.name}",
  },
  {
    arquivo: "app/admin/(protected)/cobranca/page.tsx",
    trecho: "cobrança: leitura falhou (${planos.error?.code ?? clientes.error?.code})",
  },
  {
    arquivo: "app/admin/(protected)/google/_form.tsx",
    trecho: "Última alteração em ${atualizadoEm}.",
  },
  {
    arquivo: "app/app/ai/agents/[id]/_actions.ts",
    trecho: "O rascunho foi salvo, mas o cadastro do agente não: ${r.erro}",
  },
  {
    arquivo: "app/app/ai/followups/[id]/_components/forms/MatchReplyForm.tsx",
    trecho: "Rótulo da regra ${index + 1}",
  },
  {
    arquivo: "app/app/operacao/relatorios/[dia]/page.tsx",
    trecho: "relatório do dia não lido: ${error.message}",
  },
  {
    arquivo: "app/app/products/page.tsx",
    trecho: "Não consegui ler o catálogo: ${error.message}",
  },
  {
    arquivo: "app/app/products/page.tsx",
    trecho: "Não consegui ler a fonte do catálogo: ${erroDaFonte.message}",
  },
  {
    arquivo: "app/app/team/_components/AttendantsClient.tsx",
    trecho: "Editar horário de ${a.name}",
  },
  {
    arquivo: "components/agenda/PainelDeMarcacao.tsx",
    trecho:
      'A agenda conectada ${fontesDefasadas[0]?.nome ?? ""} não atualiza desde ${fontesDefasadas[0]?.desde ?? "algum tempo"}. Os horários dela seguem bloqueados por precaução.',
  },
  {
    arquivo: "components/agenda/PainelDeMarcacao.tsx",
    trecho:
      "${fontesDefasadas.length} agendas conectadas não estão atualizando. Os horários delas seguem bloqueados por precaução.",
  },
  {
    arquivo: "components/ai/KnowledgeSourceCard.tsx",
    trecho: "há ${diffMin} min",
  },
  {
    arquivo: "components/ai/KnowledgeSourceCard.tsx",
    trecho: "há ${diffHr} h",
  },
  {
    arquivo: "components/ai/KnowledgeSourceCard.tsx",
    trecho: "há ${diffDay} d",
  },
  {
    arquivo: "components/theme/theme-toggle.tsx",
    trecho: "Tema: ${theme}. Cmd+Shift+L para alternar.",
  },
];

function fonteDe(arquivoRel: string): ts.SourceFile {
  const arquivo = join(RAIZ, arquivoRel);
  return ts.createSourceFile(
    arquivo,
    readFileSync(arquivo, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
}

/** Chaves literais (ou os ramos literais de um ternário) passadas a `t(...)`. */
function chavesEmT(arquivoRel: string): string[] {
  const valores: string[] = [];
  const coletar = (no: ts.Node): void => {
    if (ts.isStringLiteral(no) || ts.isNoSubstitutionTemplateLiteral(no)) {
      valores.push(no.text);
    }
    ts.forEachChild(no, coletar);
  };
  const visita = (no: ts.Node): void => {
    if (ts.isCallExpression(no) && ts.isIdentifier(no.expression) && no.expression.text === "t") {
      const arg = no.arguments[0];
      if (arg) coletar(arg);
    }
    ts.forEachChild(no, visita);
  };
  visita(fonteDe(arquivoRel));
  return valores;
}

/** Todo template literal com `${...}` do arquivo, como está no código. */
function templatesComInterpolacao(arquivoRel: string): string[] {
  const fonte = fonteDe(arquivoRel);
  const valores: string[] = [];
  const visita = (no: ts.Node): void => {
    if (ts.isTemplateExpression(no)) valores.push(no.getText(fonte));
    ts.forEachChild(no, visita);
  };
  visita(fonte);
  return valores;
}

function linhasComChave(bruto: string, chave: string): number {
  const prefixo = `${JSON.stringify(chave)}:`;
  return bruto.split("\n").filter((linha) => linha.trim().startsWith(prefixo)).length;
}

describe("#6630: textos montados na hora passam por t() com chave fixa", () => {
  it("o lote não é vazio e os arquivos existem (controle de não-vacuidade)", () => {
    expect(ARQUIVOS_DO_LOTE.length).toBe(10);
    expect(CHAVES_DO_LOTE.length).toBe(22);
    expect(MONTAGENS_ANTIGAS.length).toBe(20);
    for (const arquivo of ARQUIVOS_DO_LOTE) {
      expect(existsSync(join(RAIZ, arquivo)), arquivo).toBe(true);
    }
  });

  it("nenhuma das 20 montagens antigas sobrou como template com interpolação", () => {
    const sobrando: string[] = [];
    for (const { arquivo, trecho } of MONTAGENS_ANTIGAS) {
      for (const template of templatesComInterpolacao(arquivo)) {
        if (template.includes(trecho)) sobrando.push(`${arquivo}: ${template}`);
      }
    }
    expect(sobrando, `${sobrando.length} template(s) antigo(s) ainda montando texto na hora`).toEqual(
      [],
    );
  });

  it("cada chave está em t() no arquivo, em en.json, em fr.json e no dicionário (es)", () => {
    const en = JSON.parse(readFileSync(join(RAIZ, "lib/i18n/traducoes/en.json"), "utf8")) as Record<
      string,
      string
    >;
    const fr = JSON.parse(readFileSync(join(RAIZ, "lib/i18n/traducoes/fr.json"), "utf8")) as Record<
      string,
      string
    >;
    const usadas = new Set(ARQUIVOS_DO_LOTE.flatMap((arquivo) => chavesEmT(arquivo)));

    const faltando: string[] = [];
    for (const chave of CHAVES_DO_LOTE) {
      if (!usadas.has(chave)) faltando.push(`sem t(): ${JSON.stringify(chave)}`);
      if (!DICIONARIO[chave]?.es?.trim()) faltando.push(`sem es: ${JSON.stringify(chave)}`);
      if (!en[chave]?.trim()) faltando.push(`sem en: ${JSON.stringify(chave)}`);
      if (!fr[chave]?.trim()) faltando.push(`sem fr: ${JSON.stringify(chave)}`);
    }
    expect(faltando, `${faltando.length} chave(s) do lote fora de catálogo`).toEqual([]);
  });

  it("nenhuma chave do lote está repetida em en.json, fr.json ou no dicionário", () => {
    const en = readFileSync(join(RAIZ, "lib/i18n/traducoes/en.json"), "utf8");
    const fr = readFileSync(join(RAIZ, "lib/i18n/traducoes/fr.json"), "utf8");
    const dic = readFileSync(join(RAIZ, "lib/i18n/dicionario.ts"), "utf8");

    const duplicadas: string[] = [];
    for (const chave of CHAVES_DO_LOTE) {
      for (const [nome, bruto] of [
        ["en.json", en],
        ["fr.json", fr],
        ["dicionario.ts", dic],
      ] as const) {
        const veze = linhasComChave(bruto, chave);
        if (veze !== 1) duplicadas.push(`${nome}: ${JSON.stringify(chave)} aparece ${veze}x`);
      }
    }
    expect(duplicadas, `${duplicadas.length} chave(s) fora da conta de 1`).toEqual([]);
  });
});
