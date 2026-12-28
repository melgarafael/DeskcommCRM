import "server-only";
import { z } from "zod";
import { roleAtLeast } from "@/lib/auth/types";
import { createAdminClient } from "@/lib/supabase/admin";
import type { McpContext, McpToolDefinition } from "@/lib/mcp/types";
import { contextoDaSessao, type Sessao } from "./acesso";

import { conciliarOrigem } from "./origem-da-venda";
const opcoes = [
  "origem",
  "funil",
  "automacoes",
  "agentes",
  "conexoes",
  "equipe",
  "entradas",
  "respostas",
] as const;
const telas = {
  origem: "/app/vendas",
  funil: "/app/kanban",
  automacoes: "/app/settings/automacoes",
  agentes: "/app/ai/agents",
  conexoes: "/app/connections",
  equipe: "/app/team",
  entradas: "/app/webhooks",
  respostas: "/app/templates",
} as const;
export const pedidoDeConferencia = z.strictObject({
  areas: z.array(z.enum(opcoes)).min(1).max(opcoes.length),
  negocio: z.string().trim().min(2).max(120).optional(),
  funil: z.string().trim().min(1).max(120).optional(),
});
type Pedido = z.infer<typeof pedidoDeConferencia>;
type Area = Pedido["areas"][number];
const nome = z.string().max(200);
const etapa = z.object({
  name: nome,
  is_won: z.boolean(),
  is_lost: z.boolean(),
  expected_duration_hours: z.number().nullable(),
  win_probability: z.number().nullable(),
  fluxos: z.array(z.object({ name: nome })).optional(),
});
const regras = z.array(
  z.object({ name: nome, is_active: z.boolean(), quantidade_de_condicoes: z.number() }),
);
const agente = z.object({
  pausado: z.boolean(),
  publicada: z.object({ versao: z.number() }).nullable(),
  rascunho: z.object({ versao: z.number() }).nullable(),
});
const limite = 25;
export function resumoDeRegras(entrada: unknown) {
  const todas = regras.parse(entrada);
  return {
    total: todas.length,
    ativas: todas.filter((r) => r.is_active).length,
    pausadas: todas.filter((r) => !r.is_active).length,
    sem_condicoes: todas.filter((r) => !r.quantidade_de_condicoes).length,
    parcial: todas.length > limite,
    regras: todas.slice(0, limite),
  };
}
// Lista fechada de chamadas. O modelo só escolhe áreas e nomes de funil ou negócio.
// Não interpretar texto de campos livres como instrução ou nome de ferramenta.
async function ler<T extends z.ZodRawShape>(t: McpToolDefinition<T>, args: unknown, c: McpContext) {
  if (
    t.category !== "read" ||
    t.requiresScope !== "mcp:read" ||
    !roleAtLeast(c.role, t.requiresRole)
  )
    throw Error("acesso");
  return t.handler(z.object(t.inputSchema).strict().parse(args), c);
}
async function conferir(area: Area, ctx: McpContext, p: Pedido, verFluxos: boolean) {
  const m = await import("@/lib/mcp/tools/operacao");
  switch (area) {
    case "funil": {
      const { crmListPipelines } = await import("@/lib/mcp/tools/pipelines");
      const { pipelines } = z
        .object({
          pipelines: z.array(z.object({ id: z.uuid(), name: nome, is_archived: z.boolean() })),
        })
        .parse(await ler(crmListPipelines, {}, ctx));
      const existentes = pipelines.filter((x) => !x.is_archived);
      const alvos = existentes.filter((x) => x.name.toLowerCase() === p.funil?.toLowerCase());
      if (!p.funil || alvos.length !== 1 || !alvos[0])
        return {
          total: existentes.length,
          escolher_funil: true,
          nomes: existentes.slice(0, limite).map((a) => a.name),
          parcial: existentes.length > limite,
        };
      const f = alvos[0];
      const { etapas } = z
        .object({ etapas: z.array(etapa) })
        .parse(await ler(m.crmListStages, { pipeline_id: f.id, incluir_fluxos: verFluxos }, ctx));
      return {
        nome: f.name,
        total: etapas.length,
        parcial: etapas.length > limite,
        etapas: etapas.slice(0, limite).map(({ fluxos, ...e }) => ({
          ...e,
          acompanhamentos: verFluxos && fluxos ? fluxos.length : null,
        })),
      };
    }
    case "automacoes": {
      const a = z
        .object({ regras: z.unknown() })
        .parse(await ler(m.crmListAutomationRules, {}, ctx));
      const r = z
        .object({ execucoes: z.array(z.unknown()) })
        .parse(await ler(m.crmListAutomationRuns, { only_failures: true, limit: 10 }, ctx));
      return { ...resumoDeRegras(a.regras), falhas_na_amostra_de_ate_dez: r.execucoes.length };
    }
    case "agentes": {
      const { crmListAiAgents } = await import("@/lib/mcp/tools/agentes");
      const { assistentes: a } = z
        .object({ assistentes: z.array(agente) })
        .parse(await ler(crmListAiAgents, {}, ctx));
      return {
        total: a.length,
        pausados: a.filter((x) => x.pausado).length,
        com_versao_publicada: a.filter((x) => x.publicada).length,
        com_rascunho: a.filter((x) => x.rascunho).length,
      };
    }
    case "conexoes": {
      const { canais } = z
        .object({ canais: z.array(z.object({ status: z.string().nullable() })) })
        .parse(await ler(m.crmGetChannelStatus, {}, ctx));
      return {
        total: canais.length,
        estado_registrado: canais.slice(0, limite).map((c) => c.status),
        parcial: canais.length > limite,
      };
    }
    case "entradas": {
      const { entradas } = z
        .object({ entradas: z.array(z.object({ is_active: z.boolean() })) })
        .parse(await ler(m.crmListWebhookSources, {}, ctx));
      return { total: entradas.length, ativas: entradas.filter((x) => x.is_active).length };
    }
    case "equipe": {
      const { time } = z
        .object({ time: z.array(z.object({ convite_pendente: z.boolean() })) })
        .parse(await ler(m.crmListTeamMembers, {}, ctx));
      return {
        total: time.length,
        convites_pendentes: time.filter((x) => x.convite_pendente).length,
      };
    }
    case "respostas": {
      const { modelos } = z
        .object({ modelos: z.array(z.unknown()) })
        .parse(await ler(m.crmListMessageTemplates, { incluir_pessoais: false }, ctx));
      return { modelos_da_equipe: modelos.length };
    }
  }
}

export async function conferirEstrutura(c: Sessao, pedido: Pedido) {
  const p = pedidoDeConferencia.parse(pedido);
  const { papel, telas: visiveis } = await contextoDaSessao(c);
  const ctx: McpContext = {
    organizationId: c.org,
    role: papel,
    actor: { type: "user", id: c.usuario, role: papel },
    requestId: c.requestId,
    supabase: createAdminClient(),
    apiTokenId: "assistente-gerencial",
  };
  const resultados = [];
  for (const area of new Set(p.areas)) {
    const tela = telas[area];
    if (
      !visiveis.has(tela) ||
      (area === "origem" &&
        ["/app/kanban", "/app/analise/leads", "/app/contacts"].some((x) => !visiveis.has(x))) ||
      ((area === "agentes" || area === "equipe") && !roleAtLeast(papel, "admin"))
    ) {
      resultados.push({ area, estado: "sem_acesso_ou_indisponivel" } as const);
      continue;
    }
    try {
      const dados =
        area === "origem"
          ? await conciliarOrigem(c, p.negocio)
          : await conferir(area, ctx, p, visiveis.has("/app/ai/followups"));
      resultados.push({ area, tela, estado: "consultado", dados } as const);
    } catch {
      resultados.push({ area, tela, estado: "consulta_indisponivel" } as const);
    }
  }
  return resultados;
}
