import "server-only";
import { custoDoAssistente } from "../custo";
import { compararVersoes } from "./versao-do-agente";
import { buscarFunilAtivo } from "./preparar-plano";
import {
  carregarFunilDaOrganizacao,
  JANELA_PADRAO_DO_FUNIL_MS,
} from "@/lib/metrics/funil-da-organizacao";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { TETO_DO_RELATORIO_POR_MINUTO } from "@/lib/mcp/tools/relatorios";
import { requireRole } from "@/lib/auth/require-role";
import { isConfigured as lojaConfigurada } from "@/lib/nuvemshop/config";
import { NextRequest } from "next/server";
import { z } from "zod";
import { GET as contatosNovos } from "@/app/api/v1/metrics/contatos-novos/route";
import { janelaDoDesempenho } from "@/lib/metrics/periodo-do-desempenho";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import { acesso, Impedimento, type ContextoPlano } from "./preparar-plano";
import { setoresDaEmpresa } from "./setor-da-equipe";
import type { leituraDeGestao } from "./gestao-da-empresa-schema";
import { createAdminClient } from "@/lib/supabase/admin";

import { consultarMetas } from "./meta-mensal";
import { indicadoresDoOperador } from "./indicadores-do-operador";
import { consultarEquipe, consultarPrivacidade } from "./equipe-e-privacidade";

export const nomesDaGestao = {
  consumo_assistente: "Provedores",
  metas: "Desempenho",
  modulos: "Módulos desta empresa",
  conversao: "Desempenho",
  versoes_agente: "Agentes",
  contagem_de_negocios: "Abrir funil",
  previsao: "Abrir funil",
  risco: "Radar",
  equipe: "Equipe",
  privacidade: "Solicitações LGPD",
  setores: "Equipe",
  contatos_novos: "Desempenho",
  loja_nuvemshop: "Nuvemshop",
  recursos_opcionais: "Recursos opcionais",
} satisfies Record<z.infer<typeof leituraDeGestao>["area"], string>;

const telas = {
  consumo_assistente: "/app/ai/providers",
  metas: "/app/metrics",
  modulos: "/app/settings/modulos",
  conversao: "/app/metrics",
  versoes_agente: "/app/ai/agents",
  contagem_de_negocios: "/app/kanban",
  previsao: "/app/kanban",
  risco: "/app/radar",
  equipe: "/app/team",
  privacidade: "/app/lgpd/requests",
  contatos_novos: "/app/metrics",
  loja_nuvemshop: "/app/integrations/nuvemshop",
  setores: "/app/team",
  recursos_opcionais: "/app/settings/recursos",
} as const;
const resumo = z.object({
  total: z.number(),
  com_anuncio: z.number(),
  sem_anuncio: z.number(),
  anuncios: z.array(
    z.object({ titulo: z.string().nullable(), ad_id: z.string().nullable(), total: z.number() }),
  ),
});
export async function consultarGestao(
  c: ContextoPlano,
  p: z.infer<typeof leituraDeGestao>,
  visiveis: readonly string[],
) {
  const tela = telas[p.area];
  if (!visiveis.includes(tela)) throw new Impedimento("Sem permissão para esta operação.");
  if (p.area === "consumo_assistente") {
    const auth = await requireRole("manager", { requestId: c.requestId, resource: "ai_providers" });
    if (!auth.ok || auth.org.orgId !== c.org || auth.user.id !== c.usuario)
      throw new Impedimento("Sem permissão para esta operação.");
    // Mesma janela e fonte de Provedores. Uma parcela conhecida não é o total.
    const custo = await custoDoAssistente(c.org);
    if (!custo) throw new Impedimento("Não foi possível consultar o custo.");
    const { chamadas, sem_preco, custo_cents } = custo;
    return {
      tela,
      periodo_dias: 30,
      chamadas,
      sem_preco,
      custo_conhecido_usd: custo_cents === null ? null : custo_cents / 100,
      estado: !chamadas
        ? "sem_chamadas"
        : custo_cents === null || sem_preco === chamadas
          ? "preco_indisponivel"
          : sem_preco
            ? "preco_parcial"
            : "preco_completo",
      escopo:
        "Assistente da empresa, incluindo os editores. Valores equivalentes de API, não a fatura da assinatura.",
    };
  }
  if (p.area === "versoes_agente")
    return { tela, ...(await compararVersoes(c, p.agente, p.numero)) };
  if (p.area === "previsao" || p.area === "contagem_de_negocios" || p.area === "risco")
    return { tela, ...(await indicadoresDoOperador(c, p)) };
  if (p.area === "equipe") return { tela, ...(await consultarEquipe(c, p.nome)) };
  if (p.area === "privacidade")
    return { tela, ...(await consultarPrivacidade(c, p.pessoa, visiveis)) };
  if (p.area === "loja_nuvemshop") {
    const a = await requireRole("admin", {
      requestId: c.requestId,
      resource: "tenant_integrations",
    });
    if (!a.ok || a.org.orgId !== c.org || a.user.id !== c.usuario)
      throw new Impedimento("Sem permissão para esta operação.");
    if (!lojaConfigurada()) return { tela, estado: "indisponivel_na_instalacao" };
    const { data } = await createAdminClient()
      .from("tenant_integrations")
      .select("status,last_sync_at")
      .eq("organization_id", c.org)
      .eq("provider", "nuvemshop")
      .maybeSingle()
      .throwOnError();
    return {
      tela,
      estado: data?.status ?? "sem_conexao",
      ultima_sincronizacao: data?.last_sync_at ?? null,
    };
  }
  if (p.area === "setores") {
    const rows = await setoresDaEmpresa(c, { nome: p.nome });
    return {
      tela,
      setores: rows.slice(0, 20).map((s) => ({ nome: s.name, descricao: s.description })),
      parcial: rows.length > 20,
    };
  }
  if (p.area === "modulos") {
    const auth = await requireRole("admin", { requestId: c.requestId });
    if (!auth.ok || auth.org.orgId !== c.org || auth.user.id !== c.usuario)
      throw new Impedimento("Sem permissão para esta operação.");
    const { modulosLigados } = await import("@/lib/instalacao/modulos");
    const {
      CAPACIDADES_DE_MODULO_DE_TABELA,
      MODULO_DA_CAPACIDADE_DA_EMPRESA,
      empresaDesligouModulo,
    } = await import("@/lib/organizacao/capacidades");
    const { hotelariaAtivaNaEmpresa } = await import("@/lib/schemas/settings");
    const db = createAdminClient();
    const [instalados, empresa] = await Promise.all([
      modulosLigados(db, c.org),
      db.from("organizations").select("settings").eq("id", c.org).single().throwOnError(),
    ]);
    const opcoes = CAPACIDADES_DE_MODULO_DE_TABELA.map((capacidade) => ({
      nome: { honorarios: "Honorários", servicos: "Serviços", comandas: "Comandas" }[capacidade],
      disponivel: instalados.includes(MODULO_DA_CAPACIDADE_DA_EMPRESA[capacidade].modulo),
      ativa: !empresaDesligouModulo(empresa.data.settings, capacidade),
    }));
    opcoes.push({
      nome: "Hotelaria",
      disponivel: instalados.includes("hotelaria"),
      ativa: hotelariaAtivaNaEmpresa(empresa.data.settings),
    });
    const normal = (s: string) =>
      s
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
    const modulos = opcoes.filter((m) => !p.busca || normal(m.nome).includes(normal(p.busca)));
    return {
      tela,
      modulos: modulos.map((m) => ({
        nome: m.nome,
        estado: !m.disponivel
          ? "indisponivel_ou_nao_lido"
          : m.ativa
            ? "ligado"
            : "desligado_na_empresa",
      })),
      alcance:
        "Somente os módulos desta tela. Ausência ou falha de leitura não comprova desinstalação.",
    };
  }
  if (p.area === "recursos_opcionais") {
    await acesso(c, "recursos_opcionais");
    const { MODULOS_DA_EMPRESA, RECURSOS_OPCIONAIS, estadoDoRecurso } =
      await import("@/lib/recursos-opcionais/catalogo");
    const { fontesDaEmpresa } = await import("@/lib/recursos-opcionais/estado");
    const normal = (s: string) =>
      s
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
    const termo = normal(p.busca);
    const recursos = [
      ...MODULOS_DA_EMPRESA,
      ...RECURSOS_OPCIONAIS.filter((r) => r.nivel === "organizacao" || r.nivel === "agente"),
    ].filter((r) => normal(r.nome).includes(termo) || normal(r.id).includes(termo));
    const fontes = await fontesDaEmpresa(createAdminClient(), c.org);
    return {
      tela,
      recursos: recursos.slice(0, 20).map((r) => ({
        nome: r.nome,
        funcao: r.oQueFaz,
        nivel: r.nivel,
        estado:
          r.modulo && fontes.modulos === null
            ? "nao_lido"
            : r.modulo && !fontes.modulos?.includes(r.modulo)
              ? "indisponivel"
              : estadoDoRecurso(r, fontes),
        quem_decide: r.quemDecide,
      })),
      parcial: recursos.length > 20,
    };
  }
  await acesso(c, "metrics");
  const { data } = await c.db
    .from("organizations")
    .select("timezone")
    .eq("id", c.org)
    .single()
    .throwOnError();
  const fuso = fusoUtilizavel(data.timezone);
  if (p.area === "metas") return { tela, ...(await consultarMetas(c, p, fuso, visiveis)) };
  if (p.area === "conversao") {
    if (!visiveis.includes("/app/kanban"))
      throw new Impedimento("Sem permissão para esta operação.");
    await acesso(c, "crm_leads");
    const agora = Date.now();
    const periodo =
      p.de === null && p.ate === null
        ? {
            janela: {
              from: new Date(agora - JANELA_PADRAO_DO_FUNIL_MS).toISOString(),
              to: new Date(agora).toISOString(),
            },
          }
        : janelaDoDesempenho({ de: p.de ?? "", ate: p.ate ?? "" }, fuso);
    if (!("janela" in periodo)) throw new Impedimento("Informe um período válido de até 90 dias.");
    const funil = p.funil ? await buscarFunilAtivo(c, p.funil) : null;
    const limite = await checkRateLimit(
      "mcp:tool:crm_get_funnel_report:" + c.org,
      TETO_DO_RELATORIO_POR_MINUTO,
      60,
    );
    if (!limite.allowed) throw new Impedimento("Aguarde um minuto para consultar outro relatório.");
    const janela = periodo.janela;
    const r = await carregarFunilDaOrganizacao(c.db, {
      organizationId: c.org,
      de: janela.from,
      ate: janela.to,
      ...(funil && { pipelineId: funil.id }),
    });
    if (!r.ok) throw new Impedimento("Não foi possível conferir o relatório do funil.");
    const { criados, ganhos, truncado } = r.criadosNaJanela;
    const etapas = r.relatorio.conversao.etapas;
    return {
      tela,
      janela,
      fuso,
      funil: funil?.name ?? null,
      base: "Negócios criados no período que estão ganhos hoje. Os abertos ainda podem converter.",
      parcial: truncado,
      criados: truncado ? null : criados,
      ganhos: truncado ? null : ganhos,
      taxa: truncado || !criados ? null : ganhos / criados,
      etapas_parciais: r.relatorio.truncado || etapas.length > 30,
      etapas: r.relatorio.truncado
        ? []
        : etapas.slice(0, 30).map((x) => ({
            funil: x.funil,
            etapa: x.etapa.nome,
            proxima: x.proxima?.nome,
            entraram: x.entraram,
            passaram: x.passaram,
            taxa: x.taxa,
          })),
    };
  }
  const j = janelaDoDesempenho(p, fuso);
  if (!("janela" in j)) throw new Impedimento("Informe um período válido de até 90 dias.");
  const url = new URL("http://localhost/api/v1/metrics/contatos-novos");
  url.search = new URLSearchParams({ from: j.janela.from, to: j.janela.to }).toString();
  const res = await contatosNovos(new NextRequest(url));
  if (!res.ok)
    throw new Impedimento(
      res.status === 422
        ? "Escolha um período menor para medir todos os contatos."
        : "O relatório de contatos novos está indisponível.",
    );
  const resultado = resumo.parse((await res.json()).data);
  return {
    tela,
    de: p.de,
    ate: p.ate,
    fuso,
    janela: j.janela,
    origem: "Ficha criada no período. Anúncio atribuído pelo primeiro toque registrado.",
    ...resultado,
    anuncios: resultado.anuncios.slice(0, 20),
    anuncios_omitidos: Math.max(0, resultado.anuncios.length - 20),
  };
}
