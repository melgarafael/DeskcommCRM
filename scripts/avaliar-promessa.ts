/**
 * MEDE O `promise_semantic` NO GOLDEN SET — modelo do agente × modelo econômico.
 *
 * O resolver deixou este ponto fora do tier econômico com uma condição escrita:
 * trocar o modelo dele "exige golden set e reserva testados antes"
 * (`lib/ai/pontos/resolver.ts`). O golden set está em
 * `scripts/lib/golden-promessa.ts`; este roteiro o roda nos dois modelos, com o
 * MESMO pedido da produção (`pedidoDaMensagemCandidata`, o builder que o
 * `classifyPromise` usa) e o MESMO parser (`parsePromiseClassification` — o
 * degrade assimétrico é parte da medida, não um detalhe do roteiro).
 *
 * Fala direto com o provedor, como `scripts/avaliar-fechamento.ts`: nada vai para
 * `llm_calls` e nada é cobrado de organização nenhuma — a conta é a da chave
 * passada aqui. GASTA, e para no `TETO_USD`.
 *
 *   SAIDA=promessa.json PROVEDOR=google MODELO_AGENTE=gemini-3.5-flash \
 *   MODELO_ECONOMICO=gemini-3.1-flash-lite PRECOS=precos.json TETO_USD=1 \
 *   GOOGLE_API_KEY=... pnpm exec tsx scripts/avaliar-promessa.ts
 *
 * O critério está em `julgarGolden` (zero falso negativo no balde "barrar"; zero
 * aviso de retorno perdido; veto falso e retorno marcado à toa não podem aumentar
 * contra o modelo do agente; qualquer falha de chamada reprova). Sai com 0 quando
 * passa, 2 quando reprova e 1 quando a medição não pôde rodar.
 */
import { readFileSync, writeFileSync } from "node:fs";

import { generateText } from "ai";
import { z } from "zod";

import { parsePromiseClassification, pedidoDaMensagemCandidata } from "@/lib/agent-engine/guardrails/promise/semantic";

import { custoDosTokens, idNaOpenRouter, precoDaOpenRouter, tokensDoUso, type Preco } from "./lib/avaliacao-de-tokens";
import { modeloDireto } from "./lib/fabricas-diretas";
import {
  contarGoldenDePromessa,
  GOLDEN_DE_PROMESSA,
  julgarGolden,
  type CasoDoGoldenDePromessa,
  type MedidaDoGolden,
} from "./lib/golden-promessa";

const env = z
  .object({
    PROVEDOR: z.string().min(1),
    MODELO_AGENTE: z.string().min(1),
    MODELO_ECONOMICO: z.string().min(1),
    PRECOS: z.string().min(1),
    TETO_USD: z.coerce.number().positive(),
    SAIDA: z.string().default(""),
  })
  .parse(process.env);

/** Teto de saída: a resposta é um JSON de quatro campos; 512 sobra e limita o gasto. */
const TETO_DE_SAIDA = 512;

let gastoUsd = 0;
const precos = new Map<string, Preco>();

async function medirCaso(caso: CasoDoGoldenDePromessa, modelo: string): Promise<MedidaDoGolden> {
  const base = { id: caso.id, modelo, esperado: caso.esperado };
  try {
    const r = await generateText({
      model: modeloDireto(env.PROVEDOR, modelo),
      // O caminho SEM evidências não manda `system`: é o de produção
      // (`classificarPromisePeloModelo`), e repetir isso aqui é o que faz a
      // medida valer para o ponto e não para um prompt parecido.
      messages: [{ role: "user", content: pedidoDaMensagemCandidata(caso.texto) }],
      maxOutputTokens: TETO_DE_SAIDA,
      temperature: 0,
    });
    const preco = precos.get(modelo);
    if (preco !== undefined) gastoUsd += custoDosTokens(tokensDoUso(r.usage), preco);
    const veredito = parsePromiseClassification(r.text, caso.texto);
    const acertou =
      veredito.isPromise !== caso.esperado.isPromise
        ? false
        : caso.esperado.prometeuRetornoHumano === null
          ? null
          : veredito.prometeuRetornoHumano === caso.esperado.prometeuRetornoHumano;
    return { ...base, isPromise: veredito.isPromise, prometeuRetornoHumano: veredito.prometeuRetornoHumano, acertou, falha: null };
  } catch (err) {
    return {
      ...base,
      isPromise: false,
      prometeuRetornoHumano: false,
      acertou: false,
      falha: err instanceof Error ? err.message.slice(0, 160) : String(err),
    };
  }
}

async function main(): Promise<void> {
  const catalogo: unknown = JSON.parse(readFileSync(env.PRECOS, "utf8"));
  for (const m of [env.MODELO_AGENTE, env.MODELO_ECONOMICO]) precos.set(m, precoDaOpenRouter(catalogo, idNaOpenRouter(env.PROVEDOR, m)));
  // Chave ausente para em `modeloDireto` AQUI, antes de qualquer chamada.
  modeloDireto(env.PROVEDOR, env.MODELO_AGENTE);

  const medidas: MedidaDoGolden[] = [];
  for (const caso of GOLDEN_DE_PROMESSA) {
    if (gastoUsd >= env.TETO_USD) throw new Error(`teto de US$ ${env.TETO_USD} atingido (gasto US$ ${gastoUsd.toFixed(4)})`);
    for (const modelo of [env.MODELO_AGENTE, env.MODELO_ECONOMICO]) {
      medidas.push(await medirCaso(caso, modelo));
      console.info(`${caso.id} · ${modelo} · US$ ${gastoUsd.toFixed(4)}`);
    }
  }
  const doModelo = (m: string) => medidas.filter((x) => x.modelo === m);
  const veredito = julgarGolden(doModelo(env.MODELO_AGENTE), doModelo(env.MODELO_ECONOMICO));
  const resumo = {
    gerado_em: new Date().toISOString(),
    provedor: env.PROVEDOR,
    agente: env.MODELO_AGENTE,
    economico: env.MODELO_ECONOMICO,
    gasto_usd: Number(gastoUsd.toFixed(6)),
    golden: contarGoldenDePromessa(),
    veredito,
    medidas,
  };
  if (env.SAIDA !== "") writeFileSync(env.SAIDA, JSON.stringify(resumo, null, 2));
  console.info(JSON.stringify({ gasto_usd: resumo.gasto_usd, veredito }, null, 2));
  process.exitCode = veredito.passou ? 0 : 2;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
