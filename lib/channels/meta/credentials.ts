/**
 * Credenciais do canal oficial — **por sessão**, não por instalação.
 *
 * ─── O limite que isto remove ───────────────────────────────────────────────
 * Até aqui `getMetaCreds()` lia `META_PHONE_NUMBER_ID` e `META_SYSTEM_USER_TOKEN`
 * do ambiente. Funciona para quem tem UM número — e torna impossível duas
 * organizações com números oficiais diferentes na mesma instalação, o que contradiz
 * o multi-tenant que o `CLAUDE.md` estabelece desde o dia 1.
 *
 * A credencial passa a viver na linha de `channel_sessions` (colunas criadas pela
 * migration 0087), cifrada pelas MESMAS RPCs que o resto do repo usa
 * (`fn_encrypt_oauth`/`fn_decrypt_oauth`, ver `lib/webhooks/secrets.ts`). Escrever um
 * terceiro caminho de cifra seria criar mais um lugar para a chave vazar.
 *
 * ─── Por que o env continua existindo ───────────────────────────────────────
 * Como **fallback explícito de instalação de número único**, não como padrão. Um
 * self-hoster que ainda não passou pela tela de conexão continua funcionando, e o
 * caminho fica nomeado (`source: 'env'`) em vez de virar comportamento oculto — quem
 * depura vê de onde a credencial veio.
 *
 * A reserva do env vale **só para o número dela** (`META_PHONE_NUMBER_ID`). Uma
 * sessão de OUTRO número sem token legível fica sem credencial — `null`, que os
 * consumidores já tratam como canal não conectado — em vez de falar pelo número e
 * pelo token do `.env`. Ver `resolveMetaCreds`.
 *
 * A ordem é sessão-primeiro de propósito: com a credencial gravada, o env deixa de
 * ter efeito. Se fosse o contrário, um env esquecido silenciaria a configuração da
 * tela e o operador não entenderia por que mudou nada.
 *
 * ─── Por que a busca leva a ORGANIZAÇÃO junto (issue #236) ──────────────────
 * `meta_phone_number_id` é identificador do PROVIDER e nada obrigava a ser único
 * na instalação: bastava uma agência conectar a mesma WABA em duas organizações
 * (configuração LEGÍTIMA, não ataque — a rota de conexão só aceita conta que a
 * chave informada alcança) para a busca por ele casar DUAS linhas. Medido contra
 * @supabase/postgrest-js 2.112.1: `maybeSingle()` com 2 linhas devolve
 * `data: null` e `error PGRST116` (HTTP 406) — e o `error` era descartado aqui,
 * então as DUAS organizações passavam a enviar pela conta do `.env`.
 *
 * O conserto tem três camadas, e nenhuma sozinha basta: o filtro de organização
 * (aqui), o índice único parcial da migration 0165 (o banco recusa a colisão) e
 * o invariante `tests/unit/canal-consulta-por-organizacao.test.ts` (o quarto
 * canal não repete).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ARCHIVED_AT, queryTolerantToMissingArchived } from "../archived";
import { graphVersion } from "@/lib/graph-version";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

import { graphBaseUrl } from "./graph-base";

export interface MetaCredentials {
  phoneNumberId: string;
  token: string;
  graphVersion: string;
  /** De onde veio — aparece no log de diagnóstico, nunca no payload. */
  source: "session" | "env";
  /**
   * `messaging_account_id` da conta de mensagens (o `meta_waba_id` da linha).
   * Ausente quando a sessão não gravou um WABA numérico — o envio legado sem
   * o campo é preservado (#7110).
   */
  messagingAccountId?: string;
}

/**
 * A Graph usa `messaging_account_id` para desambiguar a conta quando o token
 * alcança mais de uma conta de mensagens no mesmo número (#7110). A coluna
 * `meta_waba_id` é texto livre na origem; só um id numérico é enviado —
 * vazio ou valor estranho deixa o campo fora do payload.
 */
function messagingAccountIdFromWaba(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const id = raw.trim();
  return /^\d+$/.test(id) ? id : undefined;
}

/**
 * A chave da busca. `organizationId` NÃO é decoração: ver o cabeçalho.
 */
export interface MetaCredsLookup {
  /** Resolvido de fonte confiável (sessão, linha já escopada, token do webhook). */
  organizationId: string;
  /** `channel_sessions.meta_phone_number_id` — o `sessionRef` deste canal. */
  phoneNumberId: string;
}

/**
 * Base da Graph API desta instalação — o "endpoint" que a tela de conexão mostra
 * para o operador reaproveitar em outro sistema. Não é segredo (é o mesmo host
 * público para todo mundo); o segredo é o token, que nunca sai daqui.
 *
 * É o `graphBaseUrl()` do canal (#817) com a versão da instalação. O host
 * sobrescrito aparece na tela junto, e é o que deve aparecer: a tela de
 * "para integrar" não pode prometer um endpoint que o produto não chama.
 */
export function metaGraphBase(): string {
  return graphBaseUrl();
}

/**
 * Credencial do ambiente. `null` quando não configurada — o chamador trata como
 * canal não conectado (noop), nunca como erro.
 */
export function metaCredsFromEnv(): MetaCredentials | null {
  const phoneNumberId = process.env.META_PHONE_NUMBER_ID;
  const token = process.env.META_SYSTEM_USER_TOKEN;
  if (!phoneNumberId || !token) return null;
  return { phoneNumberId, token, graphVersion: graphVersion(), source: "env" };
}

/**
 * Credencial da sessão desta ORGANIZAÇÃO que atende este `phone_number_id`.
 *
 * `null` significa "esta sessão não tem token legível" — o chamador decide se a
 * reserva do env vale (só para o número do env, ver `resolveMetaCreds`). NÃO
 * significa erro de consulta: esse LANÇA, abaixo.
 *
 * **LANÇA quando a consulta falha**, e essa é a diferença que a issue #236 pagou.
 * A versão anterior desestruturava só `{ data }` e jogava o `error` fora: com duas
 * linhas casando, o PostgREST devolve `data: null` + `PGRST116` (406), o `null`
 * virava "não tem token gravado" e o envio saía pela conta do `.env` — a de OUTRA
 * instalação, sem nenhum erro em lugar nenhum. Falha de resolução tem de fechar a
 * ação e abrir a informação, não virar caminho feliz de outra conta.
 */
export async function metaCredsForPhoneNumberId(
  admin: SupabaseClient,
  lookup: MetaCredsLookup,
): Promise<MetaCredentials | null> {
  const { organizationId, phoneNumberId } = lookup;
  if (!organizationId || !phoneNumberId) return null;

  // `organization_id` À MÃO: este client é de service role e bypassa RLS.
  // `archived_at is null` acompanha o filtro porque é o MESMO recorte do índice
  // único `channel_sessions_meta_phone_number_id_ativo_unique` (migration 0165) —
  // sem ele a linha arquivada volta a poder duplicar o número e a busca deixa de
  // ser exata justo onde a trava do banco não alcança.
  const base = () =>
    admin
      .from("channel_sessions")
      .select("meta_phone_number_id, meta_token_encrypted, meta_waba_id")
      .eq("organization_id", organizationId)
      .eq("meta_phone_number_id", phoneNumberId);
  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );
  if (error) {
    throw new Error(
      `meta_creds_lookup_failed: ${error.code ?? "sem_codigo"} ${error.message ?? ""}`.trim(),
    );
  }

  const cifrado = data?.meta_token_encrypted;
  if (!data || !cifrado) return null;

  const token = await decryptWebhookSecret(admin, cifrado as unknown as string);
  // Decifra que falha devolve null: a chave (GUC) pode não estar configurada nesta
  // instalação. Para o número do env, a reserva cobre; para qualquer outro, o
  // desfecho é "sem credencial" (ver `resolveMetaCreds`).
  if (!token) return null;

  const messagingAccountId = messagingAccountIdFromWaba(data.meta_waba_id);

  return {
    phoneNumberId: data.meta_phone_number_id as string,
    token,
    graphVersion: graphVersion(),
    source: "session",
    ...(messagingAccountId ? { messagingAccountId } : {}),
  };
}

/**
 * A credencial em vigor para este número: **sessão primeiro, env como reserva — e a
 * reserva só para o número dela**.
 *
 * Uma instalação com várias organizações grava um token por sessão e cada uma envia
 * pelo seu; uma instalação de número único pode continuar no env sem tocar em nada,
 * porque a sessão dela É a do `META_PHONE_NUMBER_ID`.
 *
 * Sessão de outro número sem token legível falha fechado (`null` →
 * `meta_not_configured` / `missing_meta_token` nos consumidores). Devolver o env ali
 * faria a sessão falar pelo número e pelo token de outra conexão — o env traz o
 * `phoneNumberId` dele, não o da sessão consultada.
 */
export async function resolveMetaCreds(
  admin: SupabaseClient,
  lookup: MetaCredsLookup,
): Promise<MetaCredentials | null> {
  const daSessao = await metaCredsForPhoneNumberId(admin, lookup);
  if (daSessao) return daSessao;
  const env = metaCredsFromEnv();
  // Lookup sem número é o caminho legado sem sessão oficial gravada: a linha
  // `meta_cloud` não existe sem `meta_phone_number_id` (CHECK
  // `channel_sessions_provider_ref_check`), então ele não é "outro número".
  return env && (!lookup.phoneNumberId || env.phoneNumberId === lookup.phoneNumberId) ? env : null;
}
