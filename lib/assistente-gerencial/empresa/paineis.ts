import "server-only";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { GATILHO_ETAPA_PARADA } from "@/lib/automation/gatilhos-de-tempo";
import { aparenciaDeSettings } from "@/lib/aparencia/ajustes";
import { hotelariaAtivaNaEmpresa } from "@/lib/schemas/settings";
import {
  CAPACIDADES_DE_MODULO_DE_TABELA,
  MODULO_DA_CAPACIDADE_DA_EMPRESA,
  empresaDesligouModulo,
} from "@/lib/organizacao/capacidades";
import { fontesDaEmpresa } from "@/lib/recursos-opcionais/estado";
import {
  MODULOS_DA_EMPRESA,
  RECURSOS_OPCIONAIS,
  estadoDoRecurso,
} from "@/lib/recursos-opcionais/catalogo";
import { TABELA_DOS_RELATORIOS } from "@/lib/operacao/relatorio-diario";
import { periodoDoAtalho } from "@/lib/relatorios/atalhos-de-periodo";
import { fusoDoRelatorio, janelaDoRelatorio } from "@/lib/relatorios/janela";
import {
  consultarConversasEVendas,
  origens,
  sqlDeLeadsPorOrigem,
} from "@/lib/relatorios/conversas-e-vendas";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { lerPainelDaAssinatura } from "@/lib/cobranca/painel";
import { resumoDoPeriodo } from "./relatorios-da-tela";
import { query } from "@/lib/db";
import { MOEDA_PADRAO } from "@/lib/money";
import type { contextoDaSessao, Sessao } from "./acesso";

// Páginas renderizadas no servidor sem GET próprio. Só retornam projeções fechadas.
export const paineis = {
  perfil_pessoal: "/app/settings/profile",
  assinatura: "/app/settings/billing",
  faturamento_do_mes: "/app/faturamento",
  vendas_do_mes: "/app/vendas",
  modulos_da_empresa: "/app/settings/modulos",
  recursos_opcionais: "/app/settings/recursos",
  configuracao_hotelaria: "/app/settings/hotelaria",
  metas_do_mes: "/app/settings/metas",
  acompanhamentos_por_etapa: "/app/settings/followup-por-etapa",
  identidade: "/app/settings/marca",
  visual: "/app/settings/aparencia",
  materiais: "/app/settings/materiais",
  relatorios_diarios: "/app/operacao/relatorios",
  leitura_meta: "/app/ads/meta",
  leitura_google: "/app/ads/google",
  conta_meta: "/app/settings/meta-ads",
  conversas_e_vendas: "/app/analise/conversas",
  origens_dos_negocios: "/app/analise/leads",
} as const;
export type Painel = keyof typeof paineis;
const administrativos = new Set<Painel>([
  "assinatura",
  "modulos_da_empresa",
  "configuracao_hotelaria",
  "identidade",
  "visual",
  "conta_meta",
]);
const numero = z.number().int().nonnegative();
export function identidade(settings: unknown) {
  const marca = z
    .object({
      branding: z
        .object({
          app_name: z.string().nullish(),
          accent_hex: z.string().nullish(),
          accent_dark_hex: z.string().nullish(),
        })
        .nullish(),
    })
    .parse(settings ?? {}).branding;
  return {
    nome_proprio: !!marca?.app_name,
    cor_propria: !!marca?.accent_hex,
    cor_escura_propria: !!marca?.accent_dark_hex,
  };
}
async function projetar(
  c: Sessao,
  area: Painel,
  ctx: Awaited<ReturnType<typeof contextoDaSessao>>,
  periodo?: { de: string; ate: string },
) {
  const db = await createClient();
  const org = c.org;
  switch (area) {
    case "configuracao_hotelaria":
    case "modulos_da_empresa":
    case "identidade":
    case "visual": {
      const { data, error } = await db
        .from("organizations")
        .select("settings")
        .eq("id", org)
        .single();
      if (error || !data) return null;
      const { settings } = data;
      if (area === "identidade") return identidade(settings);
      if (area === "visual") return { template_proprio: aparenciaDeSettings(settings).template };
      const hotelaria = ctx.modulos.includes("hotelaria")
        ? { disponivel: true, ativa: hotelariaAtivaNaEmpresa(settings) }
        : { disponivel: false };
      if (area === "configuracao_hotelaria") return { hotelaria };
      return {
        hotelaria,
        modulos: CAPACIDADES_DE_MODULO_DE_TABELA.map((capacidade) => ({
          capacidade,
          disponivel: ctx.modulos.includes(MODULO_DA_CAPACIDADE_DA_EMPRESA[capacidade].modulo),
          desligado_pela_empresa: empresaDesligouModulo(settings, capacidade),
          acessivel: ctx.capacidades.includes(capacidade),
        })),
      };
    }
    case "recursos_opcionais": {
      const fontes = await fontesDaEmpresa(createAdminClient(), org);
      return {
        recursos: [
          ...MODULOS_DA_EMPRESA,
          ...RECURSOS_OPCIONAIS.filter((r) => r.nivel === "organizacao"),
        ].map((r) => [r.nome, estadoDoRecurso(r, fontes)]),
      };
    }
    case "leitura_meta":
    case "conta_meta":
    case "leitura_google": {
      // Como a tela, sem buscar token, decifrar conta ou acionar o provedor.
      const { data, error } = await createAdminClient()
        .from("ad_insights_connections")
        .select("default_account_id")
        .eq("organization_id", org)
        .eq("platform", area === "leitura_google" ? "google_ads" : "meta_ads")
        .maybeSingle();
      if (error) return null;
      return {
        conexao_de_leitura_cadastrada: !!data,
        conta_padrao_definida: !!data?.default_account_id,
        validade_externa: "nao_testada",
      };
    }
    case "relatorios_diarios": {
      const { data, error } = await db
        .from(TABELA_DOS_RELATORIOS)
        .select(
          "dia,novas:conteudo->contadores->novas,com_entrada:conteudo->contadores->com_entrada",
        )
        .eq("organization_id", org)
        .order("dia", { ascending: false })
        .limit(7);
      if (error || !data) return null;
      return {
        ultimos: z
          .array(
            z.object({
              dia: z.iso.date(),
              novas: numero.nullable(),
              com_entrada: numero.nullable(),
            }),
          )
          .parse(data),
      };
    }
    case "materiais":
    case "acompanhamentos_por_etapa": {
      const { data, error, count } =
        area === "materiais"
          ? await db
              .from("crm_materiais")
              .select("ativo", { count: "exact" })
              .eq("organization_id", org)
              .order("id")
              .limit(100)
          : await db
              .from("automation_rules")
              .select("ativo:is_active", { count: "exact" })
              .eq("organization_id", org)
              .eq("trigger_event", GATILHO_ETAPA_PARADA)
              .order("id")
              .limit(100);
      if (error || !data || count === null) return null;
      return {
        total: count,
        amostra: data.length,
        ativos_na_amostra: data.filter((x) => x.ativo === true).length,
      };
    }
    case "perfil_pessoal":
      return { idioma: ctx.idioma, segue_idioma_da_empresa: ctx.segue_empresa };
    case "assinatura": {
      const admin = createAdminClient();
      if (!(await moduloLigado(admin, "cobranca"))) return { cobranca_na_instalacao: false };
      const { assinatura, plano } = await lerPainelDaAssinatura(admin, org);
      return {
        cobranca_na_instalacao: true,
        estado: assinatura?.estado ?? null,
        cancela_no_fim: assinatura?.cancela_no_fim ?? null,
        plano_cadastrado: !!plano,
      };
    }
    case "vendas_do_mes":
    case "faturamento_do_mes":
    case "metas_do_mes":
    case "conversas_e_vendas":
    case "origens_dos_negocios": {
      const fuso = fusoDoRelatorio(ctx.fuso);
      const { de, ate } = periodo ?? periodoDoAtalho("mes", new Date(), fuso);
      if (area === "faturamento_do_mes" || area === "vendas_do_mes")
        return resumoDoPeriodo(c, area, de, ate);
      const janela = janelaDoRelatorio(de, ate, fuso);
      if (area === "metas_do_mes") {
        const periodo = de.slice(0, 7) + "-01";
        const { data, error, count } = await db
          .from("crm_metas")
          .select("vendedor_id,pipeline_id", { count: "exact" })
          .eq("organization_id", org)
          .eq("periodo", periodo)
          .limit(100);
        if (error || !data || count === null) return null;
        return {
          periodo,
          total: count,
          amostra: data.length,
          com_funil_na_amostra: data.filter((x) => !!x.pipeline_id).length,
          com_vendedor_na_amostra: data.filter((x) => !!x.vendedor_id).length,
        };
      }
      if (area === "origens_dos_negocios") {
        const [r] = await query<{ totais: unknown }>(sqlDeLeadsPorOrigem, [
          org,
          janela.from,
          janela.to,
          "todas",
          0,
          0,
        ]);
        return {
          de,
          ate,
          fuso,
          por_origem: z.partialRecord(z.enum(origens), numero).parse(r?.totais),
        };
      }
      const moeda = z
        .string()
        .regex(/^[A-Z]{3}$/)
        .parse(ctx.moeda?.trim().toUpperCase() || MOEDA_PADRAO);
      const { linhas, semValor, outraMoeda } = await consultarConversasEVendas(
        org,
        janela,
        "todas",
        moeda,
      );
      const somar = (k: "conversas" | "vendas" | "valor_centavos") =>
        linhas.reduce((n, l) => n + l[k], 0);
      return {
        de,
        ate,
        fuso,
        moeda,
        conversas: somar("conversas"),
        vendas: somar("vendas"),
        valor_centavos: somar("valor_centavos"),
        sem_valor: semValor,
        outra_moeda: outraMoeda,
      };
    }
  }
}
export async function consultarPainel(
  c: Sessao,
  area: Painel,
  ctx: Awaited<ReturnType<typeof contextoDaSessao>>,
  periodo?: { de: string; ate: string },
) {
  const tela = paineis[area];
  if (!ctx.telas.has(tela) || (administrativos.has(area) && ctx.papel !== "admin"))
    return { area, estado: "sem_acesso_ou_modulo" };
  try {
    if (
      periodo &&
      ![
        "faturamento_do_mes",
        "vendas_do_mes",
        "conversas_e_vendas",
        "origens_dos_negocios",
      ].includes(area)
    )
      return { area, estado: "periodo_indisponivel" };
    const dados = await projetar(c, area, ctx, periodo);
    if (dados) return { area, tela, estado: "consultado", ...dados };
  } catch {
    /* Uma fonte indisponível não deve ocultar as outras nem virar zero. */
  }
  return { area, estado: "consulta_indisponivel" };
}
