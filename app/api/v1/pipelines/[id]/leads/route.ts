/**
 * GET /api/v1/pipelines/[id]/leads?page=&per_page=&owner=&status=&q=&tag=&modo=&overdue=&hoje=&motivo=&categoria=&lead=
 *
 * A página da LISTA do funil (#3172, fatia 1): uma fatia dos negócios do funil,
 * lida do banco com `range`, mais o `meta` que diz qual página é e se há
 * próxima (`page`, `per_page`, `has_more` — sem total).
 *
 * ─── Por que uma rota nova, e não a do quadro ───────────────────────────────
 *
 * `GET /api/v1/pipelines/[id]/board` lê o funil INTEIRO de propósito: o quadro
 * precisa de todas as colunas montadas de uma vez, e é ele que alimenta o pulso
 * de realtime e o filtro em memória da barra. Enfiar paginação lá dentro
 * mudaria o contrato de quem já depende dele (o Kanban, o diálogo de negócio
 * duplicado, o seletor de motivos de perda) sem que nenhum desses precisasse
 * disso. Esta rota nasce AO LADO, com o custo da página em vez do funil.
 *
 * ⚠️ O `range` corta o que VOLTA, não o que o banco AVALIA: sem índice na ordem
 * pedida o Postgres ainda passa a regra de visibilidade em todas as linhas do
 * funil antes de ordenar (medido pelo mantenedor: 3.901 chamadas de
 * `fn_can_view_lead` e ~3,8 s na página 1 de um funil com 3.901 negócios). Quem
 * faz o corte ser de verdade é o índice `idx_crm_leads_org_pipeline_position_id`
 * (migration 0739), sobre as MESMAS colunas que o `select` filtra e ordena.
 *
 * ─── Os filtros da barra (fatia 2) ─────────────────────────────────────────
 *
 * `owner`, `status`, `q`, `tag`/`modo`, `overdue`/`hoje`, `motivo` e `categoria`
 * — os MESMOS valores que a barra escreve na URL do funil — entram na consulta,
 * ANTES da paginação. Filtrar a página depois de lida esconderia os negócios das
 * páginas seguintes: com "Responsável: Ana", a página 1 mostraria só os da Ana
 * que caíram nela. Valor que não se entende é 422, nunca o funil inteiro com
 * cara de filtrado. A regra de cada valor mora em `lib/kanban/filtros-da-lista.ts`.
 *
 * ─── O que esta fatia NÃO faz ──────────────────────────────────────────────
 *
 * Ordenação por cabeçalho, escolha de colunas, seleção em lote e visões salvas
 * (fatia 3). A ordem é a do quadro (`position_in_stage`), a mesma que o
 * operador já vê nas colunas — ordenar por outra coluna sem a tela que a pede
 * seria contrato sem chamador.
 *
 * ─── Isolamento ────────────────────────────────────────────────────────────
 *
 * `organization_id` sai do cookie de sessão validado (`requireRole`), nunca do
 * corpo nem da URL, e é filtrado explicitamente além da RLS. O funil é
 * conferido antes: id de outro tenant devolve 404, não uma lista vazia — "não
 * existe" e "não tem negócio" são respostas diferentes, e a segunda mente.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { fail, ok } from "@/lib/api/wrappers";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { diaDeHojeLocal } from "@/lib/ai/pacing-knobs";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  anexarDadosDoContato,
  type LinhaDoContatoNoQuadro,
} from "@/lib/kanban/dados-do-contato";
import {
  anexarEmpresaDoContato,
  type ContatoComEmpresa,
  type EmpresaDoQuadro,
  type VinculoDaPessoa,
} from "@/lib/kanban/empresa-no-card";
import { empresaNoCardLigada } from "@/lib/kanban/empresa-no-card-ligada";
import { applyFilters } from "@/lib/kanban/filters";
import {
  donoDoFiltro,
  type FiltrosDaLista,
  filtrosDaListaParaQuadro,
  lerFiltrosDaLista,
} from "@/lib/kanban/filtros-da-lista";
import { diasDeRecorte, filtroDeEncerradosAntigos } from "@/lib/kanban/recorte-de-encerrados";
import { camposDoFunil } from "@/lib/leads/campos-do-funil";
import { categoriaDoMotivo } from "@/lib/leads/motivos-de-perda-do-funil";
import { logger } from "@/lib/logger";
import { moduloSemContato, redigirContatoParaModulo } from "@/lib/modulo/redigir-contato";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginadoEmLotes, TAMANHO_DA_PAGINA } from "@/lib/supabase/pagina";
import type { Lead } from "@/lib/types/leads";

export const dynamic = "force-dynamic";

/** O tamanho de página que a tela pede por padrão (issue #3172: 50/100/200). */
export const LEADS_POR_PAGINA = 50;

/** O teto do que a URL pode pedir. Acima disso a página é honesta, não gigante. */
export const LEADS_POR_PAGINA_MAX = 200;

const MAX_LOTES_DA_LISTA = 100;

interface RouteCtx {
  params: Promise<{ id: string }>;
}

/**
 * A página pedida, inteiro ≥ 1 escrito só com dígitos. Ausente ou inválida
 * (`0`, `-3`, `abc`, `2x`) vale 1: responder `meta.page: 3` para uma URL que
 * pediu outra coisa seria a resposta mentir sobre a pergunta.
 */
function paginaPedida(bruto: string | null): number {
  if (bruto === null || !/^\d+$/.test(bruto.trim())) return 1;
  const n = Number(bruto.trim());
  return Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

/**
 * O tamanho da página, entre 1 e `LEADS_POR_PAGINA_MAX`. Inválido ou ausente cai
 * no padrão; acima do teto é o teto, e não um 422 — a tela que pediu 500 quer
 * "o máximo que der", e recusar a lista inteira por causa disso é pior.
 */
function porPaginaPedido(bruto: string | null): number {
  if (bruto === null || !/^\d+$/.test(bruto.trim())) return LEADS_POR_PAGINA;
  const n = Number(bruto.trim());
  if (!Number.isSafeInteger(n) || n < 1) return LEADS_POR_PAGINA;
  return Math.min(n, LEADS_POR_PAGINA_MAX);
}

function resolverStatusEfetivo(
  filtros: FiltrosDaLista,
): { impossivel: true } | { impossivel: false; status?: "open" | "won" | "lost" } {
  let exigido: "open" | "won" | "lost" | undefined = filtros.status;
  if (filtros.overdueOnly) {
    if (exigido && exigido !== "open") return { impossivel: true };
    exigido = "open";
  }
  if (filtros.lostReason || filtros.lostCategory) {
    if (exigido && exigido !== "lost") return { impossivel: true };
    exigido = "lost";
  }
  return { impossivel: false, status: exigido };
}

type LinhaDeContatoDaLista = LinhaDoContatoNoQuadro &
  ContatoComEmpresa & {
    tags: string[] | null;
  };

async function enriquecerLoteParaFiltro(
  supabase: SupabaseClient,
  organizationId: string,
  lote: Lead[],
  opcoes: {
    busca: boolean;
    etiqueta: boolean;
    comEmpresa: boolean;
    porToken: boolean;
  },
): Promise<{ leads: Lead[]; error: string | null }> {
  const normalizados: Lead[] = lote.map((l) =>
    Array.isArray(l.tags) ? l : { ...l, tags: [] },
  );
  if (!opcoes.busca && !opcoes.etiqueta) {
    return { leads: normalizados, error: null };
  }

  const contactIds = [
    ...new Set(normalizados.map((l) => l.contact_id).filter((c): c is string => !!c)),
  ];
  if (contactIds.length === 0) return { leads: normalizados, error: null };

  const contatos = await buscaEmLotes(contactIds, (ids) =>
    supabase
      .from("contacts")
      .select(
        "id, tags, phone_number, email, custom_fields, is_anonymized, avatar_storage_path, name, display_name, person_id, company_id",
      )
      .eq("organization_id", organizationId)
      .in("id", ids),
  );
  if (contatos.error) return { leads: normalizados, error: contatos.error.message };

  const linhasContato = (contatos.data ?? []) as LinhaDeContatoDaLista[];
  let leads = opcoes.busca ? anexarDadosDoContato(normalizados, linhasContato) : normalizados;

  if (opcoes.busca && opcoes.comEmpresa) {
    const vivos = linhasContato.filter((c) => !c.is_anonymized);
    let pessoas = [...new Set(vivos.map((c) => c.person_id).filter((p): p is string => !!p))];
    let falhaEmpresa = false;
    if (opcoes.porToken && pessoas.length > 0) {
      const visiveis = await buscaEmLotes(pessoas, (ids) =>
        supabase
          .from("people")
          .select("id")
          .eq("organization_id", organizationId)
          .in("id", ids),
      );
      if (visiveis.error) {
        logger.warn("[lista] empresa do contato não lida (pessoas)", {
          organizationId,
          erro: visiveis.error.message,
        });
        falhaEmpresa = true;
      } else {
        pessoas = visiveis.data.map((p) => p.id as string);
      }
    }
    if (!falhaEmpresa) {
      const vinculos = await lerPaginadoEmLotes<VinculoDaPessoa>(
        pessoas,
        (ids, inicio, fim, contar) =>
          supabase
            .from("company_people")
            .select(
              "person_id, company_id, is_primary, created_at, id",
              contar ? { count: "exact" } : undefined,
            )
            .eq("organization_id", organizationId)
            .in("person_id", ids)
            .order("created_at", { ascending: true })
            .order("id")
            .range(inicio, fim),
      );
      if (vinculos.erro) {
        logger.warn("[lista] empresa do contato não lida (vínculos)", {
          organizationId,
          erro: vinculos.erro,
        });
      } else {
        const empresaIds = [
          ...new Set(
            [...vivos.map((c) => c.company_id), ...vinculos.linhas.map((v) => v.company_id)].filter(
              (e): e is string => !!e,
            ),
          ),
        ];
        const empresas = await buscaEmLotes(empresaIds, (ids) =>
          supabase
            .from("companies")
            .select("id, trade_name, legal_name")
            .eq("organization_id", organizationId)
            .in("id", ids),
        );
        if (empresas.error) {
          logger.warn("[lista] empresa do contato não lida (empresas)", {
            organizationId,
            erro: empresas.error.message,
          });
        } else {
          leads = anexarEmpresaDoContato(
            leads,
            vivos,
            vinculos.linhas,
            (empresas.data ?? []) as EmpresaDoQuadro[],
          );
        }
      }
    }
  }

  if (opcoes.etiqueta) {
    const tagsPorContato = new Map<string, string[]>();
    for (const row of linhasContato) {
      const tags = row.tags ?? [];
      if (tags.length > 0) tagsPorContato.set(row.id, tags);
    }

    type ConversaComTags = { id: string; contact_id: string; tags: string[] | null };
    const conversas = await lerPaginadoEmLotes<ConversaComTags>(
      contactIds,
      (ids, inicio, fim, contar) =>
        supabase
          .from("conversations")
          .select("id, contact_id, tags", contar ? { count: "exact" } : undefined)
          .eq("organization_id", organizationId)
          .in("contact_id", ids)
          .order("id")
          .range(inicio, fim),
    );
    if (conversas.erro) return { leads, error: conversas.erro };

    const tagsDeConversaPorContato = new Map<string, Set<string>>();
    for (const row of conversas.linhas) {
      for (const tag of row.tags ?? []) {
        const doContato = tagsDeConversaPorContato.get(row.contact_id) ?? new Set<string>();
        doContato.add(tag);
        tagsDeConversaPorContato.set(row.contact_id, doContato);
      }
    }

    leads = leads.map((lead) => {
      if (!lead.contact_id) return lead;
      const contactTags = tagsPorContato.get(lead.contact_id);
      const convTags = tagsDeConversaPorContato.get(lead.contact_id);
      if (!contactTags && (!convTags || convTags.size === 0)) return lead;
      return {
        ...lead,
        ...(contactTags ? { contact_tags: contactTags } : {}),
        ...(convTags && convTags.size > 0 ? { conversation_tags: [...convTags] } : {}),
      };
    });
  }

  return { leads, error: null };
}

export async function GET(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { id: pipelineId } = await ctx.params;

  // `viewer` é o piso: ler a lista do funil é a mesma permissão de abrir o
  // quadro. A ESCRITA continua onde sempre esteve, nas rotas de lead.
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "crm_leads",
    role: "viewer",
    scope: "config:read",
    tokenRole: "admin",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "pipelines.leads", requestId);
  if (teto) return teto;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);
  const orgId = authz.organizationId;

  const params = req.nextUrl.searchParams;
  const pagina = paginaPedida(params.get("page"));
  const porPagina = porPaginaPedido(params.get("per_page"));
  const de = (pagina - 1) * porPagina;

  const lidos = lerFiltrosDaLista(params);
  if (!lidos.ok) {
    return fail("validation_failed", t("Parâmetros inválidos."), 422, {
      requestId,
      details: { [lidos.campo]: ["valor desconhecido"] },
    });
  }
  const filtros = lidos.filtros;

  const supabase = authz.supabase;

  const { data: funil, error: funilErr } = await supabase
    .from("crm_pipelines")
    .select("id, settings")
    .eq("id", pipelineId)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (funilErr) {
    return fail("internal_error", funilErr.message, 500, { requestId });
  }
  if (!funil) {
    return fail("resource_not_found", t("Funil não encontrado."), 404, { requestId });
  }

  const statusResolvido = resolverStatusEfetivo(filtros);
  if (statusResolvido.impossivel) {
    return ok([], {
      requestId,
      meta: { page: pagina, per_page: porPagina, has_more: false },
    });
  }

  const hoje = filtros.hoje ?? diaDeHojeLocal();
  const settings = (funil as { settings?: Record<string, unknown> | null }).settings ?? null;
  const recorteDeEncerrados = filtroDeEncerradosAntigos(
    diasDeRecorte(settings),
    new Date(),
    filtros.lead ?? null,
  );

  // ─── A contagem exata saiu; o `has_more` vem de UMA linha a mais ──────────
  //
  // O `count: "exact"` custava uma SEGUNDA consulta que avaliava o funil
  // inteiro (as mesmas 3.901 chamadas de `fn_can_view_lead` da página — medido
  // pelo mantenedor), e servia só para o `has_more` e para o "página X de Y" da
  // tela. A linha `per_page + 1` responde a MESMA pergunta (`há próxima página?`)
  // com o custo de uma linha, e sem prometer um total que ninguém pediu. O que
  // a tela perde é o "de Y": ela passa a dizer "página X" — um número que ela
  // SABE — em vez de um total que exigia varrer o funil.
  //
  // ⚠️ O `range` É O CONSERTO, e o índice é o que o torna barato. Sem ele esta
  // consulta lê o funil inteiro (o corte de 1.000 linhas do PostgREST vem
  // DEPOIS de o banco filtrar e ordenar tudo, e cada linha passa por
  // `fn_can_view_lead`), que é exatamente o problema que a issue mede — 19 s num
  // funil migrado, até estourar o `statement_timeout` do papel `authenticated`.
  const montarConsulta = (contar = false) => {
    let consulta = supabase
      .from("crm_leads")
      .select("*", contar ? { count: "exact" } : undefined)
      .eq("pipeline_id", pipelineId)
      .eq("organization_id", orgId)
      .neq("status", "archived")
      .eq("contato_pessoal", false);
    if (recorteDeEncerrados) consulta = consulta.or(recorteDeEncerrados);
    // Os filtros da barra (fatia 2): na consulta, para o `range` cortar o que JÁ
    // passou no filtro. "Sem responsável" é sem dono NENHUM — negócio com agente
    // tem dono, a mesma regra do quadro.
    if (statusResolvido.status) consulta = consulta.eq("status", statusResolvido.status);
    if (filtros.owner) {
      const dono = donoDoFiltro(filtros.owner);
      consulta =
        dono === "ninguem"
          ? consulta.is("owner_user_id", null).is("owner_agent_id", null)
          : consulta.eq(dono.coluna, dono.id);
    }
    if (filtros.overdueOnly) consulta = consulta.lt("expected_close_date", hoje);
    if (filtros.lostReason) consulta = consulta.eq("lost_reason", filtros.lostReason);
    if (filtros.lostCategory) consulta = consulta.not("lost_reason", "is", null);
    return consulta
      .order("position_in_stage")
      // O DESEMPATE (`.order("id")`). Sem ele, dois negócios com a MESMA
      // `position_in_stage` — o lote que gravou a mesma posição em N linhas, ou
      // duas etapas que compartilham a posição — saem na ordem que o plano
      // escolher: a página 2 pode repetir um item que já veio na 1 e pular outro.
      // Com o desempate, a mesma URL devolve sempre as mesmas linhas.
      .order("id");
  };

  const temBusca = Boolean(filtros.search);
  const temEtiqueta = Boolean(filtros.tag && filtros.tag.length > 0);
  const precisaDeMemoria = temBusca || temEtiqueta || Boolean(filtros.lostCategory);

  if (!precisaDeMemoria) {
    const { data, error } = await montarConsulta().range(de, de + porPagina);
    if (error) {
      return fail("internal_error", error.message, 500, { requestId });
    }

    const linhas = (data ?? []) as Lead[];
    // A linha extra não vai para a tela: ela existe só para dizer se há próxima.
    const hasMore = linhas.length > porPagina;
    const paginaFinal = hasMore ? linhas.slice(0, porPagina) : linhas;

    return ok(redigirContatoParaModulo(authz, paginaFinal), {
      requestId,
      meta: {
        page: pagina,
        per_page: porPagina,
        // Pelo que VOLTOU, não por uma contagem: `per_page + 1` linhas provam que
        // existe pelo menos mais uma. É a verdade que a tela usa para habilitar o
        // `Próxima`; um total exato custaria a varredura do funil inteiro.
        has_more: hasMore,
      },
    });
  }

  const campos = camposDoFunil(settings);
  const categoriaDo = (motivo: string) => categoriaDoMotivo(motivo, settings);
  const filtroDoQuadro = filtrosDaListaParaQuadro(filtros);
  const semContatoDoModulo = moduloSemContato(authz);
  const buscaComContato = temBusca && !semContatoDoModulo;
  const comEmpresa = buscaComContato ? await empresaNoCardLigada(orgId) : false;
  const porToken = authz.via === "token";

  const janela: Lead[] = [];
  const alvo = de + porPagina + 1;
  let casadosTotal = 0;
  let deslocamento = 0;
  let totalBruto: number | null = null;

  for (let i = 0; i < MAX_LOTES_DA_LISTA; i++) {
    const { data, error, count } = await montarConsulta(i === 0).range(
      deslocamento,
      deslocamento + TAMANHO_DA_PAGINA - 1,
    );
    if (error) {
      return fail("internal_error", error.message, 500, { requestId });
    }
    if (i === 0) totalBruto = count;
    const lote = (data ?? []) as Lead[];
    if (lote.length === 0) break;

    const originais = new Map(lote.map((l) => [l.id, l]));
    const enriquecido = await enriquecerLoteParaFiltro(supabase, orgId, lote, {
      busca: buscaComContato,
      etiqueta: temEtiqueta,
      comEmpresa,
      porToken,
    });
    if (enriquecido.error) {
      return fail("internal_error", enriquecido.error, 500, { requestId });
    }

    const filtrados = applyFilters(enriquecido.leads, filtroDoQuadro, {
      categoriaDo,
      camposDoFunil: campos,
      hoje,
    });
    for (const item of filtrados) {
      if (casadosTotal >= de && janela.length < porPagina + 1) {
        janela.push(originais.get(item.id) ?? item);
      }
      casadosTotal++;
      if (casadosTotal >= alvo) break;
    }

    deslocamento += lote.length;
    if (casadosTotal >= alvo || (totalBruto !== null && deslocamento >= totalBruto)) break;
  }

  const hasMore = janela.length > porPagina;
  const paginaFinal = hasMore ? janela.slice(0, porPagina) : janela;
  return ok(redigirContatoParaModulo(authz, paginaFinal), {
    requestId,
    meta: {
      page: pagina,
      per_page: porPagina,
      has_more: hasMore,
    },
  });
}
