import { z } from "zod";

import type { createAdminClient } from "@/lib/supabase/admin";

import type { LinhaDeCatalogo } from "./openrouter";

export const FONTE_MODELS_DEV = "models.dev";

const modelo = z.object({
  id: z.string().regex(/^[a-zA-Z0-9._-]+$/),
  name: z.string().trim().min(1),
  description: z.string().optional(),
  tool_call: z.boolean(),
  type: z.string().optional(),
  status: z.string().optional(),
  modalities: z.object({ input: z.array(z.string()), output: z.array(z.string()) }),
  limit: z.object({ context: z.number().int().nonnegative().optional() }),
  cost: z
    .object({
      input: z.number().nonnegative().optional(),
      output: z.number().nonnegative().optional(),
    })
    .optional(),
});
const provedor = z.object({ models: z.record(z.string(), modelo) });
/**
 * OS FABRICANTES QUE O AGREGADOR PUBLICA NO MESMO FORMATO.
 *
 * A lista é fechada de propósito: o `models.dev` publica 330 provedores, a
 * maioria gateways que revendem o mesmo modelo com outro id. Deixar o schema
 * aberto encheria `ai_models` de `gemini-3.6-flash` de três gateways diferentes,
 * e o seletor de agente passaria a oferecer o mesmo modelo três vezes, com
 * preços diferentes e nenhum jeito de saber qual é o do fabricante.
 *
 * `google` entrou depois: o agregador publica 36 modelos Gemini com
 * preço por milhão, `tool_call` e modalidades — medido em 2026-12-12 em
 * `https://models.dev/api.json`. Sem ele, o self-hoster só via Gemini novo
 * quando saísse uma release com migration, que é exatamente o problema que este
 * módulo existe para resolver.
 */
const catalogo = z.object({
  openai: provedor.optional(),
  anthropic: provedor.optional(),
  google: provedor.optional(),
});

/**
 * IDs do endpoint NATIVO, sem converter os aliases de um gateway em nomes do fabricante.
 *
 * Cada fabricante é OPCIONAL: o agregador publica o que tem, e um payload sem
 * `google` (ou sem `anthropic`) não pode derrubar a sincronização inteira — foi
 * assim que a prova pela tela reprovou a primeira versão deste módulo, com um
 * payload de dois fabricantes. A lista continua fechada: chave de gateway que
 * não esteja no schema é descartada. Fabricante presente e vazio é problema do
 * CHAMADOR (`sincronizarModelosNativos` reprova), não do tradutor: aqui `[]` é
 * resposta legítima e o filtro de aposentadoria/ferramentas pode zerar tudo.
 */
export function traduzirCatalogoNativo(resposta: unknown): LinhaDeCatalogo[] {
  const validado = catalogo.parse(resposta);
  return Object.entries(validado).flatMap(([provider, dados]) => {
    if (dados === undefined) return [];
    const linhas = Object.entries(dados.models).flatMap(([id, m]): LinhaDeCatalogo[] => {
      if (id !== m.id) throw new Error("catalogo_nativo_id_divergente");
      if (
        m.status === "deprecated" ||
        (m.type !== undefined && m.type !== "chat") ||
        !m.tool_call ||
        !m.modalities.input.includes("text") ||
        !m.modalities.output.includes("text")
      )
        return [];
      return [
        {
          provider,
          model_id: m.id,
          display_name: m.name,
          description: m.description?.slice(0, 300) ?? null,
          context_window: m.limit.context || null,
          input_price_per_million_cents:
            m.cost?.input === undefined ? null : Math.ceil(m.cost.input * 100),
          output_price_per_million_cents:
            m.cost?.output === undefined ? null : Math.ceil(m.cost.output * 100),
          supports_tools: m.tool_call,
          supports_vision: m.modalities.input.includes("image"),
          source: FONTE_MODELS_DEV,
        },
      ];
    });
    return linhas;
  });
}

/**
 * Catálogo público: https://github.com/anomalyco/models.dev#api.
 * Só acrescenta modelos. Ausência num agregador não confirma aposentadoria no
 * fabricante; conflito preserva inclusive curadoria e depreciação manuais.
 */
export async function sincronizarModelosNativos(
  admin: ReturnType<typeof createAdminClient>,
  buscar: () => Promise<unknown> = buscarCatalogoNativo,
) {
  const resposta = await buscar();
  const linhas = traduzirCatalogoNativo(resposta);
  const bruto = (resposta ?? {}) as Record<string, unknown>;
  const vieram = ["openai", "anthropic", "google"].filter((p) => bruto[p] !== undefined);
  // Piso de sanidade: fabricante AUSENTE no agregador é ausência dele (a prova
  // pela tela manda um payload de dois fabricantes e precisa passar); fabricante
  // PRESENTE e sem nenhum modelo utilizável significa que o vocabulário mudou —
  // aí gravar o resto seria publicar meia descoberta como sucesso.
  if (
    linhas.length === 0 ||
    vieram.some((provider) => !linhas.some((linha) => linha.provider === provider))
  ) {
    throw new Error("catalogo_nativo_vazio");
  }
  const agora = new Date().toISOString();
  const { data, error } = await admin
    .from("ai_models")
    .upsert(
      linhas.map((linha) => ({ ...linha, synced_at: agora })),
      { onConflict: "provider,model_id", ignoreDuplicates: true },
    )
    .select("provider,model_id");
  if (error) throw new Error(`catalogo_nativo_gravacao_falhou: ${error.message}`);
  return { fonte: FONTE_MODELS_DEV, recebidos: linhas.length, gravados: data?.length ?? 0 };
}

async function buscarCatalogoNativo(): Promise<unknown> {
  const resposta = await fetch("https://models.dev/api.json", {
    headers: { accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!resposta.ok) throw new Error(`catalogo_nativo_status_${resposta.status}`);
  return resposta.json();
}
