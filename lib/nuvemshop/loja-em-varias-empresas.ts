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
 *    o `app/uninstalled`, então a linha antiga raramente está `disconnected`),
 *    e registra isso na auditoria da organização antiga;
 *  - `lojaTrocouDeEmpresaRecentemente`: a trava do `store/redact`. O aviso só
 *    traz `{store_id}`, e uma reentrega da instalação ANTERIOR cairia na
 *    organização que tem a loja agora. Perto de uma troca, nada é destruído
 *    sem uma pessoa olhar;
 *  - o 409 (`recusarLojaEmMaisDeUmaEmpresa`): duas organizações com a loja ao
 *    mesmo tempo, que só a corrida de dois callbacks produz. Aí não se escolhe.
 *    A corrida não perde dado (a trava segura o `store/redact`), mas pode
 *    derrubar a conexão das DUAS: cada callback libera a linha da outra, com
 *    as credenciais, e a loja só volta a funcionar com uma nova conexão.
 */

import type { NextResponse } from "next/server";
import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { getConfig } from "@/lib/nuvemshop/config";
import { verifyHmac } from "@/lib/nuvemshop/oauth";
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * A janela da trava do `store/redact`: a Nuvemshop reentrega por até 48 h, e 7
 * dias dão folga para atraso e reprocessamento.
 */
export const JANELA_DE_REINSTALACAO_MS = 7 * 24 * 60 * 60 * 1000;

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

/**
 * Tira o número da loja de toda linha dela em OUTRAS organizações, para que a
 * loja recém-conectada em `orgId` seja a única que o webhook encontra. Na mesma
 * escrita, a linha antiga é desconectada e perde as credenciais: a loja tem uma
 * instalação viva só, e é a de `orgId`. É o que o apêndice da Loja Integrada
 * (migration 9714) faz com as repetidas. O rastro fica na auditoria da
 * organização ANTIGA, só com ids, e é dele que a trava do `store/redact` lê.
 * Devolve quantas linhas foram liberadas; lança no erro, e quem chama decide.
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
    const { data: mudou, error: erroDaEscrita } = await admin
      .from("tenant_integrations")
      .update({
        store_metadata: resto,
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
 * As organizações que já tiveram esta loja, pela auditoria de liberação
 * (`nuvemshop.store_released_to_other_org`), sem repetir e sem a que a tem
 * hoje. Só ids: a linha da auditoria mora em quem PERDEU a loja, então esta
 * leitura cruza organizações por desenho — como a da trava do `store/redact`.
 *
 * O filtro `organization_id <> orgAtual` diz o que a função quer (a loja está
 * em `orgAtual` hoje) e deixa o cruzamento explícito para a régua do cliente
 * de serviço. O que sai daqui é só id de organização.
 *
 * Limite declarado (#6680): esta lista é a mesma da trava do `store/redact` e
 * não é prova de que a organização teve a loja. Por isso o pedido derivado que
 * nasce a partir dela nunca executa sozinho: espera uma pessoa aprovar ou
 * recusar na organização de destino.
 */
export async function organizacoesQueTiveramALoja(
  admin: Admin,
  storeId: string,
  orgAtual: string,
): Promise<string[]> {
  const { data, error } = await admin
    .from("api_audit_log")
    .select("organization_id")
    .eq("action", "nuvemshop.store_released_to_other_org")
    .eq("metadata->>store_id", storeId)
    .eq("bypassed_rls", true)
    .neq("organization_id", orgAtual)
    .limit(100);
  if (error) throw new Error(`release_lookup_failed: ${error.message}`);

  const orgs = new Set<string>();
  for (const linha of (data ?? []) as Array<{ organization_id?: string | null }>) {
    if (typeof linha.organization_id === "string" && linha.organization_id) {
      orgs.add(linha.organization_id);
    }
  }
  return [...orgs];
}

/**
 * A pegada do cliente nesta organização: `null` quando ela não guarda pedido
 * da Nuvemshop daquele cliente — e aí não recebe nada, o ponteiro existe para
 * chegar a quem ainda tem dado, não para espalhar aviso.
 *
 * Quando guarda, `contactId` é o contato que os pedidos DESTA organização
 * apontam (`orders.contact_id`), só se for um único: nenhum ou mais de um
 * deixa nulo, e a revisão trabalha pela lista de pedidos. Nada vem da
 * organização que recebeu o aviso.
 */
export async function pegadaDoClienteNaOrganizacao(
  admin: Admin,
  orgId: string,
  customerId: string,
): Promise<{ contactId: string | null } | null> {
  // ponytail: teto de 1000 pedidos por cliente; acima disso o contato único
  // pode ser lido só no recorte, e a revisão humana confere de qualquer jeito.
  const { data, error } = await admin
    .from("orders")
    .select("contact_id")
    .eq("organization_id", orgId)
    .eq("external_provider", "nuvemshop")
    .eq("customer_external_id", customerId)
    .limit(1000);
  if (error) throw new Error(`footprint_lookup_failed: ${error.message}`);
  const linhas = (data ?? []) as Array<{ contact_id?: string | null }>;
  if (linhas.length === 0) return null;

  const contatos = new Set(
    linhas.map((l) => l.contact_id).filter((c): c is string => typeof c === "string" && c !== ""),
  );
  return { contactId: contatos.size === 1 ? [...contatos][0]! : null };
}

/**
 * A loja trocou de organização (ou foi conectada) perto de quando o
 * `store/redact` chegou? Olha desde `JANELA_DE_REINSTALACAO_MS` antes de
 * `recebidoEm` ATÉ AGORA, sem teto: uma reconexão feita depois da chegada,
 * inclusive entre a chegada e o processamento, também trava.
 *  - uma liberação da loja auditada (`nuvemshop.store_released_to_other_org`),
 *    em qualquer organização, com `bypassed_rls` e `organization_id`, que é como
 *    o callback a grava. O filtro reduz o ruído, mas NÃO prova a origem: hoje
 *    um membro logado consegue gravar `bypassed_rls = true` na própria
 *    organização. Uma linha forjada só segura o pedido em revisão, sem apagar
 *    nem vazar nada;
 *  - ou a conexão da integração de `orgId` com essa loja (`last_sync_at`, que
 *    só o OAuth grava).
 * Com qualquer uma, o aviso pode ser reentrega da instalação anterior e o
 * worker não destrói nada. Lança no erro: sem a resposta, ele também não deve
 * destruir.
 */
export async function lojaTrocouDeEmpresaRecentemente(
  admin: Admin,
  orgId: string,
  storeId: string,
  recebidoEm: string,
): Promise<boolean> {
  const inicio = new Date(Date.parse(recebidoEm) - JANELA_DE_REINSTALACAO_MS).toISOString();

  const { data: liberacoes, error: erroDaAuditoria } = await admin
    .from("api_audit_log")
    .select("id")
    .eq("action", "nuvemshop.store_released_to_other_org")
    .eq("metadata->>store_id", storeId)
    .eq("bypassed_rls", true)
    .not("organization_id", "is", null)
    .gte("created_at", inicio)
    .limit(1);
  if (erroDaAuditoria) throw new Error(`release_lookup_failed: ${erroDaAuditoria.message}`);
  if ((liberacoes ?? []).length > 0) return true;

  const { data: integracao, error: erroDaIntegracao } = await admin
    .from("tenant_integrations")
    .select("last_sync_at")
    .eq("organization_id", orgId)
    .eq("provider", "nuvemshop")
    .eq("store_metadata->>store_id", storeId)
    .maybeSingle();
  if (erroDaIntegracao) throw new Error(`integration_lookup_failed: ${erroDaIntegracao.message}`);
  const conectadaEm = integracao?.last_sync_at ? Date.parse(integracao.last_sync_at) : Number.NaN;
  return conectadaEm >= Date.parse(inicio);
}
