/**
 * O PADRÃO DA OPENAI PASSA A SER O GPT-6.1-TERRA — E NENHUM CAMINHO FICA SEM MODELO.
 *
 * O padrão do provedor não mora no TypeScript: mora em `ai_models.is_default_for_provider`,
 * que o `baseline.sql` semeia (migration 0104) e o onboarding lê pelo
 * `escolherModeloDoProvedor`. Este arquivo mede as duas pontas que a troca pode quebrar:
 *
 *   1. o `baseline.sql` é o ÚNICO arquivo que o kit self-host aplica (`install.sh` em banco
 *      novo, `update.sh` reaplicando em banco existente). Migration sem apêndice no baseline
 *      não chega a quem roda o produto — o padrão continuaria no gpt-5.6-terra;
 *   2. trocar o padrão tem de ser CONDICIONAL: a limpeza do padrão antigo só pode acontecer
 *      quando o gpt-6.1-terra existe no catálogo. Sem essa guarda, uma instalação cujo
 *      catálogo ainda não tenha a linha (ou que a tenha depreciado) ficaria com a OpenAI
 *      SEM padrão nenhum — a tela abriria sem modelo pré-selecionado.
 *
 * E o fallback que o produto já tem fica preso aqui: sem curado, `escolherModeloDoProvedor`
 * cai no mais barato que serve ferramentas. É o que garante que "trocar o padrão" nunca
 * vire "ficar sem modelo".
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { escolherModeloDoProvedor, type ModeloDoCatalogo } from "@/lib/ai/agents/escolher-modelo";
import { ehVarianteEmLote } from "@/lib/ai/catalogo/variante-em-lote";

const RAIZ = process.cwd();
const BASELINE = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8");
const MIGRATION = join(
  RAIZ,
  "supabase",
  "migrations",
  "20261205130000_9655_modelo_padrao_da_openai_gpt_6_1_terra.sql",
);

/** O corpo da migration, sem comentário — a comparação com o baseline é de SQL. */
function semComentarios(sql: string): string {
  return sql
    .split("\n")
    .filter((linha) => !linha.trim().startsWith("--"))
    .join("\n");
}

function normalizar(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

/**
 * O padrão da OpenAI depois de aplicar o arquivo inteiro, na ordem em que as
 * instruções aparecem: a última que marca `is_default_for_provider = true` para
 * `provider = 'openai'` é a que vale.
 */
function padraoDaOpenAI(sql: string): string | null {
  let atual: string | null = null;
  for (const instrucao of semComentarios(sql).split(";")) {
    if (!/update\s+public\.ai_models/i.test(instrucao)) continue;
    if (!/is_default_for_provider\s*=\s*true/i.test(instrucao)) continue;
    const casou = /provider\s*=\s*'openai'[\s\S]{0,80}?model_id\s*=\s*'([^']+)'/.exec(instrucao);
    if (casou) atual = casou[1]!;
  }
  return atual;
}

/** O catálogo da OpenAI como o baseline o semeia (todos com ferramentas, 0104/0646/9031). */
function catalogoDaOpenAINoSql(sql: string): ModeloDoCatalogo[] {
  const ids = [...sql.matchAll(/\(\s*'openai',\s*'([^']+)'/g)].map((m) => m[1]!);
  return [...new Set(ids)].map((model_id) => ({
    model_id,
    supports_tools: true,
    input_price_per_million_cents: 200,
    output_price_per_million_cents: 1200,
  }));
}

describe("modelo padrão da OpenAI", () => {
  it("o baseline marca o gpt-6.1-terra como padrão da OpenAI", () => {
    const padrao = padraoDaOpenAI(BASELINE);
    expect(
      padrao,
      "o `supabase/baseline.sql` ainda deixa o padrão da OpenAI no gpt-5.6-terra: " +
        "o kit self-host aplica SÓ o baseline, então a troca só chega em quem instala " +
        "ou atualiza quando o apêndice entra nele",
    ).toBe("gpt-6.1-terra");
  });

  it("a troca está no baseline, não só na migration", () => {
    expect(
      existsSync(MIGRATION),
      "a migration da troca do padrão da OpenAI não existe — sem ela não há fonte da verdade " +
        "para o Supabase CLI, só o apêndice",
    ).toBe(true);
    const corpoDaMigration = normalizar(semComentarios(readFileSync(MIGRATION, "utf8")));
    expect(
      normalizar(semComentarios(BASELINE)).includes(corpoDaMigration),
      "o corpo da migration não aparece no `supabase/baseline.sql`: quem instala pelo kit " +
        "self-host continua nascendo no gpt-5.6-terra",
    ).toBe(true);
  });

  it("a limpeza do padrão antigo só acontece quando o gpt-6.1-terra existe no catálogo", () => {
    const migration = semComentarios(readFileSync(MIGRATION, "utf8"));
    const limpeza =
      /update\s+public\.ai_models\s+set\s+is_default_for_provider\s*=\s*false[\s\S]*?;/.exec(
        migration,
      )?.[0];
    expect(
      limpeza,
      "a migration não tem a instrução que desmarca o padrão antigo da OpenAI",
    ).toBeDefined();
    expect(
      /exists\s*\(\s*select\s+1\s+from\s+public\.ai_models/i.test(limpeza!) &&
        /'gpt-6\.1-terra'/.test(limpeza!) &&
        /deprecated_at\s+is\s+null/i.test(limpeza!),
      "a limpeza do padrão antigo não é condicional ao gpt-6.1-terra vigente: numa instalação " +
        "cujo catálogo ainda não tenha a linha, a OpenAI ficaria SEM padrão nenhum e a tela " +
        "abriria sem modelo pré-selecionado",
    ).toBe(true);
  });

  it("sem curado, a escolha do agente cai no automático — nunca fica sem modelo", () => {
    const catalogo = catalogoDaOpenAINoSql(BASELINE);
    expect(catalogo.length, "o baseline não semeia nenhum modelo da OpenAI").toBeGreaterThan(5);
    const escolha = escolherModeloDoProvedor(catalogo);
    expect(
      escolha.escolhido,
      "o catálogo da OpenAI ficaria sem nenhum modelo que o agente consiga usar — " +
        "o fallback do onboarding não existe",
    ).toBe(true);
    expect(escolha).toMatchObject({ escolhido: true, origem: "automatico" });
  });

  it("o padrão do baseline é um modelo que o agente consegue usar", () => {
    const padrao = padraoDaOpenAI(BASELINE);
    expect(padrao, "o baseline não marca padrão nenhum para a OpenAI").not.toBeNull();
    const escolha = escolherModeloDoProvedor(
      catalogoDaOpenAINoSql(BASELINE).map((m) => ({
        ...m,
        is_default_for_provider: m.model_id === padrao,
      })),
    );
    expect(
      escolha,
      `o padrão ${String(padrao)} não é servível pelo agente (sem ferramentas ou variante :batch)`,
    ).toEqual({ escolhido: true, modelId: padrao, origem: "curado" });
    expect(ehVarianteEmLote(padrao)).toBe(false);
  });
});
