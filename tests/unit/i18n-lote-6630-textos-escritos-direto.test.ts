import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";

/**
 * LOTE DA #6630 — OS TEXTOS ESCRITOS DIRETO PASSAM POR `t("chave")`.
 *
 * A issue listou textos de tela em português que NÃO passavam por `t()` com
 * chave fixa: escritos direto no componente, ou montados na hora. A auditoria
 * do espanhol só olhava quem já chamava `t()` — então estes vazavam em todos
 * os idiomas, e ninguém ficava vermelho.
 *
 * Este arquivo fecha o lote entregue. Ele tem dentes nos dois lados:
 *
 *   - o texto antigo não pode sobrar como literal FORA de `t()` nos arquivos
 *     do lote (no head anterior ao conserto, cada um deles estava lá — por
 *     isso o mesmo teste reprova a base);
 *   - cada chave nova precisa existir em `en.json`, em `fr.json` e na coluna
 *     `es` do `DICIONARIO`, e uma única vez em cada catálogo (chave repetida
 *     em objeto TypeScript quebra o tsc com TS1117; em JSON, o último vence
 *     em silêncio).
 *
 * O que ele NÃO cobre: os textos "montados na hora" que ainda dependem de
 * refatorar a montagem em outros arquivos (declarados na issue).
 */

const RAIZ = join(__dirname, "..", "..");

const ARQUIVOS_DO_LOTE = [
  "app/app/ai/followups/[id]/_components/forms/RepeatForm.tsx",
  "app/app/ai/followups/[id]/_components/nodes/nodeVisuals.ts",
  "app/app/integrations/amigo/_config.tsx",
  "app/app/metrics/_components/MetricsClient.tsx",
  "app/app/prospecting/_create-agent.tsx",
  "app/onboarding/testar/_client.tsx",
  "components/ai/EvolutionGaps.tsx",
  "components/app/ImpersonateBanner.tsx",
  "components/contacts/ImportWhatsAppLabelsDialog.tsx",
  "components/shell/TenantSwitcher.tsx",
];

/** As chaves que o lote passou a usar, uma por texto entregue. */
const CHAVES_DO_LOTE = [
  "Informe um número de 1 a 20.",
  "Configure esta mensagem.",
  "Configure esta etapa.",
  "Ligar para {{contact.name}}",
  "Configuração salva. Amigo é a agenda principal.",
  "Configuração salva. Confira unidade e fuso e ative a agenda em uma ação separada.",
  "Não consegui carregar o desempenho",
  "Não foi possível selecionar o agente salvo.",
  "Oi! Vocês atendem hoje? Queria saber o preço.",
  "Não foi possível encerrar o acompanhamento. Tente novamente.",
  "Não foi possível importar as etiquetas agora.",
  "Saia do acompanhamento para trocar de organização",
  "Escolher a etapa de cada passo",
  "Abrir a base de conhecimento",
  "Abrir os roteadores",
  "Conferir a conexão de IA",
  "{nomes} é exceção: ele só pode apontar para a etapa de fechamento ou de perda do funil. Se o seu funil não tem essas etapas, isso é com quem instalou o sistema.",
  "{nomes} são exceção: eles só podem apontar para a etapa de fechamento ou de perda do funil. Se o seu funil não tem essas etapas, isso é com quem instalou o sistema.",
  'No funil "{funil}", {n} passo do atendimento não tem etapa correspondente: {passos}. Quando o agente chega em um desses passos, o card do cliente não se move — ele fica onde está. Às vezes isso é proposital: nem todo funil precisa de uma etapa para cada passo. Mas se você esperava ver esses clientes andarem sozinhos no quadro, é aqui que falta o vínculo — e você mesmo escolhe, passo a passo, para qual etapa o card vai.',
  'No funil "{funil}", {n} passos do atendimento não têm etapa correspondente: {passos}. Quando o agente chega em um desses passos, o card do cliente não se move — ele fica onde está. Às vezes isso é proposital: nem todo funil precisa de uma etapa para cada passo. Mas se você esperava ver esses clientes andarem sozinhos no quadro, é aqui que falta o vínculo — e você mesmo escolhe, passo a passo, para qual etapa o card vai.',
  "{n} pergunta de cliente não encontrou resposta nos seus materiais. São os assuntos que ainda faltam escrever — cada um deles é uma conversa em que o agente teve que improvisar ou passar adiante.",
  "{n} perguntas de clientes não encontraram resposta nos seus materiais. São os assuntos que ainda faltam escrever — cada um deles é uma conversa em que o agente teve que improvisar ou passar adiante.",
  "Destas, {n} chegou perto: havia material parecido, mas não parecido o bastante para o agente arriscar usar. Aqui o conteúdo provavelmente já existe — só está escrito com palavras diferentes das que o cliente usa. Vale reescrever esses materiais com as perguntas do jeito que chegam.",
  "Destas, {n} chegaram perto: havia material parecido, mas não parecido o bastante para o agente arriscar usar. Aqui o conteúdo provavelmente já existe — só está escrito com palavras diferentes das que o cliente usa. Vale reescrever esses materiais com as perguntas do jeito que chegam.",
  "Em {n} conversa o agente não soube para qual atendimento encaminhar e usou o atendimento padrão. Se isso se repete, falta cadastrar esse assunto no roteador do seu número.",
  "Em {n} conversas o agente não soube para qual atendimento encaminhar e usou o atendimento padrão. Se isso se repete, falta cadastrar esse assunto no roteador do seu número.",
  "Em {n} conversa a leitura falhou por problema técnico, e ela caiu no atendimento padrão. Isso não é configuração: é a IA que não respondeu na hora. Se o número for alto, vale conferir a conexão com o provedor de IA.",
  "Em {n} conversas a leitura falhou por problema técnico, e ela caiu no atendimento padrão. Isso não é configuração: é a IA que não respondeu na hora. Se o número for alto, vale conferir a conexão com o provedor de IA.",
  "toda pergunta encontrou resposta nos seus materiais",
  "toda conversa achou para onde ir",
  "todo passo do atendimento tem uma etapa do funil que o recebe",
  "ninguém consultou sua base de conhecimento",
  "nenhuma conversa foi encaminhada",
  "você ainda não tem nenhum funil montado",
  "Ainda não dá para dizer se algo está travando: {motivos}. Volte aqui depois que seu agente tiver atendido.",
  "Nada travando neste período: {partes}.",
  "Uma ressalva: {motivos} — sobre isso não dá para dizer nem que está bem nem que está mal.",
];

/** Os literais que, no head anterior, apareciam crus (fora de `t()`). */
const TEXTOS_QUE_NAO_PODEM_SOBRAR = [
  "Informe um número de 1 a 20.",
  "Configure esta mensagem.",
  "Configure esta etapa.",
  "Ligar para {{contact.name}}",
  "Configuração salva. Amigo é a agenda principal.",
  "Configuração salva. Confira unidade e fuso e ative a agenda em uma ação separada.",
  "Não consegui carregar o desempenho",
  "Não foi possível selecionar o agente salvo.",
  "Oi! Vocês atendem hoje? Queria saber o preço.",
  "Não foi possível encerrar o acompanhamento. Tente novamente.",
  "Não foi possível importar as etiquetas agora.",
  "Saia do acompanhamento para trocar de organização",
  "passo do atendimento não tem",
  "passos do atendimento não têm",
  "pergunta de cliente não encontrou",
  "perguntas de clientes não encontraram",
  "chegou perto",
  "chegaram perto",
  "conversa a leitura falhou",
  "conversas a leitura falhou",
  "ele só pode apontar",
  "eles só podem apontar",
  "é exceção",
  "são exceção",
  "toda pergunta encontrou resposta nos seus materiais",
  "toda conversa achou para onde ir",
  "todo passo do atendimento tem uma etapa do funil que o recebe",
  "ninguém consultou sua base de conhecimento",
  "nenhuma conversa foi encaminhada",
  "você ainda não tem nenhum funil montado",
  "Escolher a etapa de cada passo",
  "Abrir a base de conhecimento",
  "Abrir os roteadores",
  "Conferir a conexão de IA",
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

function dentroDeT(no: ts.Node): boolean {
  for (let p = no.parent; p; p = p.parent) {
    if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === "t") {
      return true;
    }
  }
  return false;
}

/** Literais que entram numa chamada `t(...)` deste arquivo. */
function chavesEmT(arquivoRel: string): string[] {
  const valores: string[] = [];
  const visita = (no: ts.Node): void => {
    if (ts.isCallExpression(no) && ts.isIdentifier(no.expression) && no.expression.text === "t") {
      const arg = no.arguments[0];
      if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
        valores.push(arg.text);
      }
    }
    ts.forEachChild(no, visita);
  };
  visita(fonteDe(arquivoRel));
  return valores;
}

/** Literais do arquivo que NÃO estão dentro de uma chamada `t(...)`. */
function literaisForaDeT(arquivoRel: string): string[] {
  const valores: string[] = [];
  const visita = (no: ts.Node): void => {
    if (
      (ts.isStringLiteral(no) || ts.isNoSubstitutionTemplateLiteral(no)) &&
      !dentroDeT(no)
    ) {
      valores.push(no.text);
    }
    ts.forEachChild(no, visita);
  };
  visita(fonteDe(arquivoRel));
  return valores;
}

function linhasComChave(bruto: string, chave: string): number {
  const prefixo = `${JSON.stringify(chave)}:`;
  return bruto.split("\n").filter((linha) => linha.trim().startsWith(prefixo)).length;
}

describe("#6630: textos escritos direto passam por t() com chave em en/es/fr", () => {
  it("o lote não é vazio e os arquivos existem (controle de não-vacuidade)", () => {
    expect(CHAVES_DO_LOTE.length).toBe(37);
    expect(TEXTOS_QUE_NAO_PODEM_SOBRAR.length).toBeGreaterThan(30);
    for (const arquivo of ARQUIVOS_DO_LOTE) {
      expect(existsSync(join(RAIZ, arquivo)), arquivo).toBe(true);
    }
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

  it("nenhum texto do lote sobrou como literal cru fora de t()", () => {
    const proibidos = new Set(TEXTOS_QUE_NAO_PODEM_SOBRAR);
    const sobrando: string[] = [];
    for (const arquivo of ARQUIVOS_DO_LOTE) {
      for (const texto of literaisForaDeT(arquivo)) {
        if (proibidos.has(texto)) sobrando.push(`${arquivo}: ${JSON.stringify(texto)}`);
      }
    }
    expect(sobrando, `${sobrando.length} texto(s) em português fora de t()`).toEqual([]);
  });
});
