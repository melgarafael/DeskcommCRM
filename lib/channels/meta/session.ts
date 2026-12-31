/**
 * Resolução da sessão dona de um webhook da Meta.
 *
 * Existe porque o `lint-channels` me pegou: a rota `/api/v1/webhooks/meta/[token]`
 * cravava `.eq("provider", "meta_cloud")`, e nome de provider fora de
 * `lib/channels/` viola o invariante 1 da doutrina de restrição de canal.
 *
 * A tentação era pôr a rota na allowlist do lint — afinal, um endpoint de webhook
 * É inerentemente específico do provider (o protocolo da Meta não é o do WAHA).
 * Mas allowlist sem conserto é dívida silenciosa: o nome continuaria espalhado, e a
 * próxima rota copiaria o padrão. Mover a query para cá custa 20 linhas e mantém a
 * regra valendo de verdade — a rota vira transporte puro e não sabe com quem fala.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "../archived";
import { CHANNEL_PROVIDER_META } from "../capabilities";

export interface MetaWebhookSession {
  id: string;
  organizationId: string;
  wabaId: string | null;
  phoneNumberId: string | null;
}

/**
 * Sessão amarrada a este token de webhook. `null` = token desconhecido (a rota
 * responde 404 sem revelar por quê).
 *
 * O token no path é o que amarra o payload a UMA organização. O App Secret da Meta
 * é do APP e vale para todas as WABAs de todos os tenants — sozinho, ele autentica
 * a origem mas não decide o destino. Sem o token, quem conhecesse o segredo
 * escreveria em qualquer organização.
 *
 * Canal ARQUIVADO conta como token desconhecido, e essa é a única resposta
 * honesta: o usuário mandou excluir o canal. A exclusão já revoga a credencial e
 * rotaciona este token, mas o evento em voo (e a re-entrega que a plataforma faz
 * de tudo que não recebe 2xx) chegaria com o token antigo e ressuscitaria o
 * canal — criando contato, conversa e mensagem num inbox onde o operador nem
 * consegue responder, porque o arquivamento deixa a sessão STOPPED.
 */
export async function metaSessionByWebhookToken(
  token: string,
): Promise<MetaWebhookSession | null> {
  if (!token || token.length < 8) return null;

  const admin = createAdminClient();
  const base = () =>
    admin
      .from("channel_sessions")
      .select("id, organization_id, meta_waba_id, meta_phone_number_id")
      .eq("webhook_path_token", token)
      .eq("provider", CHANNEL_PROVIDER_META);
  const { data } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );

  if (!data) return null;
  return {
    id: data.id,
    organizationId: data.organization_id,
    wabaId: data.meta_waba_id ?? null,
    phoneNumberId: data.meta_phone_number_id ?? null,
  };
}

/**
 * A sessão oficial ATIVA da organização (se houver). Usada pela tela de templates
 * para saber QUAL WABA espelhar — e para dizer ao operador o que fazer quando não
 * há nenhuma, em vez de mostrar uma tabela vazia sem explicação.
 *
 * Arquivada não conta: sem o filtro, a tela seguia nomeando a WABA de um canal
 * que o operador excluiu e o botão de sincronizar continuava puxando templates
 * dela — o token do env não foi revogado junto com o da linha, então a chamada
 * ia mesmo. "Excluído" que continua operando é a promessa quebrada.
 */
export async function metaSessionForOrg(
  organizationId: string,
): Promise<MetaWebhookSession | null> {
  const admin = createAdminClient();
  const base = () =>
    admin
      .from("channel_sessions")
      // `meta_phone_number_id` entra na seleção porque é a segunda metade da chave da
      // credencial (`organization_id` + ele): sem o número, quem chama não tem como
      // pedir a credencial DESTA sessão e volta a olhar o ambiente — que é o defeito
      // que a fatia F4 da #850 fecha.
      .select("id, organization_id, meta_waba_id, meta_phone_number_id")
      .eq("organization_id", organizationId)
      .eq("provider", CHANNEL_PROVIDER_META)
      .order("created_at", { ascending: true })
      .limit(1);
  const { data } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );

  if (!data) return null;
  return {
    id: data.id,
    organizationId: data.organization_id,
    wabaId: data.meta_waba_id ?? null,
    phoneNumberId: data.meta_phone_number_id ?? null,
  };
}

/**
 * A CONTA (WABA) da conexão oficial que atende este número — a chave com que se
 * gerencia modelo pela tela (#3635).
 *
 * `sessionRef` deste canal é o `phone_number_id` (ver `resolveSessionRef`), e é
 * por ele que a credencial é achada — mas a coleção de modelos vive na CONTA, não
 * no número: `POST /{waba_id}/message_templates`. Resolver a WABA pela MESMA
 * sessão que assina a chamada é o que impede uma organização alcançar o modelo
 * de outra: o par `(organization_id, meta_phone_number_id)` é único por conta e
 * a linha arquivada não conta (mesmo recorte do índice da 0165).
 *
 * `null` = conexão sem WABA gravada (base anterior à 0144) ou número que não é
 * desta organização. Quem chama transforma isso em erro claro, nunca em chamada
 * "no escuro".
 */
export async function metaWabaDoNumero(
  organizationId: string,
  phoneNumberId: string,
): Promise<string | null> {
  if (!organizationId || !phoneNumberId) return null;
  const admin = createAdminClient();
  const base = () =>
    admin
      .from("channel_sessions")
      .select("meta_waba_id")
      .eq("organization_id", organizationId)
      .eq("provider", CHANNEL_PROVIDER_META)
      .eq("meta_phone_number_id", phoneNumberId);
  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );
  if (error) {
    // Falha de leitura FECHA a ação: com `null` no lugar do erro a chamada
    // sairia para a WABA errada (ou para o ambiente), que é a classe de defeito
    // que a #236 pagou caro para descobrir.
    throw new Error(`meta_waba_lookup_failed: ${error.code ?? "sem_codigo"} ${error.message ?? ""}`.trim());
  }
  const waba = data?.meta_waba_id;
  return typeof waba === "string" && waba.length > 0 ? waba : null;
}

/** O token autentica a empresa. O número da entrega determina a sessão da mensagem. */
export async function metaSessaoDoStatus(
  organizationId: string,
  phoneNumberId: string,
  wabaId: string,
): Promise<string | null> {
  const admin = createAdminClient();
  const base = () =>
    admin.from("channel_sessions").select("id")
      .eq("organization_id", organizationId)
      .eq("provider", CHANNEL_PROVIDER_META)
      .eq("meta_phone_number_id", phoneNumberId)
      .eq("meta_waba_id", wabaId);
  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );
  if (error) throw new Error("meta_status_sessao_indisponivel");
  return data?.id ?? null;
}

/** Entregas antigas sem número só usam um candidato quando ele é único na conta. */
export async function metaSessaoUnicaDoStatus(
  organizationId: string,
  wabaId: string,
  externalId: string,
): Promise<string | null> {
  const admin = createAdminClient();
  const sessoesDaConta = () =>
    admin.from("channel_sessions").select("id")
      .eq("organization_id", organizationId)
      .eq("provider", CHANNEL_PROVIDER_META)
      .eq("meta_waba_id", wabaId);
  const { data: sessoes, error: erroSessoes } = await queryTolerantToMissingArchived(
    async () => sessoesDaConta().is(ARCHIVED_AT, null),
    async () => sessoesDaConta(),
  );
  if (erroSessoes) throw new Error("meta_status_sessao_indisponivel");
  if (!sessoes?.length) return null;

  const { data: mensagens, error } = await admin.from("messages").select("channel_session_id")
    .eq("organization_id", organizationId)
    .in("channel_session_id", sessoes.map(({ id }) => id))
    .eq("external_id", externalId)
    .eq("direction", "outbound")
    .limit(2);
  if (error) throw new Error("meta_status_sessao_indisponivel");
  return mensagens?.length === 1 ? mensagens[0]?.channel_session_id ?? null : null;
}
