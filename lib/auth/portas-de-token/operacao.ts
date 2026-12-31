/**
 * PORTAS DE TOKEN — OPERAÇÃO (Spec 33, fatia R2).
 *
 * Rotas de operação (contatos, conversas, negócios, agenda…). O token precisa de `mcp:read`/`mcp:write`, e do papel da tool MCP da mesma ação quando ela exige mais (`tokenRole`).
 */
import type { ModeloDePorta } from "./porta";

// Cada modelo é o caminho de uma pasta de `app/` cuja `route.ts` chama
// `resolveAuthDual` em pelo menos um método. Método que continua só de sessão
// na mesma rota segue recusando o token com 401 no `requireRole`, porque o
// proxy filtra por caminho e não por método. A cerca
// `tests/unit/rotas-bearer-tem-porta-no-proxy.test.ts` reprova porta sem rota
// com token e rota com token sem porta.
export const MODELOS_DA_OPERACAO: readonly ModeloDePorta[] = [
  // TAREFAS, DEMANDAS E CHAMADAS (tarefa 9 da R2). Quem autentica é a própria
  // rota, por `resolveAuthDual` (sessão OU Bearer `dsk_…`, a organização vinda
  // da linha do token): `mcp:read` no GET e `mcp:write` na escrita, com o papel
  // que a sessão já exige (`viewer` lê tarefas, `agent` escreve tarefas e
  // demandas, `manager` lê as chamadas). Segmento `[id]` em forma de UUID: nenhum
  // desses diretórios tem irmão literal que daria carona.
  //
  // `/api/v1/calls` abre o caminho inteiro, mas só o GET aceita token: o POST
  // (originar ligação) segue com `requireRole`, que recusa o Bearer sem cookie
  // com 401.
  "/api/v1/tasks",
  "/api/v1/tasks/[id]",
  "/api/v1/demandas/[id]",
  "/api/v1/calls",
  // CONTATOS E TAGS DE CONTATO (tarefa 1 da R2). Quem autentica é a própria
  // rota, por `resolveAuthDual` (sessão OU Bearer `dsk_…`, a organização vinda
  // da linha do token): `mcp:read` no GET e `mcp:write` na escrita, com o papel
  // que a sessão já exige. Segmentos `[id]` e `[proposal_id]`/`[enrollmentId]`
  // em forma de UUID: nenhum desses diretórios tem irmão literal que dê carona
  // além de `proposals/[proposal_id]` (não convertido: fica só de sessão).
  "/api/v1/contact-tags",
  "/api/v1/contacts/[id]",
  "/api/v1/contacts/[id]/always-human",
  "/api/v1/contacts/[id]/carteira",
  "/api/v1/contacts/[id]/compras",
  "/api/v1/contacts/[id]/crm-summary",
  "/api/v1/contacts/[id]/hierarquia-do-anuncio",
  "/api/v1/contacts/[id]/person",
  "/api/v1/contacts/[id]/personal",
  "/api/v1/contacts/[id]/proposals",
  "/api/v1/contacts/[id]/proposals/[proposal_id]",
  "/api/v1/contacts/[id]/roteiros",
  "/api/v1/contacts/[id]/roteiros/[enrollmentId]/negocio",
  "/api/v1/contacts/[id]/timeline",
  "/api/v1/contacts/[id]/vinculos",
  "/api/v1/contacts/bulk",
  "/api/v1/contacts/compare",
  "/api/v1/contacts/duplicates",
  // `duplicates/dismiss` (POST, `mcp:write`, `manager`): literal irmão de `duplicates`,
  // com porta própria e a mesma regra do pool `pg` filtrado por organização.
  "/api/v1/contacts/duplicates/dismiss",
  "/api/v1/contacts/import/agenda",
  "/api/v1/contacts/import",
  "/api/v1/contacts/merge",
  // CONVERSAS E TAGS DE CONVERSA (tarefa 2 da R2). Quem autentica é a própria
  // rota, por `resolveAuthDual` (sessão OU Bearer `dsk_…`, a organização vinda
  // da linha do token): `mcp:read` no GET e `mcp:write` na escrita, com o papel
  // que a sessão já exige (`viewer` lê, `agent` escreve). Segmento `[id]` em
  // forma de UUID: nenhum desses diretórios tem irmão literal que dê carona
  // além dos que não ganharam porta (`claim`, `mark-read`, `release`, `export`,
  // `drafts`, e as rotas que ficaram só de sessão: ver o plano R2), listados na borda do teste da área.
  "/api/v1/conversation-tags",
  "/api/v1/conversations",
  "/api/v1/conversations/[id]",
  "/api/v1/conversations/[id]/messages",
  "/api/v1/conversations/[id]/notes",
  // Leituras que ganharam o token depois (o resto dessas rotas segue só de
  // sessão: transferir, convidar e remover participante, apagar nota).
  "/api/v1/conversations/[id]/notes/[noteId]/media",
  "/api/v1/conversations/[id]/participants",
  "/api/v1/conversations/[id]/transfer",
  "/api/v1/conversations/[id]/passagens",
  "/api/v1/conversations/[id]/retention",
  "/api/v1/conversations/[id]/sector",
  "/api/v1/conversations/[id]/snooze",
  "/api/v1/conversations/[id]/usable-for-rag",
  // O sinal de ritmo de conversas novas da conexão (#5893): só leitura, `mcp:read`.
  "/api/v1/conversations/[id]/ritmo-de-conversas-novas",
  // COMANDOS DE CONVERSA (#4517): pausar/retomar a IA e encerrar/reabrir. A rota
  // cobra `conversations:write` (`lib/auth/escopo-das-escritas.ts`), sem trocar o
  // responsável — o que a integração fazia por transferência.
  "/api/v1/conversations/[id]/pause-ai",
  "/api/v1/conversations/[id]/reactivate-bot",
  "/api/v1/conversations/[id]/close",
  "/api/v1/conversations/[id]/reopen",
  // LEADS (tarefa 3 da R2). Quem autentica é a própria rota, por `resolveAuthDual`
  // (sessão OU Bearer `dsk_…`, a organização vinda da linha do token): `mcp:read`
  // no GET e `mcp:write` na escrita, com o papel que a sessão já exige
  // (`viewer` lê, `agent` escreve). Segmentos `[id]`, `[attachmentId]` e `[pid]`
  // em forma de UUID: nenhum desses diretórios tem irmão literal que dê carona
  // além do que ficou só de sessão (`leads/[id]/conversion/retry`), listado na
  // borda do teste da área.
  "/api/v1/leads",
  "/api/v1/leads/[id]/attachments",
  "/api/v1/leads/[id]/attachments/[attachmentId]/media",
  "/api/v1/leads/[id]/clone",
  "/api/v1/leads/[id]/contatos-relacionados",
  "/api/v1/leads/[id]/eventos",
  "/api/v1/leads/[id]/field-proposals",
  "/api/v1/leads/[id]/field-proposals/[pid]",
  "/api/v1/leads/[id]/lose",
  "/api/v1/leads/[id]/move",
  "/api/v1/leads/[id]/next-action",
  "/api/v1/leads/[id]/reactivation",
  "/api/v1/leads/[id]/retomar",
  "/api/v1/leads/[id]/timeline",
  "/api/v1/leads/[id]/win",
  "/api/v1/leads/bulk",
  "/api/v1/leads/import",
  // `at-risk` (GET, `mcp:read`, `agent`): o radar de risco da organização, pela mesma
  // montagem da tool MCP. Receita B: a sessão segue com `requireRole`.
  "/api/v1/leads/at-risk",
  "/api/v1/leads/proposals",
  "/api/v1/leads/reactivations",
  // AGENDA (tarefa 4 da R2). Quem autentica é a própria rota, por `resolveAuthDual`
  // (sessão OU Bearer `dsk_…`, a organização vinda da linha do token): `mcp:read`
  // no GET e `mcp:write` na escrita, com o papel que a sessão já exige. Nenhum
  // destes caminhos tem `[id]` nem irmão literal que dê carona. O método que
  // ficou só de sessão nesses caminhos (`excecoes` POST: a pessoa da sessão é a
  // dona da agenda) recusa o Bearer com 401 pelo `requireRole`, e a borda do
  // teste da área prova isso. `excecoes` DELETE aceita token (`mcp:write`, com
  // `tokenRole` `manager`).
  "/api/v1/agenda/aviso",
  "/api/v1/agenda/configuracao",
  "/api/v1/agenda/enderecos",
  "/api/v1/agenda/excecoes",
  "/api/v1/agenda/horarios-livres",
  "/api/v1/agenda/pessoas",
  "/api/v1/agenda/tipos/reativar",
  "/api/v1/agenda/vinculos",

  // PROPOSTAS (fatia R2, ordem R2-05). Quem autentica é a própria rota, por
  // `resolveAuthDual` (sessão OU Bearer `dsk_…`, a organização vinda da linha do
  // token): `mcp:read` no GET e `mcp:write` na escrita, com o papel que a sessão
  // já exige (`viewer` lê, `agent` cria e ajusta, `manager` troca o modelo, edita
  // o documento, revisa e descarta). Segmento `[id]` em forma de UUID. `send`
  // (envia ao cliente final), `assistant` e `preencher-com-conversa` (ambos com
  // o pool do Postgres e a IA) seguem só de sessão: não ganham porta.
  "/api/v1/proposals",
  "/api/v1/proposals/[id]",
  "/api/v1/proposals/[id]/assistant/apply",
  "/api/v1/proposals/[id]/assistant/disponibilidade",
  "/api/v1/proposals/[id]/decide",
  "/api/v1/proposals/[id]/documento",
  "/api/v1/proposals/[id]/modelo",
  "/api/v1/proposals/[id]/previa",
  "/api/v1/proposals/[id]/revise",

  // CAMPANHAS, MODELOS DE TEXTO E EXCLUSÕES (tarefa 6 da R2). Quem autentica é a
  // própria rota, por `resolveAuthDual` (sessão OU Bearer `dsk_…`, a organização
  // vinda da linha do token): `mcp:read` no GET e `mcp:write` na escrita e no
  // POST de prévia, com o papel `manager` que a sessão já exige. Nenhuma tool do
  // catálogo MCP faz ação de campanha, então não há `tokenRole`.
  // Segmento `[id]` em forma de UUID. FICA SÓ DE SESSÃO: `campaigns/[id]/[acao]`
  // (inicia, retoma e testa envio a cliente final) — sem porta aqui.
  "/api/v1/campaign-suppressions",
  "/api/v1/campaign-suppressions/[id]",
  "/api/v1/campaign-templates",
  "/api/v1/campaign-templates/[id]",
  "/api/v1/campaigns",
  "/api/v1/campaigns/[id]",
  "/api/v1/campaigns/[id]/metrics",
  "/api/v1/campaigns/[id]/recipients",
  "/api/v1/campaigns/modelos",
  "/api/v1/campaigns/preview",

  // EMPRESAS, PESSOAS, VÍNCULOS E NÚMEROS DE VOZ (R2, tarefa 7). Quem autentica é a
  // própria rota, por `resolveAuthDual` (sessão OU Bearer `dsk_…`, a organização
  // vinda da linha do token): `mcp:read` no GET e `mcp:write` na escrita, com o
  // papel que a sessão já exige. Nenhuma tool MCP faz estas ações, então sem
  // `tokenRole`. Segmentos `[id]` em forma de UUID; o único irmão literal,
  // `companies/lookup`, ganhou porta por ser método convertido.
  "/api/v1/companies",
  "/api/v1/companies/lookup",
  "/api/v1/companies/[id]",
  "/api/v1/companies/[id]/enrich",
  "/api/v1/company-people",
  "/api/v1/company-people/[id]",
  "/api/v1/people",
  "/api/v1/people/[id]",
  "/api/v1/phone-numbers",
  "/api/v1/phone-numbers/[id]",
  // FINANCEIRO E HONORÁRIOS (R2, tarefa 8). Só LEITURA por token (doc 376, que
  // segue o doc 318: "começando só por leitura"). Quem autentica o GET é a própria
  // rota, por `resolveAuthDual` (sessão OU Bearer `dsk_…` com `mcp:read`, a
  // organização vinda da linha do token), com o papel que a sessão já exige
  // (`viewer`). Não há `tokenRole`.
  //
  // Toda ESCRITA desses caminhos segue só de sessão e recusa o Bearer com 401
  // pelo `requireRole`: abrir e alterar comanda, lançar e tirar item, lançamento
  // (criar, pagar, apagar), fidelidade, catálogo, contrato e parcela de
  // honorário. Abrir a escrita por token é fatia própria. Os caminhos que só têm
  // escrita (`comandas/[id]/itens`, `comandas/[id]/itens/[itemId]`,
  // `lancamentos/[id]`) e os irmãos literais `estornar`, `finalizar`,
  // `faturar-lote` e `pagar` não ganham porta; a borda do teste da área prova isso.
  //
  // `[tipo]` do catálogo não é id: a classe é a mesma que `ehEntidadeDoCatalogo`
  // aceita na rota (`ENTIDADES_DO_CATALOGO`).
  "/api/v1/financeiro/comandas",
  "/api/v1/financeiro/comandas/pendentes",
  "/api/v1/financeiro/comandas/[id]",
  "/api/v1/financeiro/fidelidade",
  "/api/v1/financeiro/lancamentos",
  {
    caminho: "/api/v1/financeiro/catalogo/[tipo]",
    segmentos: {
      tipo: "contas|formas_de_pagamento|planos_de_conta|regras_de_comissao|recorrencias",
    },
    amostras: { tipo: "contas" },
  },
  "/api/v1/honorarios/contratos",
  "/api/v1/honorarios/contratos/[id]/parcelas",
  // TRABALHADORES DE IA (módulo opcional): criar tarefa, ver a tarefa e acompanhar os eventos. Quem
  // autentica é a própria rota, por `resolveAuthDual`, com o escopo `trabalhadores:missoes` e papel de
  // gerente. Comentar, agir, decidir e contas seguem só de sessão e não têm porta.
  "/api/v1/trabalhadores/tarefas",
  "/api/v1/trabalhadores/tarefas/[id]",
  "/api/v1/trabalhadores/tarefas/[id]/eventos",
];
