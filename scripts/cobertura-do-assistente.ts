import { readdirSync, readFileSync } from "node:fs";
import { Modulo } from "../curso/licao";
import { NAV_CATALOG } from "../lib/navigation/catalogo";

// Cada linha é uma porta de entrada do aplicativo. Subtelas e operações da API
// são inventariadas dentro da etapa antes de declarar a jornada coberta.
const etapas = [
  ["1 · Agenda", "agenda agenda/lista-de-espera agenda/avisos settings/tenant/agenda"],
  ["2 · Editores", "assistente ai/followups webhooks settings/automacoes settings/followup-por-etapa"],
  ["3 · Atendimento e canais", "inbox radar templates connections calls cold-call ai/inbox ai/cases ai/cases/avisos settings/atendimento settings/links-de-contato settings/voip-trunk"],
  ["4 · Operação comercial", "kanban prospecting campaigns contacts companies people tasks tasks/planos products servicos imports proposals comandas vendas faturamento honorarios cadencias settings/cadencias settings/tenant/proposals settings/tenant/proposals/modelos settings/tenant/financeiro settings/tenant/pipelines settings/tags"],
  ["5 · Configuração e operação da IA", "ai/agents ai/atendimento ai/routers ai/credentials ai/providers ai/knowledge/sources ai/memory ai/skills ai/proposals ai/runs ai/usage ai/evolution"],
  ["6 · Análise", "metrics settings/metas ads/meta ads/google activities painel operacao operacao/relatorios settings/conversoes settings/meta-ads"],
  ["7 · Organização, integrações e governança", "settings/organizacoes settings/profile settings/security settings/notifications settings/aplicativo team settings/recursos settings/tenant settings/marca settings/aparencia settings/billing lgpd/requests ouvidoria settings/api-tokens settings/servidor-mcp-externo extensions integracao-dados integrations/amigo integrations/nuvemshop audit ajuda"],
] as const;

const porRota = new Map<string, string>();
for (const [etapa, caminhos] of etapas) {
  for (const caminho of caminhos.split(" ")) {
    const rota = `/app/${caminho}`;
    if (porRota.has(rota)) throw new Error(`Etapa duplicada: ${rota}`);
    porRota.set(rota, etapa);
  }
}
const aulas = new Map<string, number>();
for (const arquivo of readdirSync("curso/licoes").filter((nome) => nome.endsWith(".json"))) {
  const modulo = Modulo.parse(JSON.parse(readFileSync(`curso/licoes/${arquivo}`, "utf8")));
  aulas.set(modulo.tela, (aulas.get(modulo.tela) ?? 0) + modulo.licoes.length);
}
const linhas = NAV_CATALOG.map(({ href, label }) => ({
  etapa: porRota.get(href) ?? "Triagem pendente",
  tela: label,
  rota: href,
  aulas: aulas.get(href) ?? 0,
}));
console.info("Etapa\tTela\tRota\tAulas");
for (const linha of linhas) console.info([linha.etapa, linha.tela, linha.rota, linha.aulas].join("\t"));
const pendentes = linhas.filter((l) => !porRota.has(l.rota));
const rotasAtuais = new Set<string>(linhas.map((l) => l.rota));
const removidas = [...porRota.keys()].filter((rota) => !rotasAtuais.has(rota));
console.info(`${linhas.length} entradas no catálogo; ${linhas.filter((l) => l.aulas > 0).length} com aulas; ${pendentes.length} a classificar.`);
if (removidas.length) console.warn("Rotas planejadas ausentes no catálogo:", removidas.join(", "));
if (pendentes.length || removidas.length) process.exitCode = 1;
