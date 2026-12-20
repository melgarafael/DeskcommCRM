/**
 * Carga das ferramentas externas HTTP do turno (#2486).
 *
 * Sem escolha `http_externo:<slug>` em `tool_ids`, retorna vazio SEM BANCO —
 * o turno de um agente que não escolheu nada não paga consulta nem decifra
 * segredo. Escolhida, lê as linhas ativas da organização e abre o segredo
 * just-in-time; linha com forma inválida ou segredo que não abre é descartada
 * (falha fechada: não vira ferramenta sem credencial).
 */
import type { createAdminClient } from "@/lib/supabase/admin";

import { logger } from "@/lib/logger";

import { abrirSegredoHttp } from "./cifra";
import { escolhasHttpExternas } from "./ids";
import { httpExternoLigado } from "./modulo";
import { metodoDaLinhaHttp, paramsDaLinhaHttp, problemasDaDefinicaoHttp } from "./schemas";
import type { AuthHttp, CategoriaHttp, DefinicaoFerramentaHttp } from "./tipos";

interface LinhaFerramentaHttp {
  id: string;
  organization_id: string;
  slug: string;
  description: string;
  method: string;
  url_template: string;
  params: unknown;
  auth_type: string;
  auth_header: string | null;
  secret_encrypted: unknown;
  secret_iv: unknown;
  secret_tag: unknown;
  category: string;
  timeout_ms: number;
}

const COLUNAS =
  "id, organization_id, slug, description, method, url_template, params, auth_type, auth_header, secret_encrypted, secret_iv, secret_tag, category, timeout_ms";

const AUTHS = new Set<AuthHttp>(["none", "bearer", "api_key"]);
const CATEGORIAS = new Set<CategoriaHttp>(["read", "write"]);

export async function carregarFerramentasHttpDoTurno(
  supabase: ReturnType<typeof createAdminClient>,
  organizationId: string,
  toolIds: readonly string[],
): Promise<DefinicaoFerramentaHttp[]> {
  const slugs = escolhasHttpExternas(toolIds);
  if (slugs.length === 0) return [];

  // Módulo opcional desligado de fábrica (#2486): sem a chave ligada, o turno
  // não paga leitura nem decifra segredo — a ferramenta não é anexada.
  if (!(await httpExternoLigado(supabase, organizationId))) return [];

  const { data, error } = await supabase
    .from("external_http_tools")
    .select(COLUNAS)
    .eq("organization_id", organizationId)
    .eq("enabled", true)
    .in("slug", slugs)
    .returns<LinhaFerramentaHttp[]>();

  if (error) {
    logger.warn("[external-http-tools] carga falhou — turno segue sem estas ferramentas", {
      organization_id: organizationId,
      error: error.message,
    });
    return [];
  }

  const definicoes: DefinicaoFerramentaHttp[] = [];
  for (const linha of data ?? []) {
    const method = metodoDaLinhaHttp(linha.method);
    const params = paramsDaLinhaHttp(linha.params);
    const authType = AUTHS.has(linha.auth_type as AuthHttp) ? (linha.auth_type as AuthHttp) : null;
    const category = CATEGORIAS.has(linha.category as CategoriaHttp)
      ? (linha.category as CategoriaHttp)
      : null;
    if (!method || !params || !authType || !category) {
      logger.warn("[external-http-tools] linha com forma inválida ignorada", {
        organization_id: organizationId,
        tool_id: linha.id,
      });
      continue;
    }
    const segredo = authType === "none" ? null : abrirSegredoHttp(linha as unknown as Record<string, unknown>);
    if (authType !== "none" && segredo === null) {
      logger.warn("[external-http-tools] segredo não abriu — ferramenta fica fora do turno", {
        organization_id: organizationId,
        tool_id: linha.id,
      });
      continue;
    }
    const problemas = problemasDaDefinicaoHttp({
      method,
      url_template: linha.url_template,
      params,
      auth_type: authType,
      auth_header: linha.auth_header,
      // A linha do banco não guarda plaintext; o schema só pergunta presença.
      secret: authType === "none" ? null : (segredo ?? "x"),
    });
    if (problemas.length > 0) {
      logger.warn("[external-http-tools] definição inválida ignorada", {
        organization_id: organizationId,
        tool_id: linha.id,
      });
      continue;
    }
    definicoes.push({
      id: linha.id,
      organizationId: linha.organization_id,
      slug: linha.slug,
      description: linha.description,
      method,
      urlTemplate: linha.url_template,
      params,
      authType,
      authHeader: linha.auth_header,
      category,
      timeoutMs: linha.timeout_ms,
      segredo,
    });
  }
  return definicoes;
}
