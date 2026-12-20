/**
 * A mesma loja da Nuvemshop em mais de uma organização.
 *
 * Os webhooks acham a organização pelo número da loja
 * (`store_metadata->>store_id`) com `.maybeSingle()`. Quando o número casava
 * com duas linhas, o PostgREST devolvia PGRST116, e as rotas tratavam isso como
 * "loja não encontrada": 404 calado (ou 200 com `tenant_not_found`) para TODO
 * aviso da loja, o `customers/redact` inclusive.
 *
 * Três peças moram aqui:
 *  - `liberarLojaDeOutrasEmpresas`: o callback de instalação tira o número de
 *    toda linha da loja em OUTRA organização, em qualquer status (nada consome
 *    o `app/uninstalled`, então a linha antiga raramente está `disconnected`).
 *    O número vai para `store_ids_anteriores`, o rastro de quem guardou dados
 *    da loja;
 *  - `empresasAnterioresDaLoja`: quem tem a loja nesse rastro, para que os
 *    pedidos LGPD da loja alcancem também os dados que ficaram lá;
 *  - `situacaoDaInstalacao`: o `store/redact` só destrói a organização que tem
 *    a loja hoje se o token dela foi mesmo revogado pela desinstalação.
 *
 * Sobra o 409 (`recusarLojaEmMaisDeUmaEmpresa`): a corrida real de duas
 * organizações conectando a mesma loja ao mesmo tempo. Aí não se escolhe uma.
 */

import type { NextResponse } from "next/server";
import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { NuvemshopApiClient, NuvemshopApiError } from "@/lib/nuvemshop/api-client";
import { getConfig } from "@/lib/nuvemshop/config";
import { verifyHmac } from "@/lib/nuvemshop/oauth";
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

/** Espera do `GET /store` no worker: curta, porque a dúvida já tem saída segura. */
const ESPERA_DA_CONFERENCIA_MS = 5_000;

/** O erro do `.maybeSingle()` quando o número da loja casou com mais de uma linha. */
export function lojaEmMaisDeUmaEmpresa(erro: { code?: string } | null): boolean {
  return erro?.code === "PGRST116";
}

/**
 * 409 auditado para a loja em duas organizações. A assinatura é conferida
 * antes de gravar, com o segredo do app (o mesmo que o callback cifra em toda
 * linha): sem ela, quem soubesse o número da loja encheria a auditoria.
 */
export async function recusarLojaEmMaisDeUmaEmpresa(
  rawBody: string,
  assinatura: string | null,
  storeId: string,
  evento: string,
): Promise<NextResponse> {
  const cfg = getConfig();
  if (!cfg || !verifyHmac(rawBody, assinatura, cfg.clientSecret)) {
    return fail("unauthenticated", "invalid_signature", 401);
  }
  // Sem organização: a linha não pertence a nenhuma das duas, e nomear uma no
  // registro da outra vazaria quem mais usa a instalação.
  await audit({
    action: "nuvemshop.webhook_store_in_multiple_orgs",
    metadata: { store_id: storeId, event: evento },
  });
  return fail("state_conflict", "store_id_in_multiple_organizations", 409);
}

function anterioresDe(meta: Record<string, unknown>): string[] {
  const lista = meta["store_ids_anteriores"];
  return Array.isArray(lista) ? lista.map(String) : [];
}

/**
 * Tira o número da loja de toda linha dela em OUTRAS organizações, para que a
 * loja recém-conectada em `orgId` seja a única que o webhook encontra. Na mesma
 * escrita, a linha antiga é desconectada e perde as credenciais: a loja tem uma
 * instalação viva só, e é a de `orgId`. Cada linha liberada é auditada na
 * organização ANTIGA, só com ids.
 *
 * O número não some: entra em `store_ids_anteriores` (lista, porque a mesma
 * organização pode ter tido mais de uma loja ao longo do tempo). Devolve
 * quantas linhas foram liberadas; lança no erro, e quem chama decide.
 */
export async function liberarLojaDeOutrasEmpresas(
  admin: Admin,
  orgId: string,
  storeId: string,
): Promise<number> {
  const { data, error } = await admin
    .from("tenant_integrations")
    .select("id, organization_id, store_metadata")
    .eq("provider", "nuvemshop")
    .eq("store_metadata->>store_id", storeId);
  if (error) throw new Error(`lookup_failed: ${error.message}`);

  let liberadas = 0;
  for (const linha of data ?? []) {
    if (linha.organization_id === orgId) continue;
    const { store_id: _numero, ...resto } = (linha.store_metadata ?? {}) as Record<string, unknown>;
    const anteriores = anterioresDe(resto);
    const { data: mudou, error: erroDaEscrita } = await admin
      .from("tenant_integrations")
      .update({
        store_metadata: {
          ...resto,
          store_ids_anteriores: anteriores.includes(storeId) ? anteriores : [...anteriores, storeId],
        },
        status: "disconnected",
        status_reason: "store_released_to_other_org",
        // A coluna é NOT NULL: bytea vazio, como o `store/redact` grava.
        oauth_access_token_encrypted: "\\x",
        oauth_refresh_token_encrypted: null,
      })
      .eq("id", linha.id)
      .eq("organization_id", linha.organization_id)
      .eq("store_metadata->>store_id", storeId)
      .select("id");
    if (erroDaEscrita) throw new Error(`update_failed: ${erroDaEscrita.message}`);
    if ((mudou ?? []).length === 0) continue;
    liberadas += 1;
    await audit({
      action: "nuvemshop.store_released_to_other_org",
      organizationId: linha.organization_id,
      resourceType: "tenant_integration",
      resourceId: linha.id,
      // Só ids: a organização que ficou com a loja não aparece no registro desta.
      metadata: { store_id: storeId },
      bypassedRls: true,
    });
  }
  return liberadas;
}

/**
 * As organizações que já tiveram a loja (`store_ids_anteriores`), menos
 * `excetoOrg`. `temOutraLojaAgora` diz se a organização conectou outra loja
 * depois: `orders` não guarda de qual loja veio cada pedido, então ali não dá
 * para apagar "os pedidos desta loja" sem levar os da outra. Lança no erro:
 * quem chama é um caminho de LGPD, e uma lista vazia por erro calaria o pedido.
 */
export interface EmpresaAnterior {
  organizationId: string;
  temOutraLojaAgora: boolean;
}

export async function empresasAnterioresDaLoja(
  admin: Admin,
  storeId: string,
  excetoOrg: string,
): Promise<EmpresaAnterior[]> {
  const { data, error } = await admin
    .from("tenant_integrations")
    .select("organization_id, store_metadata")
    .eq("provider", "nuvemshop")
    .contains("store_metadata", { store_ids_anteriores: [storeId] });
  if (error) throw new Error(`previous_orgs_lookup_failed: ${error.message}`);
  const vistas = new Set<string>();
  const anteriores: EmpresaAnterior[] = [];
  for (const linha of data ?? []) {
    if (linha.organization_id === excetoOrg || vistas.has(linha.organization_id)) continue;
    vistas.add(linha.organization_id);
    const meta = (linha.store_metadata ?? {}) as Record<string, unknown>;
    anteriores.push({
      organizationId: linha.organization_id,
      temOutraLojaAgora: Boolean(meta["store_id"]),
    });
  }
  return anteriores;
}

/**
 * Onde está a instalação da loja, do ponto de vista de `orgId`:
 *  - `nao_e_desta_empresa`: `orgId` não tem a loja hoje (pedido de org anterior);
 *  - `revogada`: sem token, ou a Nuvemshop respondeu 401/403 ao `GET /store`;
 *  - `viva`: a Nuvemshop respondeu 200, então o app está instalado ali e um
 *    `store/redact` só pode ser da instalação ANTERIOR;
 *  - `incerta`: erro de rede, 5xx, ou o token não decifrou. Quem chama não
 *    destrói nada.
 */
export type SituacaoDaInstalacao = "nao_e_desta_empresa" | "revogada" | "viva" | "incerta";

export async function situacaoDaInstalacao(
  admin: Admin,
  orgId: string,
  storeId: string,
): Promise<SituacaoDaInstalacao> {
  const { data, error } = await admin
    .from("tenant_integrations")
    .select("oauth_access_token_encrypted")
    .eq("organization_id", orgId)
    .eq("provider", "nuvemshop")
    .eq("store_metadata->>store_id", storeId)
    .maybeSingle();
  if (error) return "incerta";
  if (!data) return "nao_e_desta_empresa";

  const cifrado = data.oauth_access_token_encrypted as unknown;
  // `\x` é o bytea vazio que o `store/redact` e a liberação gravam.
  const vazio =
    cifrado === null ||
    cifrado === "" ||
    cifrado === "\\x" ||
    (Buffer.isBuffer(cifrado) && cifrado.length === 0);
  if (vazio) return "revogada";

  const { data: token, error: erroDeDecifrar } = await admin.rpc("fn_decrypt_oauth", {
    ciphertext: cifrado as string,
  });
  if (erroDeDecifrar || !token) return "incerta";

  try {
    await new NuvemshopApiClient({
      storeId,
      accessToken: String(token),
      timeoutMs: ESPERA_DA_CONFERENCIA_MS,
    }).getStore();
    return "viva";
  } catch (err) {
    if (err instanceof NuvemshopApiError && (err.status === 401 || err.status === 403)) {
      return "revogada";
    }
    return "incerta";
  }
}
