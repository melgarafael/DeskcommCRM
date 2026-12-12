/**
 * Leitura da PROPRIEDADE (hotel, resort, pousada) pelas entradas HTTP.
 *
 * Duas portas, as duas de fonte confiável:
 * - `propriedadePorToken`: o `path_token` do webhook é único e é ele que
 *   DESCOBRE a organização. Devolve também o segredo cifrado, a credencial
 *   cifrada e o estado (`ativa`), que só o servidor lê.
 * - `propriedadeDaOrganizacao`: a API e as telas já sabem a organização (Bearer
 *   ou sessão) e só aceitam propriedade DELA e ativa — `propriedade_id` de outra
 *   empresa é `null`, igual a um id que não existe.
 *
 * Tudo com service role: toda consulta filtra `organization_id`, salvo a do
 * token (que é a que descobre a organização).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { AdaptadorDePms, ContextoDoAdaptador } from "@/lib/hotelaria/adaptadores/porta";
import { etapaPorStatusSchema } from "@/lib/hotelaria/funil";
import type { PropriedadeLida } from "@/lib/hotelaria/ingestao";
import { mapeamentoSchema } from "@/lib/hotelaria/mapeamento";
import { logger } from "@/lib/logger";
import { fetchDeSiteComDnsFixado } from "@/lib/prospecting/site-fetch";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

export const COLUNAS_DA_LIDA =
  "id, organization_id, nome, fuso, adaptador, mapeamento, funil_id, etapa_por_status, falhas_seguidas, capturando_amostra, channel_session_id";

const COLUNAS_DO_SERVIDOR = `${COLUNAS_DA_LIDA}, ativa, segredo_cifrado, credenciais_cifradas, amostra_em`;

/** O que só o servidor lê da propriedade: segredo e credencial cifrados, e o estado. */
export type PropriedadeDoServidor = PropriedadeLida & {
  ativa: boolean;
  segredo_cifrado: string;
  credenciais_cifradas: string | null;
  amostra_em: string | null;
};

/** O token do caminho: o que a tela gera tem 32+ caracteres seguros para URL. */
export const FORMATO_DO_TOKEN = /^[A-Za-z0-9_-]{32,128}$/;

export type LinhaDaPropriedade = Record<string, unknown>;

/** A linha do banco como a ingestão a lê (configuração fora do formato vira vazia). */
export function propriedadeDaLinha(linha: LinhaDaPropriedade): PropriedadeLida {
  // Mapeamento ou etapas que não passam no schema (gravados à mão, versão
  // antiga) viram VAZIOS: o tradutor responde "obrigatório" por campo e quem
  // configura vê o que falta, em vez de um 500.
  const mapeamento = mapeamentoSchema.safeParse(linha.mapeamento);
  const etapas = etapaPorStatusSchema.safeParse(linha.etapa_por_status);
  if (!mapeamento.success || !etapas.success) {
    logger.warn("[hotelaria] configuração da propriedade fora do formato; tratada como vazia", {
      organization_id: linha.organization_id,
      propriedade_id: linha.id,
      mapeamento_ok: mapeamento.success,
      etapas_ok: etapas.success,
    });
  }
  return {
    id: String(linha.id),
    organization_id: String(linha.organization_id),
    nome: String(linha.nome ?? ""),
    fuso: String(linha.fuso ?? "America/Sao_Paulo"),
    adaptador: String(linha.adaptador ?? "universal"),
    mapeamento: mapeamento.success ? mapeamento.data : {},
    funil_id: (linha.funil_id as string | null) ?? null,
    etapa_por_status: etapas.success ? etapas.data : {},
    falhas_seguidas: Number(linha.falhas_seguidas ?? 0),
    capturando_amostra: linha.capturando_amostra === true,
    channel_session_id: (linha.channel_session_id as string | null) ?? null,
  };
}

/** A propriedade do webhook. `null` = token desconhecido (ou fora do formato, sem ir ao banco). */
export async function propriedadePorToken(
  admin: SupabaseClient,
  token: string,
): Promise<PropriedadeDoServidor | null> {
  if (!FORMATO_DO_TOKEN.test(token)) return null;
  const { data, error } = await admin
    .from("hotelaria_propriedades")
    .select(COLUNAS_DO_SERVIDOR)
    .eq("path_token", token)
    .maybeSingle();
  if (error) throw new Error(`hotelaria: leitura da propriedade falhou: ${error.message}`);
  if (!data) return null;
  const linha = data as LinhaDaPropriedade;
  return {
    ...propriedadeDaLinha(linha),
    ativa: linha.ativa === true,
    segredo_cifrado: String(linha.segredo_cifrado ?? ""),
    credenciais_cifradas: (linha.credenciais_cifradas as string | null) ?? null,
    amostra_em: (linha.amostra_em as string | null) ?? null,
  };
}

/** A propriedade ATIVA desta organização. Id de outra empresa = `null`, como id inexistente. */
export async function propriedadeDaOrganizacao(
  admin: SupabaseClient,
  orgId: string,
  id: string,
): Promise<PropriedadeLida | null> {
  const { data, error } = await admin
    .from("hotelaria_propriedades")
    .select(COLUNAS_DA_LIDA)
    .eq("organization_id", orgId)
    .eq("id", id)
    .eq("ativa", true)
    .maybeSingle();
  if (error) throw new Error(`hotelaria: leitura da propriedade falhou: ${error.message}`);
  return data ? propriedadeDaLinha(data as LinhaDaPropriedade) : null;
}

/**
 * As credenciais decifradas e validadas pelo schema do adaptador, e o `fetch`
 * com a guarda anti-SSRF da casa (DNS conferido e preso ao socket). Adaptador
 * sem schema de credencial recebe `null`. Credencial que não decifra ou não
 * passa no schema é `{ ok: false }`: quem chama registra e não chama o PMS.
 */
export async function contextoDoAdaptador(
  admin: SupabaseClient,
  propriedade: PropriedadeLida & { credenciais_cifradas: string | null },
  adaptador: AdaptadorDePms,
): Promise<{ ok: true; contexto: Pick<ContextoDoAdaptador, "credenciais" | "fetch"> } | { ok: false; motivo: string }> {
  if (!adaptador.credenciais) return { ok: true, contexto: { credenciais: null, fetch: fetchDeSiteComDnsFixado } };
  if (!propriedade.credenciais_cifradas) return { ok: false, motivo: "credenciais do sistema do hotel não configuradas" };
  const texto = await decryptWebhookSecret(admin, propriedade.credenciais_cifradas);
  if (texto === null) return { ok: false, motivo: "credenciais do sistema do hotel não puderam ser lidas" };
  let bruto: unknown;
  try {
    bruto = JSON.parse(texto);
  } catch {
    return { ok: false, motivo: "credenciais do sistema do hotel fora do formato" };
  }
  const r = adaptador.credenciais.safeParse(bruto);
  if (!r.success) return { ok: false, motivo: "credenciais do sistema do hotel fora do formato" };
  return { ok: true, contexto: { credenciais: r.data, fetch: fetchDeSiteComDnsFixado } };
}
