// @vitest-environment node
/**
 * Contato pessoal é lido só pela pessoa que o marcou, e token não é pessoa (`lib/inbox/pessoal.ts`).
 *
 * Duas peças garantem isso para toda rota que chama `resolveAuthDual`: a guarda por endereço
 * (`lib/api/recurso-pessoal.ts`) e o cliente de leitura recortado (`lib/supabase/sem-pessoal.ts`).
 * Esta varredura lê toda `route.ts` de `app/api/v1/` e cobra decisão escrita de quem sai das duas:
 *
 *  1. rota que usa o cliente de serviço, SQL direto, função do banco ou tabela fora do recorte ligada a
 *     contato, negócio ou conversa precisa aplicar um auxiliar da regra, ou constar de uma lista com motivo;
 *  2. todo `/api/v1/<recurso>/[id]` precisa estar no mapa da guarda, ou constar de uma lista com motivo.
 *
 * `CAMINHO_PROPRIO` só encolhe: `TETO_DO_CAMINHO_PROPRIO` desce junto, e nunca sobe.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { RECURSOS_COM_MARCA_PESSOAL } from "@/lib/api/recurso-pessoal";
import { COLUNA_DA_MARCA_POR_TABELA } from "@/lib/supabase/sem-pessoal";

import { semComentarios } from "./helpers/sem-comentarios";

/** Rotas com consulta própria, fora do cliente do token. Lista fechada: rota nova aplica a regra. */
const CAMINHO_PROPRIO: Record<string, readonly string[]> = {
  "Consulta própria da rota, pelo cliente de serviço ou em tabela fora do recorte.": [
    "ai/agents/[id]/proposals",
    "ai/runs",
    "attendants/availability",
  ],
  "Devolve totais da empresa ou nomes de etiqueta.": [
    "ai/agents/[id]/tool-usage",
    "ai/evolution",
    "ai/usage",
    "campaigns/[id]/metrics",
    "contact-tags",
    "conversation-tags",
    "metrics/atrito",
    "metrics/attendants",
    "metrics/channels",
    "reports/tags",
    "tags/vocabulario",
  ],
  "Importação: enxerga toda ficha para não criar outra igual.": [
    "contacts/import/agenda",
  ],
};
const TETO_DO_CAMINHO_PROPRIO = 15;

/** Rotas que atendem à regra sem citar um auxiliar dela, ou que não leem contato. */
const NAO_PRECISA_DO_AUXILIAR: Record<string, readonly string[]> = {
  "O contato sai pelo cliente do token; a outra consulta lê o que não é cadastro.": [
    "ai/followups/enrollments",
    "ai/followups/queue",
    "channel-sessions/[id]/ai-access",
    "contacts/compare",
    "contacts/duplicates",
    "leads",
    "leads/proposals",
    "metrics/lost",
  ],
  "Andamento da importação do número, em colunas fechadas: não devolve contato nem conversa.": [
    "channel-sessions/[id]/historico",
  ],
  "A regra mora na biblioteca que a rota chama.": [
    "ai/agents/[id]/versions/[vid]/test",
    "ai/cases",
    "ai/cases/[id]",
    "automation-rules/[id]/runs",
    "automation-rules/runs",
    "imports/[id]",
    "messages",
    "prospecting/[id]/exportar",
  ],
  "Só pessoa usa: o token recebe 403.": [
    "contacts/import/etiquetas-do-whatsapp",
    "imports/[id]/undo",
    "prospecting/adicionar",
    "prospecting/importar",
  ],
  "Configuração, catálogo ou equipe da empresa: não lê contato.": [
    "ads/meta/accounts",
    "ads/meta/campaigns",
    "agenda/aviso",
    "agenda/configuracao",
    "agenda/pessoas",
    "agenda/servicos",
    "agenda/servicos/atualizar",
    "agenda/tipos",
    "agenda/tipos/reativar",
    "ai/agents",
    "ai/agents/[id]",
    "ai/agents/[id]/duplicate",
    "ai/agents/[id]/pause",
    "ai/agents/[id]/proposals/[pid]/apply",
    "ai/agents/[id]/publish",
    "ai/agents/[id]/reconcile",
    "ai/agents/[id]/versions",
    "ai/agents/[id]/versions/[vid]",
    "ai/budget",
    "ai/followup-flows",
    "ai/followup-flows/import",
    "ai/knowledge/busca",
    "ai/knowledge/reindex-all",
    "ai/knowledge/sources",
    "ai/knowledge/sources/[id]",
    "ai/knowledge/sources/[id]/reindex",
    "ai/knowledge/sources/upload",
    "ai/mapas",
    "ai/mapas/testar",
    "ai/memory",
    "ai/memory/entries",
    "ai/memory/entries/[id]",
    "ai/memory/versions/[id]",
    "ai/pacing",
    "ai/routers",
    "ai/routers/[id]",
    "ai/routers/[id]/members",
    "ai/routers/[id]/test",
    "ai/skills",
    "ai/skills/[name]",
    "ai/skills/[name]/install",
    "ai/skills/[name]/restore",
    "ai/skills/[name]/versions",
    "ai/skills/import",
    "ai/voz",
    "attendants/sectors",
    "automation-rules",
    "automation-rules/[id]",
    "campaign-templates",
    "campaign-templates/[id]",
    "campaigns",
    "campaigns/[id]",
    "channel-schedules",
    "channel-sessions",
    "channel-sessions/[id]",
    "channel-sessions/[id]/acervo",
    "channel-sessions/[id]/disabled",
    "channel-sessions/[id]/groups",
    "channel-sessions/[id]/pausa-antes-da-primeira-resposta",
    "financeiro/catalogo/[tipo]",
    "message-templates/[id]/midias",
    "message-templates/[id]/midias/[indice]",
    "products/[id]",
    "products/[id]/fotos",
    "products/import",
    "settings/agenda-apresentacao",
    "settings/campanhas",
    "settings/links-de-contato",
    "settings/proposal-templates",
    "settings/proposal-templates/[slug]",
    "settings/proposals",
    "settings/prospeccao",
    "settings/routing",
    "settings/routing/channels",
    "settings/sons",
    "settings/task-plans",
    "tabelas-de-valores",
    "tabelas-de-valores/[id]/importar",
    "team/assignable",
  ],
};

/** Recursos com id no endereço que não são de um contato só, e os que têm guarda própria na rota. */
const ENDERECO_FORA_DO_MAPA: Record<string, readonly string[]> = {
  "Configuração, catálogo ou equipe da empresa.": [
    "ai/agents",
    "ai/followup-flows",
    "ai/knowledge/sources",
    "ai/memory/entries",
    "ai/memory/versions",
    "ai/routers",
    "ai/skills",
    "automation-rules",
    "campaign-templates",
    "channel-sessions",
    "financeiro/catalogo",
    "message-template-groups",
    "message-templates",
    "phone-numbers",
    "pipelines",
    "products",
    "settings/proposal-templates",
    "tabelas-de-valores",
  ],
  "Reúne vários contatos: a lista sai pelo cliente do token ou por filtro da rota.": [
    "campaigns",
    "companies",
    "imports",
    "modulos",
    "prospecting",
  ],
  "A rota confere o alcance da linha.": [
    "ai/cases",
    "ai/routing-results",
    "campaign-suppressions",
    "company-people",
    "conversations",
    "financeiro/comandas",
    "honorarios/contratos",
    "messages",
    "trabalhadores/tarefas",
  ],
};

const APLICA_A_REGRA =
  /\b(pessoaisEntre|semLinhasPessoais|contatoEhPessoal|conversaForaDoAlcance|mensagemForaDoAlcance|marcaPermite|podeVerPessoal)\(|\b(amostraSemPessoal|leituraSemPessoal|semPessoal):|\b(contato_pessoal|is_personal)\b/;
const CLIENTE_DE_SERVICO = /\bcreateAdminClient\(\)|\bget\w*Pool\(\)|\.rpc\(/;

/** Tabelas ligadas a contato, pessoa do cadastro, negócio ou conversa que o recorte não cobre, lidas dos tipos do banco. */
const TABELAS_COM_VINCULO = [
  ...readFileSync("lib/database.types.ts", "utf8").matchAll(/\n {6}(\w+): \{\n {8}Row: \{([\s\S]*?)\n {8}\}/g),
]
  .filter(([, tabela, colunas]) => /\b(contact_id|person_id|lead_id|conversation_id):/.test(colunas!) && !COLUNA_DA_MARCA_POR_TABELA.has(tabela!))
  .map(([, tabela]) => tabela!);

/** O recurso do endereço: o que vem antes do primeiro segmento dinâmico. */
function recursoComId(rota: string): string | null {
  const i = rota.indexOf("/[");
  return i > 0 ? rota.slice(0, i) : null;
}

/** A rota sai das duas peças e não aplica auxiliar nenhum? `fonte` sem comentários. */
function precisaDeMotivo(rota: string, fonte: string): boolean {
  if (rota !== "contacts/[id]/personal" && RECURSOS_COM_MARCA_PESSOAL.has(recursoComId(rota) ?? "")) return false;
  const foraDoRecorte =
    CLIENTE_DE_SERVICO.test(fonte) ||
    TABELAS_COM_VINCULO.some((tabela) => new RegExp(`\\.from\\(\\s*["']${tabela}["']`).test(fonte));
  return foraDoRecorte && !APLICA_A_REGRA.test(fonte);
}

const BASE = "app/api/v1";
const rotas = (readdirSync(BASE, { recursive: true }) as string[])
  .map((rel) => rel.split(path.sep).join("/"))
  .filter((rel) => rel.endsWith("/route.ts"))
  .map((rel) => ({ rota: rel.slice(0, -"/route.ts".length), bruta: readFileSync(path.join(BASE, rel), "utf8") }))
  .filter(({ bruta }) => bruta.includes("resolveAuthDual("))
  .map(({ rota, bruta }) => ({ rota, fonte: semComentarios(bruta, "route.ts") }))
  .filter(({ fonte }) => fonte.includes("resolveAuthDual("))
  .sort((a, b) => a.rota.localeCompare(b.rota));

const proprias = Object.values(CAMINHO_PROPRIO).flat();
const listadas = [...proprias, ...Object.values(NAO_PRECISA_DO_AUXILIAR).flat()];

describe("rota que aceita token e consulta por fora do cliente dele", () => {
  it("a varredura acha as rotas e as tabelas (controle de vacuidade)", () => {
    expect(rotas.length).toBeGreaterThanOrEqual(200);
    expect(TABELAS_COM_VINCULO).toEqual(
      expect.arrayContaining(["messages", "calendar_appointments", "company_people", "crm_lead_reactivations", "jev_router_decisions"]),
    );
  });

  it("cada uma aplica a regra do contato pessoal ou tem motivo escrito, e a lista não tem sobra", () => {
    const achadas = rotas.filter(({ rota, fonte }) => precisaDeMotivo(rota, fonte)).map(({ rota }) => rota);
    expect([...listadas].sort()).toEqual([...achadas].sort());
  });

  it("a lista de consulta própria só encolhe", () => {
    expect(proprias.length).toBe(TETO_DO_CAMINHO_PROPRIO);
  });

  it("rota nova que lê contato pelo cliente de serviço precisa da regra; com ela, passa", () => {
    const nova = 'const a = await resolveAuthDual(req, o); createAdminClient().from("contacts").select("id");';
    expect(precisaDeMotivo("contatos-novos", nova)).toBe(true);
    expect(precisaDeMotivo("contatos-novos", `${nova} await pessoaisEntre(org, "contacts", ids);`)).toBe(false);
    expect(precisaDeMotivo("agenda-nova", 'authz.supabase.from("calendar_appointments").select("title")')).toBe(true);
    expect(precisaDeMotivo("retomadas-novas", 'authz.supabase.from("crm_lead_reactivations").select("id")')).toBe(true);
    expect(precisaDeMotivo("roteador-novo", "authz.supabase.from('jev_router_decisions').select('id')")).toBe(true);
    expect(precisaDeMotivo("negocios-novos", 'authz.supabase.from("crm_leads").select("id")')).toBe(false);
  });
});

describe("recurso com id no endereço", () => {
  it("está no mapa da guarda ou tem motivo escrito, e a lista não tem sobra", () => {
    const recursos = new Set(rotas.map(({ rota }) => recursoComId(rota)).filter((r): r is string => r !== null));
    expect([...RECURSOS_COM_MARCA_PESSOAL.keys(), ...Object.values(ENDERECO_FORA_DO_MAPA).flat()].sort()).toEqual(
      [...recursos].sort(),
    );
  });
});
