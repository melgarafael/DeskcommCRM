/**
 * Invariante de multi-tenancy (CLAUDE.md § "Multi-tenancy", item 3):
 * handlers que usam `createAdminClient()` (service role, bypassa RLS) DEVEM
 * filtrar `organization_id` manualmente, resolvido de fonte confiável — nunca
 * do request body.
 *
 * Rodado como passo de verificação. Varredura por walk recursivo, sem
 * `fs.globSync` (mesmo padrão de `lint-channels.ts` e `lint-role-rank.ts`).
 *
 * O lint NÃO se auto-varre: `scripts/` está fora de `ROOTS`.
 *
 * Heurística: se o arquivo importa `createAdminClient` e é uma `route.ts` sob
 * `app/api`, ele deve conter pelo menos uma referência a `organization_id`
 * (ou `orgId` / `organizationId`) como evidência de filtro de tenant.
 *
 * Casos legítimos sem filtro direto (ex.: passar o client adiante para uma
 * função que já filtra) entram no `KNOWN_DEBT` abaixo, com razão escrita.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = "app/api";

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(p);
    return /route\.ts$/.test(e.name) ? [p] : [];
  });
}

const arquivos = walk(ROOT)
  .map((f) => f.replace(/\\/g, "/"))
  .filter((f) => !/\.test\.ts$/.test(f));

// Padrões que evidenciam filtro de tenant no próprio arquivo.
const FILTRO_ORG = [
  "organization_id",
  "organizationId",
  "orgId",
  "org_id",
];

// Dívida conhecida: arquivos que usam createAdminClient mas o filtro de
// organization_id mora numa função auxiliar chamada, não direto no route.
// Cada entrada tem razão escrita. A lista só pode encolher.
const KNOWN_DEBT: { reason: string; files: string[] }[] = [
  {
    reason:
      "Webhook de entrada WAHA: a organização vem da assinatura HMAC do token " +
      "do webhook (path token), validada dentro do handler; o admin client é " +
      "usado para escrever o event_log, não para consultar tenant.",
    files: ["app/api/v1/webhooks/waha/route.ts", "app/api/v1/webhooks/waha/[token]/route.ts"],
  },
  {
    reason:
      "MCP server: rota de plataforma (não de tenant), organização resolvida " +
      "pelo token de API ou pela sessão de plataforma dentro do handler.",
    files: ["app/api/mcp/route.ts"],
  },
  {
    reason:
      "OAuth MCP register/authorize/revoke: cliente OAuth, não tenant de CRM; " +
      "organização é resolvida pelo fluxo de consentimento, não por filtro direto.",
    files: [
      "app/api/mcp/oauth/register/route.ts",
      "app/api/mcp/oauth/authorize/route.ts",
      "app/api/mcp/oauth/token/route.ts",
      "app/api/mcp/oauth/revoke/route.ts",
    ],
  },
  {
    reason:
      "Avisos do sistema: leitura/gravação de avisos de plataforma, não de " +
      "tenant específico; organização vem do contexto de plataforma.",
    files: ["app/api/v1/avisos/route.ts"],
  },
  {
    reason:
      "Financeiro fidelidade: checagem de módulo ligado (organizacional) e " +
      "operações de financeiro com filtro em funções chamadas.",
    files: ["app/api/v1/financeiro/fidelidade/route.ts"],
  },
  {
    reason:
      "Handler compartilhado de contatos: usado por sessão e Bearer, filtro de " +
      "organization_id via `ctx.organization_id` resolvido do auth-dual.",
    files: ["app/api/v1/contacts/_handler.ts"],
  },
  {
    reason:
      "Handler compartilhado de conversas: filtro via contexto de auth-dual.",
    files: ["app/api/v1/conversations/_handler.ts"],
  },
  {
    reason:
      "Webhook de cobrança: provedor externo, organização por path token / HMAC.",
    files: ["app/api/v1/webhooks/cobranca/[provedor]/route.ts"],
  },
  // ── Identificadas na execução 1B (2026-12-04) ──
  {
    reason:
      "Configuração de cobrança do revendedor (COBRANCA_TOLERANCIA_DIAS): " +
      "tabela de configuração de plataforma, não de tenant; organização vem " +
      "do contexto de platform admin.",
    files: ["app/api/v1/admin/cobranca/regua/route.ts"],
  },
  {
    reason:
      "platform_admins é gerenciado exclusivamente via DBA (Spec 01 §3.4 T-04): " +
      "tabela de plataforma, read-only, sem organization_id.",
    files: ["app/api/v1/admin/platform-admins/route.ts"],
  },
  {
    reason:
      "Export de inventário de todos os tenants (operação de plataforma): " +
      "não filtra por tenant específico, devolve o conjunto inteiro para o admin.",
    files: ["app/api/v1/admin/tenants/export/route.ts"],
  },
  {
    reason:
      "Heartbeat do agente do host (Bearer INTERNAL_SECRET/INTERNAL_CRON_SECRET): " +
      "rota de sistema/plataforma, não de tenant.",
    files: ["app/api/v1/system/agent/route.ts"],
  },
  {
    reason:
      "Pedido de atualização do sistema (create run dispatched): operação de " +
      "plataforma, não consulta de tenant.",
    files: ["app/api/v1/system/update/route.ts"],
  },
  {
    reason:
      "Estado da atualização (tabela system_version, id=1): configuração de " +
      "plataforma, não tenant.",
    files: ["app/api/v1/system/version/route.ts"],
  },
  {
    reason:
      "Dreno de event_log: createAdminClient é passado para drenarSozinho(), " +
      "que filtra por organization_id de cada evento internamente (claim otimista " +
      "por linha).",
    files: ["app/api/v1/cron/event-log-drain/route.ts"],
  },
  {
    reason:
      "Catálogo de modelos OpenRouter/Models.dev: tabela ai_models de plataforma, " +
      "não tenant.",
    files: ["app/api/v1/cron/sync-model-catalog/route.ts"],
  },
  {
    reason:
      "Webhook único da instalação: organização vem da assinatura HMAC do segredo " +
      "da instalação, resolvida por resolverEntradaDaInstalacao().",
    files: ["app/api/v1/webhooks/canal-da-instalacao/route.ts"],
  },
  {
    reason:
      "OAuth MCP callback: organização, servidor, contato e conversa saem do " +
      "state (uso único, consumido antes da troca do code), nunca da URL.",
    files: ["app/api/v1/mcp-oauth/callback/[servidor]/route.ts"],
  },
  {
    reason:
      "OAuth MCP iniciar: estado de 256 bits, uso único; organização resolvida " +
      "pelo state, nunca pelo path ou body do cliente.",
    files: ["app/api/v1/mcp-oauth/iniciar/[state]/route.ts"],
  },
  {
    reason:
      "Cron de prospecção: createAdminClient é passado para tickProspecting(), " +
      "que filtra por organization_id de cada campanha internamente.",
    files: ["app/api/v1/cron/prospecting/route.ts"],
  },
  {
    reason:
      "Cron de revogação MCP OAuth: createAdminClient é passado para " +
      "revogarVencidas(), que filtra por organization_id internamente.",
    files: ["app/api/v1/cron/mcp-oauth-revogacao/route.ts"],
  },
  {
    reason:
      "Cron de campanha: createAdminClient é passado para rodarUmaRodadaDeCampanha(), " +
      "que filtra por organization_id de cada campanha internamente.",
    files: ["app/api/v1/cron/campaign-worker/route.ts"],
  },
  {
    reason:
      "Cron de cobrança: createAdminClient é passado para rodadaDaCobranca(), " +
      "que filtra por organization_id de cada empresa internamente.",
    files: ["app/api/v1/cron/cobranca/route.ts"],
  },
];

const debtFiles = new Set(
  KNOWN_DEBT.flatMap((d) => d.files).map((f) => f.replace(/\\/g, "/")),
);

const offenders: { file: string; reason: string }[] = [];

for (const f of arquivos) {
  const content = readFileSync(f, "utf8");
  if (!content.includes("createAdminClient")) continue;

  const temFiltro = FILTRO_ORG.some((pat) => content.includes(pat));
  if (temFiltro) continue;

  if (debtFiles.has(f)) continue;

  offenders.push({
    file: f,
    reason:
      "Usa createAdminClient() (service role, bypassa RLS) sem referência " +
      "evidente a organization_id / orgId / organizationId no arquivo. " +
      "Confira se o filtro de tenant está em função auxiliar chamada; se sim, " +
      "adicionar a KNOWN_DEBT com razão escrita.",
  });
}

if (offenders.length) {
  console.error(
    "createAdminClient() sem filtro evidente de organization_id (multi-tenancy, RLS bypass):",
  );
  for (const o of offenders) {
    console.error(`  ${o.file}`);
    console.error(`    - ${o.reason}`);
  }
  console.error(
    "\nRegra: handlers que usam service role devem filtrar organization_id de " +
      "fonte confiável (cookie/JWT/webhook secret/path token), nunca do body. " +
      "Se o filtro está numa função auxiliar, documente o arquivo em " +
      "KNOWN_DEBT deste script com a razão escrita. Caso contrário, adicione o " +
      "filtro explícito na rota.\n",
  );
  process.exit(1);
}

console.log(
  `OK: ${arquivos.length} route.ts varridas; nenhuma usa createAdminClient sem ` +
    `filtro evidente de organization_id (${KNOWN_DEBT.length} entradas em KNOWN_DEBT).`,
);
process.exit(0);
