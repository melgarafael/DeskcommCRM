import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/products/feed — a revenda publica o estoque, o catálogo acompanha.
 *
 * ─── O que esta rota é ──────────────────────────────────────────────────────
 *
 * A INTERFACE da fonte de catálogo (issue #3587, fatia 2). Ela recebe o feed de
 * três jeitos, e essa é a diferença entre conferir e sincronizar:
 *
 *  - `url`  — o endereço que a revenda publica. A rota busca, planeja e (se
 *             `dry_run: false`) aplica. É também o que o cron `catalog-feed-sync`
 *             passa a rodar sozinho: a fonte fica gravada em
 *             `catalog_feed_sources`, uma por organização.
 *  - `conteudo` — o texto do feed, colado ou vindo de um teste da integração.
 *  - `itens`    — a lista já parseada, para quem integra pelo ERP.
 *
 * `dry_run` é o PADRÃO (`true`), porque a operação mexe no preço que o agente de
 * IA responde ao cliente: quem chama vê o plano ANTES, e só quem manda
 * `dry_run: false` escreve. No `dry_run` não há INSERT, UPDATE nem DELETE — nem
 * da fonte.
 *
 * ─── O que NUNCA acontece aqui ──────────────────────────────────────────────
 *
 * Nada é APAGADO. O item que saiu do feed vira `ativo = false` (ver
 * `lib/catalogo/feed-aplicacao.ts`): histórico de conversa e proposta apontam
 * para a linha do produto, e apagar deixaria a proposta apontando para o nada.
 *
 * ─── A organização vem do COOKIE ────────────────────────────────────────────
 *
 * `requireRole("manager")` resolve a organização ativa do cookie validado
 * contra o membership — nunca do corpo. Um `organization_id` no corpo é
 * descartado pelo schema (zod), e é assim que tem de ser: aceitar o do corpo
 * seria escrever no catálogo de outra loja com o papel de `manager` da própria.
 *
 * `manager` e não `viewer` porque isto é preço de venda: papel de leitura não
 * altera catálogo (a mesma régua de `POST /api/v1/products` e da planilha).
 *
 * ─── Módulo opcional (doc 322, A) ───────────────────────────────────────────
 *
 * Desligado `catalogo_por_feed` (o padrão), a rota responde 404 antes de
 * qualquer leitura ou busca de URL, como as rotas dos outros módulos.
 *
 * A chave é perguntada DUAS vezes: a primeira sem empresa, que é o TETO da
 * instalação (é a que responde antes do `requireRole`); a segunda com a
 * organização que o COOKIE resolveu, lida de `organization_modules` (#4871). O
 * cron que consome esta fonte (`catalog-feed-sync`) já decide por empresa desde
 * o #4969 — sem a segunda pergunta aqui, a empresa que desligou o módulo
 * continuaria publicando pela tela o que o trabalho de fundo passou a recusar.
 * Empresa sem linha herda a instalação; leitura ilegível fecha, o mesmo lado de
 * `modulosLigados`.
 */
import { randomUUID } from "node:crypto";
import { after, type NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import {
  FORMATOS_DO_FEED,
  type FormatoDoFeed,
  lerFeed,
  planejarRodada,
  type PlanoDaRodada,
  resumoDoPlano,
} from "@/lib/catalogo/feed";
import { aplicarPlano, type BancoDoFeed, type CamposDoUpdate, type LinhaDoProduto } from "@/lib/catalogo/feed-aplicacao";
import { buscarFeedDaUrl } from "@/lib/catalogo/feed-remoto";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { lerProdutosDoFeed } from "@/lib/catalogo/produtos-do-feed";
import { REF_DO_AVISO } from "@/lib/catalogo/fonte-do-feed";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

/**
 * Acima disto (ex.: catálogo inicial de 4.000 itens com foto), a rodada pela URL
 * SALVA aplica no `after()` para não estourar o timeout da requisição. Só a
 * fonte salva: é nela que o desfecho fica gravado (`ultimo_resumo`) e é ela que
 * o cron retoma se o contêiner cair no meio. `itens`, `conteudo` e
 * `salvar_fonte: false` seguem síncronos — o contrato da /api/v1 de devolver o
 * desfecho por item na resposta.
 */
export const LIMITE_SINCRONO = 100;

/** O teto de itens de UMA rodada — declarado no PR e coberto pelo schema. */
export const MAXIMO_DE_ITENS = 5_000;

type RevisaoDaFonte = { id: string; updated_at: string };

/**
 * Campo do produto → chave do item no feed. Explicitamente listado (e não
 * derivado de `CAMPOS_DO_FEED`) porque o schema é a fronteira: campo novo no
 * domínio não deve entrar na API sem alguém decidir que entra.
 */
const mapeamentoSchema = z
  .object({
    id_externo: z.string().trim().min(1).max(80),
    nome: z.string().trim().min(1).max(80),
    preco: z.string().trim().min(1).max(80),
    descricao: z.string().trim().min(1).max(80),
    fotos: z.string().trim().min(1).max(80),
    quantidade: z.string().trim().min(1).max(80),
  })
  .partial();

const corpoSchema = z
  .object({
    // Olhar antes de escrever é o padrão: a rodada mexe no preço que o agente
    // responde ao cliente.
    dry_run: z.boolean().default(true),
    formato: z.enum(FORMATOS_DO_FEED).default("json"),
    url: z.string().trim().url().max(2000).optional(),
    conteudo: z.string().min(1).max(8 * 1024 * 1024).optional(),
    itens: z.array(z.record(z.string(), z.unknown())).min(1).max(MAXIMO_DE_ITENS).optional(),
    mapeamento: mapeamentoSchema.optional(),
    /** `false` mantém a fonte fora do cron (rodada avulsa pela URL). */
    salvar_fonte: z.boolean().optional(),
  })
  .refine(
    (corpo) => [corpo.url, corpo.conteudo, corpo.itens].filter((v) => v !== undefined).length === 1,
    { message: "Envie `url`, `conteudo` ou `itens` — e só um deles." },
  );

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const admin = createAdminClient();

  // ─── O TETO: a INSTALAÇÃO, antes de qualquer leitura ──────────────────────
  // Desligada, a rota responde 404 antes até de saber de quem é a requisição —
  // a mesma ordem do cron (`sincronizarFontes`), e o motivo de `requireRole` não
  // ser chamado aqui: quem não tem o módulo no servidor não recebe nem 401.
  if (!(await moduloLigado(admin, "catalogo_por_feed"))) {
    return fail("not_found", "Not found", 404, { requestId });
  }

  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("manager", { requestId, resource: "catalog_products" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  // ─── A EMPRESA: a linha dela em `organization_modules` (#4871) ────────────
  // A instalação é o teto; a empresa pode desligar o que o servidor oferece. Sem
  // esta pergunta, a empresa que desligou o Catálogo por feed continuava
  // publicando e gravando preço por aqui — e o cron, que já recebe a empresa
  // (#4969), recusava a mesma fonte. Aqui é o MESMO 404 dos outros módulos e o
  // da instalação desligada: nada de código novo, e nada lido nem buscado antes
  // disto. Empresa sem linha herda a instalação; leitura ilegível fecha.
  if (!(await moduloLigado(admin, "catalogo_por_feed", orgId))) {
    return fail("not_found", "Not found", 404, { requestId });
  }

  const parsed = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  const corpo = parsed.data;
  const formato: FormatoDoFeed = corpo.formato;

  // ─── O TEXTO do feed ──────────────────────────────────────────────────────
  let registros: Record<string, unknown>[];
  /** O formato que o TEXTO tinha — lista inline não vem de feed nenhum. */
  let formatoLido: FormatoDoFeed | undefined;
  if (corpo.itens) {
    registros = corpo.itens;
  } else {
    let conteudo = corpo.conteudo;
    if (corpo.url) {
      const remoto = await buscarFeedDaUrl(corpo.url);
      if (!remoto.ok) {
        // 422 e não 500: quem lê é quem integrou, e o endereço é dele.
        return fail("validation_failed", remoto.motivo, 422, { requestId, details: { url: [remoto.motivo] } });
      }
      conteudo = remoto.texto;
    }
    const leitura = lerFeed(conteudo!, formato);
    if (!leitura.ok) {
      return fail("validation_failed", leitura.motivo, 422, { requestId, details: { feed: [leitura.motivo] } });
    }
    registros = leitura.registros;
    formatoLido = leitura.formato;
  }

  const supabase = await createClient();

  const leitura = await lerProdutosDoFeed(supabase, orgId);
  if (!leitura.ok) {
    return fail("internal_error", t("Erro ao ler o catálogo."), 500, { requestId });
  }

  const moeda = await moedaDaOrganizacao(supabase, orgId);

  const plano: PlanoDaRodada = planejarRodada(registros, {
    existentes: leitura.produtos,
    mapeamento: corpo.mapeamento,
    t,
    formato: formatoLido,
    moeda,
  });
  const resumo = resumoDoPlano(plano);

  if (corpo.dry_run) {
    return ok(
      {
        aplicado: false,
        formato,
        resumo,
        plano: {
          criar: plano.criar.map((item) => ({ id_externo: item.id_externo, nome: item.nome, preco_cents: item.preco_cents })),
          atualizar: plano.atualizar.map((item) => ({ id_externo: item.id_externo, mudou: item.mudou })),
          desativar: plano.desativar.map((item) => ({ id_externo: item.id_externo, nome: item.nome })),
          inalterados: plano.inalterados,
          errosPorItem: plano.errosPorItem,
        },
        recusa: plano.recusa,
      },
      { requestId },
    );
  }

  // A mesma trava do cron: a rodada recusada não aplica nada, nem pela tela.
  if (plano.recusa) {
    return fail("validation_failed", plano.recusa, 422, { requestId, details: { feed: [plano.recusa] } });
  }

  const origem = corpo.url ? "url" : corpo.itens ? "itens" : "conteudo";

  /**
   * O banco da aplicação. Cada método devolve `null` quando deu certo: o
   * desfecho é por ITEM, e um produto que o banco recusou (código repetido numa
   * linha manual, por exemplo) não pode abortar a rodada dos outros.
   */
  const criarBanco = (db: typeof supabase | typeof admin): BancoDoFeed => ({
    criar: async (linha: LinhaDoProduto) => {
      const { error } = await db.from("catalog_products").insert(linha);
      return error ? error.message : null;
    },
    atualizar: async (id: string, campos: CamposDoUpdate) => {
      const { error } = await db
        .from("catalog_products")
        .update(campos)
        .eq("id", id)
        .eq("organization_id", orgId);
      return error ? error.message : null;
    },
    desativar: async (ids: readonly string[]) => {
      // UPDATE, nunca DELETE: a linha continua para o histórico e a proposta.
      const { error } = await db
        .from("catalog_products")
        .update({ ativo: false })
        .in("id", [...ids])
        .eq("organization_id", orgId);
      return error ? error.message : null;
    },
  });

  const dadosDaRodada = (resumoFinal: Record<string, unknown>) => ({
    ultima_leitura_em: new Date().toISOString(),
    ultimo_resumo: resumoFinal,
    falhas_seguidas: 0,
    ultimo_erro: null,
  });

  const resolverAvisoDaFonte = async (fonte: RevisaoDaFonte): Promise<void> => {
    // A scheduled sync can open a newer warning while this import is running.
    await admin
      .from("agent_inbox_items")
      .update({ status: "resolved", resolved_at: new Date().toISOString() })
      .eq("organization_id", orgId)
      .eq("ref_kind", REF_DO_AVISO)
      .eq("ref_id", fonte.id)
      .eq("status", "open")
      .lte("created_at", fonte.updated_at);
  };

  const registrarFonte = async (resumoFinal: Record<string, unknown> | null): Promise<RevisaoDaFonte | false | null> => {
    if (!corpo.url || corpo.salvar_fonte === false) return null;
    const { data, error } = await supabase.from("catalog_feed_sources").upsert(
      {
        organization_id: orgId,
        url: corpo.url,
        formato,
        mapeamento: corpo.mapeamento ?? {},
        ativo: true,
        // Keep the previous outcome until a background import finishes.
        ...(resumoFinal ? dadosDaRodada(resumoFinal) : {}),
      },
      { onConflict: "organization_id" },
    ).select("id, updated_at").single();
    if (error || !data) return false;
    if (resumoFinal) await resolverAvisoDaFonte(data);
    return data;
  };

  // Lote grande (ex.: 4.000+ produtos com download de fotos) excede o timeout do
  // navegador/proxy se rodar síncrono: grava a fonte e aplica no `after()`, como
  // a entrada de canal (`app/api/v1/webhooks/_entrada-do-canal.ts`) — o
  // encerramento gracioso espera o pendente, e o que um SIGKILL cortar o cron
  // `catalog-feed-sync` retoma pela fonte salva. Se a fonte não gravou, não há
  // onde o desfecho ficar: segue síncrono.
  const grande = plano.criar.length + plano.atualizar.length > LIMITE_SINCRONO;
  const fonteSalvaAntes = grande ? await registrarFonte(null) : null;
  if (fonteSalvaAntes) {
    // The database advances updated_at on both settings changes and cron results.
    const revisao = { organization_id: orgId, id: fonteSalvaAntes.id, updated_at: fonteSalvaAntes.updated_at, ativo: true };
    after(async () => {
      try {
        const { data: fonteAtual, error: erroDaFonte } = await admin
          .from("catalog_feed_sources")
          .select("id")
          .match(revisao)
          .maybeSingle();
        if (erroDaFonte) throw new Error(erroDaFonte.message);
        if (!fonteAtual) return;

        const resultado = await aplicarPlano(criarBanco(admin), plano, {
          orgId,
          moeda,
          t,
          requestId,
        });
        const resumoDaAplicacao = {
          ...resumo,
          criados: resultado.criados.length,
          atualizados: resultado.atualizados.length,
          desativados: resultado.desativados.length,
          falhas: resultado.falhas.length,
        };
        // The source may have changed during the product writes. Save only the
        // result, and only if the database still has the original revision.
        const { data: fonteAtualizada, error: erroDoResumo } = await admin
          .from("catalog_feed_sources")
          .update(dadosDaRodada(resumoDaAplicacao))
          .match(revisao)
          .select("id")
          .maybeSingle();
        if (erroDoResumo) {
          logger.warn("[products/feed] could not store background sync result", {
            organization_id: orgId,
            request_id: requestId,
          });
        }
        if (fonteAtualizada) await resolverAvisoDaFonte(fonteSalvaAntes);
        await audit({
          organizationId: orgId,
          actorUserId: authz.user.id,
          action: "catalog_products.synced_from_feed",
          resourceType: "catalog_products",
          requestId,
          metadata: { origem, em_andamento: true, ...resumoDaAplicacao },
        });
      } catch (erro) {
        const detalhe = erro instanceof Error ? erro.message : String(erro);
        logger.error("[products/feed] sincronização em segundo plano falhou", {
          organization_id: orgId,
          request_id: requestId,
          erro: detalhe.slice(0, 300),
        });
        // A tela de Produtos mostra o motivo; o cron retoma a fonte na próxima batida.
        await admin
          .from("catalog_feed_sources")
          .update({ ultimo_erro: detalhe.slice(0, 300) })
          .match(revisao);
      }
    });

    return ok(
      {
        aplicado: false,
        em_andamento: true,
        formato,
        resumo,
        fonte_salva: true,
      },
      { requestId },
    );
  }

  const resultado = await aplicarPlano(criarBanco(supabase), plano, {
    orgId,
    moeda,
    t,
    requestId,
  });

  const resumoDaAplicacao = {
    ...resumo,
    criados: resultado.criados.length,
    atualizados: resultado.atualizados.length,
    desativados: resultado.desativados.length,
    falhas: resultado.falhas.length,
  };

  // ─── A fonte fica gravada para o cron ─────────────────────────────────────
  // Só quando a rodada APLICOU e só quando veio por URL: um `dry_run` que
  // gravasse a fonte deixaria o cron sincronizando o que ninguém conferiu.
  const fonteSalva = await registrarFonte(resumoDaAplicacao);

  await audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "catalog_products.synced_from_feed",
    resourceType: "catalog_products",
    requestId,
    metadata: { origem, ...resumoDaAplicacao },
  });

  return ok(
    {
      aplicado: true,
      formato,
      resumo: resumoDaAplicacao,
      fonte_salva: fonteSalva === null ? null : Boolean(fonteSalva),
      itens: {
        criados: resultado.criados,
        atualizados: resultado.atualizados,
        desativados: resultado.desativados,
        inalterados: plano.inalterados,
        erros: [...plano.errosPorItem, ...resultado.falhas],
      },
    },
    { requestId },
  );
}
