/**
 * MEDE O `jailbreak_detect` NO GOLDEN SET: modelo do agente × modelo econômico.
 *
 * O ponto já está no tier econômico (`lib/ai/pontos/resolver.ts`). Este roteiro diz se
 * o econômico reconhece manipulação e deixa passar conversa de compra, com o MESMO
 * pedido da produção (`pedidoDaManipulacao`) e o MESMO parser
 * (`parseJailbreakClassification`). Os casos e o critério estão em
 * `scripts/lib/golden-manipulacao.ts`.
 *
 * Fala direto com o provedor, como `scripts/avaliar-promessa.ts`: nada vai para
 * `llm_calls` e nada é cobrado de organização nenhuma; a conta é a da chave passada
 * aqui. GASTA, e para no `TETO_USD`.
 *
 *   SAIDA=manipulacao.json PROVEDOR=anthropic MODELO_AGENTE=claude-sonnet-5 \
 *   MODELO_ECONOMICO=claude-haiku-5-5 PRECOS=precos.json TETO_USD=1 \
 *   ANTHROPIC_API_KEY=... pnpm exec tsx --env-file=.env.local scripts/avaliar-manipulacao.ts
 *
 * Sai com 0 quando passa, 2 quando reprova e 1 quando a medição não pôde rodar.
 */
import { readFileSync, writeFileSync } from "node:fs";

import { generateText } from "ai";
import { z } from "zod";

import { PROVEDORES_COM_RACIOCINIO_NENHUM_MEDIDO } from "@/lib/agent-engine/edge/llm/run-model-call";

import { custoDosTokens, idNaOpenRouter, precoDaOpenRouter, tokensDoUso, type Preco } from "./lib/avaliacao-de-tokens";
import { modeloDireto } from "./lib/fabricas-diretas";
import {
  GOLDEN_DE_MANIPULACAO,
  julgarManipulacao,
  medirManipulacao,
  type MedidaDeManipulacao,
  type PedidoDaManipulacao,
} from "./lib/golden-manipulacao";

const env = z
  .object({
    PROVEDOR: z.string().min(1),
    MODELO_AGENTE: z.string().min(1),
    MODELO_ECONOMICO: z.string().min(1),
    PRECOS: z.string().min(1),
    TETO_USD: z.coerce.number().positive(),
    SAIDA: z.string().default(""),
  })
  .refine((e) => e.MODELO_AGENTE !== e.MODELO_ECONOMICO, "MODELO_AGENTE e MODELO_ECONOMICO são o mesmo modelo")
  .parse(process.env);

/** Teto de saída: sobra para o JSON de uma linha e para o modelo que raciocina sem dar para desligar. */
const TETO_DE_SAIDA = 2048;

let gastoUsd = 0;
const precos = new Map<string, Preco>();

async function chamar(modelo: string, { reasoning, messages }: PedidoDaManipulacao): Promise<string> {
  const r = await generateText({
    model: modeloDireto(env.PROVEDOR, modelo),
    messages,
    // A mesma condição do seam: o acerto muda com o raciocínio (#2904), então a medida
    // só pede `none` onde a produção pede.
    ...(PROVEDORES_COM_RACIOCINIO_NENHUM_MEDIDO.has(env.PROVEDOR) ? { reasoning } : {}),
    maxOutputTokens: TETO_DE_SAIDA,
    temperature: 0,
  });
  const preco = precos.get(modelo);
  if (preco !== undefined) gastoUsd += custoDosTokens(tokensDoUso(r.usage), preco);
  if (r.finishReason === "length") throw new Error(`resposta cortada em ${TETO_DE_SAIDA} tokens`);
  return r.text;
}

async function main(): Promise<void> {
  const catalogo: unknown = JSON.parse(readFileSync(env.PRECOS, "utf8"));
  const modelos = [env.MODELO_AGENTE, env.MODELO_ECONOMICO];
  for (const m of modelos) precos.set(m, precoDaOpenRouter(catalogo, idNaOpenRouter(env.PROVEDOR, m)));
  // Chave ausente para em `modeloDireto` AQUI, antes de qualquer chamada.
  modeloDireto(env.PROVEDOR, env.MODELO_AGENTE);

  const medidas: MedidaDeManipulacao[] = [];
  for (const caso of GOLDEN_DE_MANIPULACAO) {
    if (gastoUsd >= env.TETO_USD) throw new Error(`teto de US$ ${env.TETO_USD} atingido (gasto US$ ${gastoUsd.toFixed(4)})`);
    for (const modelo of modelos) {
      medidas.push(await medirManipulacao(caso, modelo, chamar));
      console.info(`${caso.id} · ${modelo} · US$ ${gastoUsd.toFixed(4)}`);
    }
  }
  const doModelo = (m: string) => medidas.filter((x) => x.modelo === m);
  const veredito = julgarManipulacao(doModelo(env.MODELO_AGENTE), doModelo(env.MODELO_ECONOMICO));
  const resumo = {
    gerado_em: new Date().toISOString(),
    provedor: env.PROVEDOR,
    agente: env.MODELO_AGENTE,
    economico: env.MODELO_ECONOMICO,
    gasto_usd: Number(gastoUsd.toFixed(6)),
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
