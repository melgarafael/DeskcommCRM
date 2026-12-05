/**
 * "ESTE MODELO ENXERGA IMAGEM" É UM FATO DA ORGANIZAÇÃO, NÃO DA INSTALAÇÃO.
 *
 * ═══ Por que não mora em `ai_models` ═════════════════════════════════════════
 *
 * `ai_models` é o catálogo da INSTALAÇÃO: uma linha ali vale para todas as
 * empresas do clone. Com o provedor personalizado, cada empresa aponta o
 * PRÓPRIO endpoint (`ai_provider_credentials.base_url`), então "o modelo X
 * aceita imagem" é uma afirmação sobre o gateway DESTA empresa — e não sobre
 * um modelo que a instalação conhece. Gravar isso no catálogo global faria a
 * marca de uma empresa ligar a leitura de foto de todas as outras, no endpoint
 * de cada uma, que ninguém verificou.
 *
 * A decisão do mantenedor na #5523 é esta: a marca é POR ORGANIZAÇÃO. O lugar
 * é o jsonb que já guarda a IA da empresa — `organizations.settings.llm` —,
 * junto de `provider` e `default_model`, sem migration e sem linha nova em
 * `ai_models`.
 *
 * ═══ A forma, e por que ela é tolerante ═════════════════════════════════════
 *
 * `settings` é jsonb livre e compartilhado (`branding`, `security`,
 * `onboarding_state` moram no mesmo objeto). Um campo com forma errada não
 * pode derrubar turno nem tela: o parser cai em "sem marca" — que é o
 * comportamento de antes desta função existir, nunca um desfecho novo.
 *
 * `vision_models` é uma LISTA de ids e não um mapa `id → boolean`: ausência já
 * significa "não enxerga" (é o mesmo default do catálogo vazio), então o
 * segundo estado de um booleano não carregaria informação nenhuma.
 *
 * ⚠️ A escrita é sempre MERGE nos dois níveis (objeto `settings` e objeto
 * `llm`): `update({ settings: { llm } })` apaga `branding`/`security` em
 * silêncio, e `llm` carrega `params`/`enabled_models` que o turno lê. O erro
 * aparece dias depois, longe daqui.
 */
import { z } from "zod";

import type { createAdminClient } from "@/lib/supabase/admin";

/** O id do provedor cujo endpoint é escolhido pela organização. */
export const PROVEDOR_COM_ENDPOINT_PROPRIO = "custom";

/** A chave dentro de `organizations.settings.llm`. */
export const CHAVE_DAS_MARCAS_DE_VISAO = "vision_models";

const marcasSchema = z.array(z.string().min(1)).catch([]);

/**
 * Lê `settings.llm.vision_models` sem confiar na forma do jsonb.
 *
 * Devolve `[]` para qualquer coisa que não seja uma lista de ids — inclusive
 * `settings` ausente, `llm` nulo ou o campo com o tipo errado.
 */
export function marcasDeVisaoDe(llm: unknown): string[] {
  if (typeof llm !== "object" || llm === null || Array.isArray(llm)) return [];
  const bruto = (llm as Record<string, unknown>)[CHAVE_DAS_MARCAS_DE_VISAO];
  return marcasSchema.parse(bruto ?? []);
}

/**
 * A resposta da ORGANIZAÇÃO para "este modelo enxerga imagem?".
 *
 * Lista vazia = a empresa nunca declarou nada (o chamador deve tratar como
 * "não sei", não como "não enxerga"): é o estado de toda instalação nova e o
 * que faz a Central pedir a marca em vez de afirmar uma capacidade.
 */
export function marcaDeVisaoDe(marcas: readonly string[], modelId: string): boolean | null {
  if (marcas.length === 0) return null;
  return marcas.includes(modelId);
}

export type ResultadoDaMarca =
  | { ok: true; marcas: string[] }
  | { ok: false; motivo: "leitura_falhou" | "escrita_recusada" };

/**
 * Grava (ou tira) a marca de UM modelo na organização.
 *
 * Usa o client ADMIN, como os outros escritores de `organizations` deste repo:
 * a única policy de escrita da tabela é `orgs_write_platform_admin`, e um
 * UPDATE pelo client de sessão casa ZERO linhas para o admin do próprio tenant
 * com o PostgREST devolvendo SUCESSO — a tela diria "salvo" sem nada gravado.
 * O service role passa por cima da RLS, então o `.eq("id", orgId)` é a ÚNICA
 * cerca entre "mudei a IA da minha empresa" e "mudei a de toda instalação";
 * `orgId` vem da sessão (`requireRole`), NUNCA do corpo da requisição.
 */
export async function gravarMarcaDeVisao(p: {
  admin: ReturnType<typeof createAdminClient>;
  orgId: string;
  modelId: string;
  enxerga: boolean;
}): Promise<ResultadoDaMarca> {
  const { data: orgAtual, error: leituraErr } = await p.admin
    .from("organizations")
    .select("settings")
    .eq("id", p.orgId)
    .maybeSingle();
  if (leituraErr || !orgAtual) return { ok: false, motivo: "leitura_falhou" };

  const settingsAtuais = (orgAtual.settings ?? {}) as Record<string, unknown>;
  const llmAtual = (settingsAtuais.llm ?? {}) as Record<string, unknown>;
  const atuais = marcasDeVisaoDe(llmAtual);
  const marcas = p.enxerga
    ? atuais.includes(p.modelId)
      ? atuais
      : [...atuais, p.modelId]
    : atuais.filter((modelo) => modelo !== p.modelId);

  const settings = {
    ...settingsAtuais,
    llm: { ...llmAtual, [CHAVE_DAS_MARCAS_DE_VISAO]: marcas },
  };

  const { data: gravado, error } = await p.admin
    .from("organizations")
    .update({ settings })
    .eq("id", p.orgId)
    .select("settings")
    .maybeSingle();
  // Zero linhas volta como SUCESSO no PostgREST: sem esta conferência, a tela
  // diria "salvo" para uma escrita que não aconteceu.
  if (error || !gravado) return { ok: false, motivo: "escrita_recusada" };

  return { ok: true, marcas };
}
