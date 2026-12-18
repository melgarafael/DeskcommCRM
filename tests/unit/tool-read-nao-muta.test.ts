import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { amigoOperations, isAmigoMutation } from "@/lib/amigo/contracts";
import {
  ferramentaCatalogoFeegow,
  permissoesCatalogoFeegow,
  permissoesDeAtendimentoFeegow,
} from "@/lib/feegow/permissoes";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalogo";

/**
 * UMA TOOL QUE GRAVA NO BANCO É ESCRITA, DIGA ELA O QUE DISSER.
 *
 * ## O buraco que este teste fecha
 *
 * `category` decide DUAS coisas por caminhos que parecem independentes e não são:
 *
 *  - o runtime monta o gate de escopo de funil com `ehEscrita: def.category === "write"`
 *    (`lib/ai/runtime/tools.ts:88`);
 *  - o gate de vacuidade cobra classificação em `ALVO_DE_FUNIL` varrendo
 *    `TOOL_CATALOG.filter((t) => t.category === "write")`
 *    (`tests/unit/escopo-de-funil.test.ts:268,281`).
 *
 * É o **mesmo predicado**. Uma escrita declarada `read` por engano é invisível para os
 * dois AO MESMO TEMPO — não há segunda opinião, por construção. E o desfecho é o caro:
 * o dono liga a capacidade na tela, o modelo gasta a chamada, o veredito não sai porque
 * o gate nem roda, e nada é gravado nem reclamado.
 *
 * Duas checagens com o mesmo predicado não são duas.
 *
 * ## A segunda opinião vem do COMPORTAMENTO, não da declaração
 *
 * Se o handler chama `.insert/.update/.delete/.upsert`, ele escreve — independente do
 * que a entrada de catálogo afirma. É um predicado genuinamente independente: vem do
 * corpo, não do campo. Precedente de varredura no repo:
 * `tests/unit/cron-audita-so-quando-ha-efeito.test.ts`.
 *
 * ## ⚠️ O LIMITE, escrito para não virar furo com aparência de cobertura
 *
 * Pega mutação **INLINE** no corpo do handler — que é o caso provável de quem escreve
 * tool nova. **NÃO pega a delegada**: o padrão deste repo é fachada fina
 * (`handler` chama `xHandler` de outro módulo), e ali a mutação não aparece no corpo.
 * Fechar isso exigiria seguir a cadeia de chamadas, que é outra ordem de custo.
 *
 * Escrito, é limite. Não escrito, seria furo com cara de cobertura.
 *
 * Nasce VERDE: medido em 53 definições, zero suspeitas. Instalar guarda no dia em que
 * ela já está satisfeita é o único momento barato — catraca que nasce vermelha precisa
 * congelar dívida antes de valer.
 */
const RAIZ = process.cwd();
const DIR = path.join(RAIZ, "lib/mcp/tools");

/** Infra do catálogo — não declaram tools. */
const NAO_SAO_DOMINIO = new Set([
  "index.ts", "catalog.ts", "catalogo-servido.ts", "pacotes.ts",
  "selecao-por-pacote.ts", "types.ts", "audit.ts", "recusa-para-o-modelo.ts", "tipos.ts",
]);

const MUTA = /\.(insert|update|delete|upsert)\s*\(/;

interface Definicao {
  name: string;
  category: string;
  corpo: string;
  arquivo: string;
}

function definicoesEstaticas(blocos: string[], arquivo: string): Definicao[] {
  return blocos.flatMap((corpo) => {
    const name = /name:\s*"([^"]+)"/.exec(corpo)?.[1];
    const category = /category:\s*"(\w+)"/.exec(corpo)?.[1];
    return name && category ? [{ name, category, corpo, arquivo }] : [];
  });
}

function definicoesFeegow(texto: string, arquivo: string): Definicao[] {
  const catalogo = texto.indexOf("const ferramentasCatalogo:");
  const atendimento = texto.indexOf("function leituraFeegow");
  const lista = texto.indexOf("export const feegowTools:");
  if (catalogo < 0 || atendimento <= catalogo || lista <= atendimento) {
    throw new Error("A varredura não encontrou as fábricas e a lista de ferramentas do Feegow.");
  }

  // A segunda fábrica recebe callbacks. Inclua seus corpos na varredura.
  const fabricas = [
    { corpo: texto.slice(catalogo, atendimento), permissoes: permissoesCatalogoFeegow },
    { corpo: texto.slice(atendimento, lista), permissoes: permissoesDeAtendimentoFeegow },
  ];
  const geradas = fabricas.flatMap(({ corpo, permissoes }) => {
    const category = /category:\s*"(\w+)"/.exec(corpo)?.[1];
    if (!category) return [];
    return permissoes.map(([operacao]) => ({
      name: ferramentaCatalogoFeegow(operacao),
      category,
      corpo,
      arquivo,
    }));
  });
  return [
    ...geradas,
    ...definicoesEstaticas(texto.slice(lista).split(/^ {2}(?=\{\s*name:)/m), arquivo),
  ];
}

function definicoesDeTool(): Definicao[] {
  const achadas: Definicao[] = [];
  for (const arquivo of readdirSync(DIR)) {
    if (!arquivo.endsWith(".ts") || arquivo.endsWith(".test.ts")) continue;
    if (NAO_SAO_DOMINIO.has(arquivo)) continue;
    const txt = readFileSync(path.join(DIR, arquivo), "utf8");
    // Cada `export const x: McpToolDefinition` abre um bloco que vai até o próximo.
    if (arquivo === "feegow.ts") {
      achadas.push(...definicoesFeegow(txt, arquivo));
    } else {
      achadas.push(...definicoesEstaticas(txt.split(/(?=export const \w+: McpToolDefinition)/), arquivo));
    }
  }
  // Ferramentas de FÁBRICA: `amigo.ts` monta uma tool por operação em
  // `operationTool`, com nome em template — o split acima não as enxerga. O
  // corpo varrido é o da fábrica inteira, e a categoria vem do mesmo predicado
  // que a fábrica usa (`isAmigoMutation`), para cada operação.
  const amigo = readFileSync(path.join(DIR, "amigo.ts"), "utf8");
  const fabrica = amigo.slice(amigo.indexOf("function operationTool("), amigo.indexOf("const linkPatient"));
  for (const operation of amigoOperations) {
    achadas.push({
      name: `crm_amigo_${operation}`,
      category: isAmigoMutation(operation) ? "write" : "read",
      corpo: fabrica,
      arquivo: "amigo.ts",
    });
  }
  return achadas;
}

describe("tool declarada read não grava no banco", () => {
  const definicoes = definicoesDeTool();

  it("CONTROLE: a varredura vê todas as tools do catálogo", () => {
    // Compare os nomes para detectar entradas omitidas ou contadas em duplicidade.
    expect(definicoes.map(({ name }) => name).sort()).toEqual(
      TOOL_CATALOG.map(({ name }) => name).sort(),
    );
  });

  it("CONTROLE: o detector reconhece mutação quando ela existe", () => {
    // Exercita o predicado, não só a varredura — os dois instrumentos deste arquivo
    // precisam de controle próprio, senão um deles pode morrer sozinho.
    expect(MUTA.test('await ctx.supabase.from("x").insert({ a: 1 })')).toBe(true);
    expect(MUTA.test('await ctx.supabase.from("x").update({ a: 1 })')).toBe(true);
    expect(MUTA.test('await ctx.supabase.from("x").delete()')).toBe(true);
    expect(MUTA.test('await ctx.supabase.from("x").select("a")')).toBe(false);
  });

  it("nenhuma tool `read` tem insert/update/delete no corpo do handler", () => {
    const suspeitas = definicoes
      .filter((d) => d.category === "read" && MUTA.test(d.corpo))
      .map((d) => `${d.arquivo} → ${d.name}`);

    expect(
      suspeitas,
      "Tool declarada `read` grava no banco. `category` alimenta o MESMO predicado no " +
        "runtime (ehEscrita) e no gate de vacuidade do escopo de funil — uma escrita " +
        "declarada read é invisível para os dois ao mesmo tempo, e o sintoma é o dono " +
        "ligar a capacidade, o modelo gastar a chamada e nada acontecer. Corrija a " +
        "`category` para `write` e classifique em ALVO_DE_FUNIL.",
    ).toEqual([]);
  });
});
