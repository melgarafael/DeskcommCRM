import "server-only";
import { NextRequest } from "next/server";
import { resumoRestrito } from "./resumos-restritos";
import { z } from "zod";
import { telasDaSessao, type Sessao } from "./acesso";

// Somente GETs internos sem sincronização, envio ou contato com fornecedores.
// Chamadas com cookie de sessão passam pelos mesmos guards da tela.
type Fonte = {
  tela: string;
  rota: string;
  abrir: () => Promise<{ GET: (req: NextRequest) => Promise<Response> }>;
};
export const fontes = {
  prospeccao: {
    tela: "/app/prospecting",
    rota: "prospecting",
    abrir: () => import("@/app/api/v1/prospecting/route"),
  },
  radar: {
    tela: "/app/radar",
    rota: "leads/at-risk",
    abrir: () => import("@/app/api/v1/leads/at-risk/route"),
  },
  respostas_rapidas: {
    tela: "/app/templates",
    rota: "message-templates",
    abrir: () => import("@/app/api/v1/message-templates/route"),
  },
  funis: {
    tela: "/app/kanban",
    rota: "pipelines",
    abrir: () => import("@/app/api/v1/pipelines/route"),
  },
  cadastros: {
    tela: "/app/contacts",
    rota: "contacts",
    abrir: () => import("@/app/api/v1/contacts/route"),
  },
  empresas: {
    tela: "/app/companies",
    rota: "companies",
    abrir: () => import("@/app/api/v1/companies/route"),
  },
  pessoas: {
    tela: "/app/people",
    rota: "people",
    abrir: () => import("@/app/api/v1/people/route"),
  },
  fila_de_ligacoes: {
    tela: "/app/cold-call",
    rota: "cold-call",
    abrir: () => import("@/app/api/v1/cold-call/route"),
  },
  produtos: {
    tela: "/app/products",
    rota: "products",
    abrir: () => import("@/app/api/v1/products/route"),
  },
  aviso_agenda: {
    tela: "/app/agenda/avisos",
    rota: "agenda/aviso",
    abrir: () => import("@/app/api/v1/agenda/aviso/route"),
  },
  etapas: {
    tela: "/app/settings/tenant/pipelines",
    rota: "pipelines",
    abrir: () => import("@/app/api/v1/pipelines/route"),
  },
  acompanhamentos: {
    tela: "/app/ai/followups",
    rota: "ai/followup-flows",
    abrir: () => import("@/app/api/v1/ai/followup-flows/route"),
  },
  roteiros: {
    tela: "/app/ai/atendimento",
    rota: "ai/followup-flows?surface=atendimento",
    abrir: () => import("@/app/api/v1/ai/followup-flows/route"),
  },
  credenciais: {
    tela: "/app/ai/credentials",
    rota: "ai/credentials",
    abrir: () => import("@/app/api/v1/ai/credentials/route"),
  },
  casos: {
    tela: "/app/ai/cases",
    rota: "ai/cases",
    abrir: () => import("@/app/api/v1/ai/cases/route"),
  },
  alertas: {
    tela: "/app/ai/inbox",
    rota: "ai/inbox",
    abrir: () => import("@/app/api/v1/ai/inbox/route"),
  },
  sugestoes: {
    tela: "/app/ai/proposals",
    rota: "leads/proposals",
    abrir: () => import("@/app/api/v1/leads/proposals/route"),
  },
  execucoes: {
    tela: "/app/ai/runs",
    rota: "ai/runs",
    abrir: () => import("@/app/api/v1/ai/runs/route"),
  },
  etiquetas: {
    tela: "/app/settings/tags",
    rota: "tags/vocabulario",
    abrir: () => import("@/app/api/v1/tags/vocabulario/route"),
  },
  contratos: {
    tela: "/app/honorarios",
    rota: "honorarios/contratos",
    abrir: () => import("@/app/api/v1/honorarios/contratos/route"),
  },
  tokens: {
    tela: "/app/settings/api-tokens",
    rota: "settings/api-tokens",
    abrir: () => import("@/app/api/v1/settings/api-tokens/route"),
  },
  telefonia: {
    tela: "/app/settings/voip-trunk",
    rota: "voip/trunk",
    abrir: () => import("@/app/api/v1/voip/trunk/route"),
  },
  automacoes: {
    tela: "/app/settings/automacoes",
    rota: "automation-rules",
    abrir: () => import("@/app/api/v1/automation-rules/route"),
  },
  equipe: { tela: "/app/team", rota: "team", abrir: () => import("@/app/api/v1/team/route") },
  convites: {
    tela: "/app/team",
    rota: "team/invites",
    abrir: () => import("@/app/api/v1/team/invites/route"),
  },
  servicos: {
    tela: "/app/servicos",
    rota: "servicos",
    abrir: () => import("@/app/api/v1/servicos/route"),
  },
  importacoes: {
    tela: "/app/imports",
    rota: "imports",
    abrir: () => import("@/app/api/v1/imports/route"),
  },
  cadencias: {
    tela: "/app/cadencias",
    rota: "cadencias",
    abrir: () => import("@/app/api/v1/cadencias/route"),
  },
  roteadores: {
    tela: "/app/ai/routers",
    rota: "ai/routers",
    abrir: () => import("@/app/api/v1/ai/routers/route"),
  },
  habilidades: {
    tela: "/app/ai/skills",
    rota: "ai/skills",
    abrir: () => import("@/app/api/v1/ai/skills/route"),
  },
  biblioteca: {
    tela: "/app/ai/knowledge/sources",
    rota: "ai/knowledge/sources",
    abrir: () => import("@/app/api/v1/ai/knowledge/sources/route"),
  },
  provedores: {
    tela: "/app/ai/providers",
    rota: "ai/credentials",
    abrir: () => import("@/app/api/v1/ai/credentials/route"),
  },
  historico_chamadas: {
    tela: "/app/calls",
    rota: "voice/calls/history",
    abrir: () => import("@/app/api/v1/voice/calls/history/route"),
  },
  ligacoes: { tela: "/app/calls", rota: "calls", abrir: () => import("@/app/api/v1/calls/route") },
  enderecos: {
    tela: "/app/settings/tenant/agenda",
    rota: "agenda/enderecos",
    abrir: () => import("@/app/api/v1/agenda/enderecos/route"),
  },
  horarios: {
    tela: "/app/connections",
    rota: "channel-schedules",
    abrir: () => import("@/app/api/v1/channel-schedules/route"),
  },
  comandas: {
    tela: "/app/comandas",
    rota: "financeiro/comandas",
    abrir: () => import("@/app/api/v1/financeiro/comandas/route"),
  },
  lancamentos: {
    tela: "/app/settings/tenant/financeiro",
    rota: "financeiro/lancamentos",
    abrir: () => import("@/app/api/v1/financeiro/lancamentos/route"),
  },
  hoteis: {
    tela: "/app/hotelaria/hoteis",
    rota: "hotelaria/propriedades",
    abrir: () => import("@/app/api/v1/hotelaria/propriedades/route"),
  },
  reservas: {
    tela: "/app/hotelaria",
    rota: "hotelaria/reservas",
    abrir: () => import("@/app/api/v1/hotelaria/reservas/route"),
  },
  dados_externos: {
    tela: "/app/integracao-dados",
    rota: "external-db/connections",
    abrir: () => import("@/app/api/v1/external-db/connections/route"),
  },
  extensoes: {
    tela: "/app/extensions",
    rota: "extensions",
    abrir: () => import("@/app/api/v1/extensions/route"),
  },
  clinica: {
    tela: "/app/integrations/amigo",
    rota: "integrations/amigo",
    abrir: () => import("@/app/api/v1/integrations/amigo/route"),
  },
  auditoria: { tela: "/app/audit", rota: "audit", abrir: () => import("@/app/api/v1/audit/route") },
  campanhas: {
    tela: "/app/campaigns",
    rota: "campaigns",
    abrir: () => import("@/app/api/v1/campaigns/route"),
  },
  modelos_de_campanha: {
    tela: "/app/campaigns",
    rota: "campaign-templates",
    abrir: () => import("@/app/api/v1/campaign-templates/route"),
  },
  tarefas: {
    tela: "/app/tasks/planos",
    rota: "settings/task-plans",
    abrir: () => import("@/app/api/v1/settings/task-plans/route"),
  },
  propostas: {
    tela: "/app/proposals",
    rota: "proposals",
    abrir: () => import("@/app/api/v1/proposals/route"),
  },
  modelos_de_proposta: {
    tela: "/app/settings/tenant/proposals/modelos",
    rota: "settings/proposal-templates",
    abrir: () => import("@/app/api/v1/settings/proposal-templates/route"),
  },
  canais: {
    tela: "/app/metrics",
    rota: "metrics/channels",
    abrir: () => import("@/app/api/v1/metrics/channels/route"),
  },
  atividades: {
    tela: "/app/activities",
    rota: "reports/activities",
    abrir: () => import("@/app/api/v1/reports/activities/route"),
  },
  origens: {
    tela: "/app/webhooks",
    rota: "webhook-sources",
    abrir: () => import("@/app/api/v1/webhook-sources/route"),
  },
  links: {
    tela: "/app/settings/links-de-contato",
    rota: "settings/links-de-contato",
    abrir: () => import("@/app/api/v1/settings/links-de-contato/route"),
  },
  agentes: {
    tela: "/app/ai/agents",
    rota: "ai/agents",
    abrir: () => import("@/app/api/v1/ai/agents/route"),
  },
  desempenho: {
    tela: "/app/ai/evolution",
    rota: "ai/evolution",
    abrir: () => import("@/app/api/v1/ai/evolution/route"),
  },
  privacidade: {
    tela: "/app/lgpd/requests",
    rota: "lgpd/requests",
    abrir: () => import("@/app/api/v1/lgpd/requests/route"),
  },
  avisos: {
    tela: "/app/ai/cases/avisos",
    rota: "ai/cases/alerta",
    abrir: () => import("@/app/api/v1/ai/cases/alerta/route"),
  },
  setores: {
    tela: "/app/settings/atendimento",
    rota: "settings/routing",
    abrir: () => import("@/app/api/v1/settings/routing/route"),
  },
} satisfies Record<string, Fonte>;
type Nome = keyof typeof fontes;
export const consultaDeAreas = z.strictObject({
  areas: z
    .array(
      z.enum([...(Object.keys(fontes) as Nome[]), "loja_integrada", "nuvemshop", "yampi"] as const),
    )
    .min(1)
    .max(6),
});
const listas: Partial<Record<Nome, string>> = {
  prospeccao: "candidates",
  fila_de_ligacoes: "leads",
  casos: "cases",
  alertas: "items",
  sugestoes: "pending",
  roteadores: "routers",
  habilidades: "installed",
  enderecos: "addresses",
  horarios: "agendas",
  extensoes: "installations",
  tarefas: "planos",
  canais: "channels",
  links: "tipos",
  avisos: "avisos",
};
const objeto = z.record(z.string(), z.unknown());
const estados = new Set([
  "active",
  "inactive",
  "enabled",
  "disabled",
  "pending",
  "draft",
  "open",
  "closed",
  "running",
  "paused",
  "scheduled",
  "published",
  "completed",
  "failed",
  "error",
  "sent",
  "delivered",
  "read",
  "cancelled",
  "canceled",
  "processing",
  "connected",
  "disconnected",
  "ativa",
  "ativo",
  "inativa",
  "inativo",
  "pendente",
  "concluido",
  "confirmada",
  "cancelada",
  "erro",
  "aberta",
  "fechada",
  "pago",
  "paga",
  "pago_parcial",
  "vencido",
  "rascunho",
  "enviado",
  "falhou",
  "ok",
  "success",
  "ready",
  "blocked",
  "revoked",
  "accepted",
  "expired",
  "paused_by_user",
  "waiting",
]);
const total = z.number().int().nonnegative();
export function resumir(area: Nome, conteudo: unknown, meta: unknown) {
  const restrito = resumoRestrito(area, conteudo);
  if (restrito !== null) return restrito;
  if (area === "clinica") {
    const d = z
      .object({
        configured: z.boolean(),
        active: z.boolean(),
        validated_at: z.string().nullable(),
        last_sync_at: z.string().nullable(),
        last_error: z.string().nullable(),
      })
      .parse(conteudo);
    return {
      configurada: d.configured,
      ativa: d.active,
      validada: !!d.validated_at,
      houve_sincronizacao: !!d.last_sync_at,
      falha_registrada: !!d.last_error,
    };
  }
  if (area === "setores") {
    const d = z
      .object({
        destino_do_handoff: z.unknown(),
        esconder_contatos_de_outros_vendedores: z.boolean(),
      })
      .parse(conteudo);
    return {
      tem_destino_humano: d.destino_do_handoff != null,
      restringe_contatos: d.esconder_contatos_de_outros_vendedores,
    };
  }
  if (area === "atividades") return z.object({ total }).parse(conteudo);
  if (area === "desempenho") {
    const d = z
      .object({
        learned: z.object({
          memory_entries: total,
          proposals_applied: total,
          skills_installed: total,
        }),
        fontes_incompletas: z.array(z.unknown()),
      })
      .parse(conteudo);
    return { ...d.learned, fontes_incompletas: d.fontes_incompletas.length };
  }
  const chave = listas[area];
  const linhas = z.array(z.unknown()).parse(chave ? objeto.parse(conteudo)[chave] : conteudo);
  const contagens: Record<string, number> = {};
  function somar(indicador: string) {
    contagens[indicador] = (contagens[indicador] ?? 0) + 1;
  }
  for (const item of linhas) {
    const r = objeto.safeParse(item);
    if (!r.success) continue;
    const d = r.data;
    if (area === "provedores" || area === "credenciais") {
      if (d.is_active === true && !!d.validated_at && !d.validation_error)
        somar("ativas_com_validacao_registrada");
      if (d.validation_error) somar("erro_de_validacao");
    }
    for (const flag of [
      "is_active",
      "enabled",
      "active",
      "ativo",
      "ativa",
      "ligado",
      "is_enabled",
      "published",
      "is_published",
      "is_paused",
    ]) {
      if (typeof d[flag] === "boolean") somar(flag + (d[flag] ? "_sim" : "_nao"));
    }
    for (const campo of ["status", "state", "estado", "estado_da_conexao", "role"]) {
      const v = d[campo];
      if (
        typeof v === "string" &&
        (campo === "role" ? ["admin", "manager", "viewer", "agent"].includes(v) : estados.has(v))
      )
        somar(campo + "_" + v);
    }
  }
  const m = z
    .object({
      total: total.optional(),
      has_more: z.boolean().optional(),
      cursor: z.unknown().optional(),
    })
    .parse(meta ?? {});
  return {
    itens_na_consulta: linhas.length,
    ...(m.total !== undefined ? { total: m.total } : {}),
    ha_mais: m.has_more ?? (m.cursor ? true : null),
    indicadores_da_amostra: contagens,
  };
}
export async function consultarAreas(c: Sessao, pedido: z.infer<typeof consultaDeAreas>) {
  const telas = await telasDaSessao(c);
  const saidas = [];
  for (const area of new Set(consultaDeAreas.parse(pedido).areas)) {
    if (area === "loja_integrada" || area === "nuvemshop" || area === "yampi") {
      const { situacaoDaLoja } = await import("./lojas");
      saidas.push(await situacaoDaLoja(c, area));
      continue;
    }
    const f: Fonte = fontes[area];
    if (!telas.has(f.tela)) {
      saidas.push({ area, estado: "sem_acesso_ou_modulo" });
      continue;
    }
    try {
      const api = await f.abrir();
      const r = await api.GET(
        new NextRequest("http://localhost/api/v1/" + f.rota, {
          headers: { "X-Expected-Organization-Id": c.org, "x-request-id": c.requestId },
        }),
      );
      if (!r.ok) {
        if (
          (r.status === 500 || r.status === 503) &&
          (area === "tokens" || area === "prospeccao")
        ) {
          const { resumoAdministrativo } = await import("./resumo-administrativo");
          const parcial = await resumoAdministrativo(c, area);
          if (parcial) {
            saidas.push(parcial);
            continue;
          }
        }

        if (
          (r.status === 500 || r.status === 503) &&
          (area === "importacoes" || area === "origens" || area === "extensoes")
        ) {
          const { contagensParciais } = await import("./contagens-parciais");
          const parcial = await contagensParciais(c, area);
          if (parcial) {
            saidas.push(parcial);
            continue;
          }
        }
        saidas.push({
          area,
          estado:
            r.status === 403 || r.status === 404 ? "sem_acesso_ou_modulo" : "consulta_indisponivel",
        });
        continue;
      }
      const { data, meta } = objeto.parse(await r.json());
      saidas.push({ area, estado: "consultado", tela: f.tela, ...resumir(area, data, meta) });
    } catch {
      saidas.push({ area, estado: "consulta_indisponivel" });
    }
  }
  return saidas;
}
