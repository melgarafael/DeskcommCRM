/**
 * Inventário das policies que a divisão `for all` → `_write`/`_insert`/`_delete`
 * da #5422 criou — os seis recortes: #5450 (contatos e organização), #5452
 * (financeiro), #5453 (administração do tenant), #5454 (CRM), #5455 (vitrine e
 * incidente) e #5457 (pedido, LGPD, fusão e aquecimento).
 *
 * Uma `for all` vale para os quatro comandos, então a leitura pagava a regra de
 * ESCRITA. Cada fatia trocou a policy única por três: `_write` (UPDATE),
 * `_insert` e `_delete`, todas com a MESMA expressão da antiga — muda só o
 * comando.
 *
 * Por que a lista mora num módulo e não em cada cerca: as duas cercas da família
 * (nome/`_full` em `platform-admin-full-so-escreve` e comportamento/sessão em
 * `poder-de-plataforma-pede-o-codigo-nas-escritas`) medem as MESMAS tabelas; uma
 * lista em cada arquivo divergiria na primeira fatia nova, e a cerca esquecida
 * não reclama — só deixa de medir.
 *
 * Medido no baseline desta árvore (`pg_policies`, comando por policy): 26
 * tabelas, 78 policies, nenhuma `for all`; 22 delas carregam o ramo de
 * plataforma `fn_is_platform_admin_full` e 4 são só do tenant (escrita da
 * organização, sem plataforma nenhuma).
 */
export type RegraDa5422 = {
  tabela: string;
  /** Prefixo das três policies — `_write`, `_insert` e `_delete`. */
  pref: string;
  /** A expressão da escrita carrega `fn_is_platform_admin_full()`? */
  plataforma: boolean;
  /** Nome próprio da policy de UPDATE, quando o prefixo não vale (organizations). */
  escrita?: string;
};

export const escritaDe = (r: RegraDa5422): string => r.escrita ?? `${r.pref}_write`;
export const insertDe = (r: RegraDa5422): string => `${r.pref}_insert`;
export const deleteDe = (r: RegraDa5422): string => `${r.pref}_delete`;

export const REGRAS_DA_5422: readonly RegraDa5422[] = [
  { tabela: "account_plans", pref: "tenant_isolation_account_plans", plataforma: true },
  { tabela: "api_tokens", pref: "api_tokens_admin", plataforma: true },
  { tabela: "channel_session_warmup", pref: "warmup_tenant_isolation", plataforma: true },
  // Só a organização: `fn_user_org_ids()` + papel, sem ramo de plataforma.
  { tabela: "contact_identities", pref: "tenant_isolation_contact_identities", plataforma: false },
  { tabela: "contact_phones", pref: "tenant_isolation_contact_phones", plataforma: false },
  { tabela: "contacts", pref: "tenant_isolation_contacts", plataforma: true },
  {
    tabela: "crm_lead_attachments",
    pref: "tenant_isolation_crm_lead_attachments",
    plataforma: false,
  },
  { tabela: "crm_pipelines", pref: "crm_pipelines_manager", plataforma: true },
  { tabela: "crm_proposal_items", pref: "crm_proposal_items", plataforma: false },
  { tabela: "crm_stages", pref: "crm_stages_manager", plataforma: true },
  { tabela: "crm_tasks", pref: "crm_tasks", plataforma: true },
  { tabela: "financial_accounts", pref: "tenant_isolation_financial_accounts", plataforma: true },
  { tabela: "financial_entries", pref: "tenant_isolation_financial_entries", plataforma: true },
  { tabela: "incidents", pref: "incidents_admin", plataforma: true },
  { tabela: "lgpd_requests", pref: "lgpd_requests_admin", plataforma: true },
  { tabela: "merge_queue", pref: "merge_queue_manager", plataforma: true },
  { tabela: "nuvemshop_products", pref: "nuvemshop_products_tenant", plataforma: true },
  { tabela: "orders", pref: "orders_tenant", plataforma: true },
  { tabela: "org_guardrail_layers", pref: "org_guardrail_layers_admin", plataforma: true },
  { tabela: "org_voice_calls", pref: "org_voice_calls_admin", plataforma: true },
  // A `_write` daqui nasceu na 0508 com nome próprio; INSERT e DELETE seguem o prefixo.
  { tabela: "organizations", pref: "orgs", plataforma: true, escrita: "orgs_write_platform_admin" },
  { tabela: "payment_methods", pref: "tenant_isolation_payment_methods", plataforma: true },
  { tabela: "recurring_entries", pref: "tenant_isolation_recurring_entries", plataforma: true },
  { tabela: "team_invites", pref: "team_invites", plataforma: true },
  { tabela: "tenant_integrations", pref: "tenant_integrations_admin", plataforma: true },
  { tabela: "webhook_sources", pref: "webhook_sources_manager", plataforma: true },
];
