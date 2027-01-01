import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import type pg from "pg";

import { costCentsComDegrau, type TokenUsage } from "@/lib/agent-engine/edge/llm/pricing";
import { custoComPrecoDaInstalacao, precoDaInstalacao } from "@/lib/agent-engine/edge/llm/pricing-do-catalogo";
import type { ProviderRegistry } from "@/lib/agent-engine/edge/llm/providers";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";

/** O fornecedor soma instruções próprias quando há ferramentas. */
const ENTRADA_FIXA = 1000;
/** Menos que isto não dá uma resposta útil: a chamada não sai. */
const SAIDA_MINIMA = 256;
/** Só vale quando quem chama não disse quanto quer de resposta. */
const SAIDA_PADRAO = 4096;
const MILHAO = 1_000_000;

export type Envolver = (base: ProviderRegistry) => ProviderRegistry;

export interface Limite {
  envolver: Envolver;
  /**
   * Quanto saiu, em microdólares: zero quando nenhuma chamada saiu, e o previsto quando ela não declarou. `null`: só
   * a conta foi usada, e ela não declara.
   */
  gasto(): number | null;
  /** Alguma chamada não saiu porque não cabia no que restava. */
  recusou(): boolean;
}

type Params = Parameters<NonNullable<LanguageModelMiddleware["transformParams"]>>[0]["params"];

/**
 * O teto de um conjunto de chamadas. Cada uma só sai com o limite de saída que cabe no que resta depois do pior
 * caso da entrada: um token por byte, gravados no cache pelo preço maior. A conta passa direto: não
 * cobra por token e não aceita limite de saída.
 */
export function limitarGasto(db: Pick<pg.Pool, "query">, teto: number): Limite {
  let resta = teto;
  let chamou = false;
  let porConta = false;
  let recusou = false;

  const custos = async (provedor: string, modelo: string): Promise<((uso: TokenUsage) => number) | null> => {
    const doMotor = (uso: TokenUsage) => costCentsComDegrau(modelo, uso);
    const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    if (doMotor(zero) !== null) return (uso) => Math.ceil(doMotor(uso)! * 10_000);
    const preco = await precoDaInstalacao(db, modelo, provedor);
    return preco && ((uso) => Math.ceil(custoComPrecoDaInstalacao(preco, uso) * 10_000));
  };

  const recusar = (porque: string): never => {
    recusou = true;
    throw new Error(porque);
  };

  const middleware = (provedor: string, modelo: string): LanguageModelMiddleware => {
    const previstos = new WeakMap<object, number>();
    return {
      transformParams: async ({ params }): Promise<Params> => {
        chamou = true;
        const custo = await custos(provedor, modelo);
        if (!custo) return recusar("limite_de_custo: modelo sem preço conhecido");
        const entrada = Buffer.byteLength(JSON.stringify([params.prompt, params.tools ?? [], params.responseFormat ?? null])) + ENTRADA_FIXA;
        const previsto = (saida: number) => custo({ inputTokens: entrada, outputTokens: saida, cacheReadTokens: 0, cacheWriteTokens: entrada });
        const semSaida = previsto(0);
        const pediu = params.maxOutputTokens ?? SAIDA_PADRAO;
        const porMilhao = previsto(MILHAO) - semSaida;
        const cabem = porMilhao > 0 ? Math.floor(((resta - semSaida) * MILHAO) / porMilhao) : resta >= semSaida ? pediu : 0;
        const saida = Math.min(pediu, cabem);
        if (saida < Math.min(pediu, SAIDA_MINIMA)) return recusar("limite_de_custo: a chamada não cabe no que resta");
        const ajustado = { ...params, maxOutputTokens: saida };
        // Desconta antes de sair: outra chamada ao mesmo tempo já encontra o que sobra.
        const reservado = Math.min(previsto(saida), resta);
        resta -= reservado;
        previstos.set(ajustado, reservado);
        return ajustado;
      },
      wrapGenerate: async ({ doGenerate, params }) => {
        const feito = await doGenerate();
        const { inputTokens: e, outputTokens: s } = feito.usage;
        const custo = await custos(provedor, modelo);
        if (custo && e.total && s.total !== undefined) {
          resta += (previstos.get(params) ?? 0) - custo({
            inputTokens: e.total, outputTokens: s.total, cacheReadTokens: e.cacheRead ?? 0, cacheWriteTokens: e.cacheWrite ?? 0,
          });
        }
        return feito;
      },
    };
  };

  return {
    envolver: (base) =>
      Object.fromEntries(
        Object.entries(base).map(([provedor, fabrica]): [string, ProviderRegistry[string]] => [
          provedor,
          provedor === PROVEDOR_POR_ASSINATURA
            ? (...args) => {
                porConta = true;
                return fabrica(...args);
              }
            : (chave, modelo, ...resto) =>
                wrapLanguageModel({ model: fabrica(chave, modelo, ...resto) as Parameters<typeof wrapLanguageModel>[0]["model"], middleware: middleware(provedor, modelo) }),
        ]),
      ),
    gasto: () => (porConta && !chamou ? null : teto - resta),
    recusou: () => recusou,
  };
}
