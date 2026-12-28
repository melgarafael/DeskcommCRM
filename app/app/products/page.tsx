import type { Metadata } from "next";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import {
  FAIXA_ALEM_DO_FIM,
  filtroDaBuscaDoCatalogo,
  intervaloDaPagina,
  paginaDaUrl,
  PRODUTOS_POR_PAGINA,
  queryDaTela,
  ultimaPagina,
} from "@/lib/catalogo/busca-da-tela";
import { apresentacaoDoCatalogoLigada } from "@/lib/catalogo/apresentacao-ligada";
import { comCustoDoCatalogo } from "@/lib/catalogo/custo-do-produto";
import { BUCKET_DAS_FOTOS, fotoPertenceAoProduto } from "@/lib/catalogo/fotos";
import { fonteDoFeedNaTela } from "@/lib/catalogo/fonte-do-feed";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { COLUNAS_DO_PRODUTO, type Produto } from "@/lib/schemas/produtos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { ProdutosClient } from "./_client";
import { FonteDoFeed } from "./_fonte-do-feed";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Produtos" };

/**
 * O CATÁLOGO DA LOJA — onde o preço que a IA responde é cadastrado.
 *
 * ─── Por que esta tela precisa existir ───────────────────────────────────
 *
 * A ferramenta `crm_search_products` já vinha ligada em todo agente novo, e
 * lia uma tabela que ninguém nunca preencheu. O efeito não era silêncio: era o
 * agente respondendo "não tenho nada com esse nome no catálogo" para uma loja
 * com o estoque cheio. Ferramenta que devolve vazio para 100% das lojas é pior
 * que ferramenta ausente — ela mente com autoridade.
 *
 * ─── Quem pode o quê ─────────────────────────────────────────────────────
 *
 * `viewer` VÊ o catálogo: saber quanto custa é informação de operação, e quem
 * atende precisa dela. Cadastrar e alterar preço é `manager`, e a rota cobra de
 * novo — a tela esconder o botão é cortesia, não autorização. O custo só vai
 * ao navegador de quem edita, lido pelo servidor: a sessão não tem SELECT na
 * coluna (migration 9764).
 */
export default async function ProdutosPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireAuth();
  const t = (texto: string) => traduzir(texto, user.idioma);
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  const podeEditar = (user.is_platform_admin && !user.support) || ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;

  // Busca e página moram na URL: o servidor traz só a página pedida, de TODO o
  // catálogo. Antes eram os 500 primeiros, filtrados no navegador — o resto não
  // aparecia nem pela busca (ver `lib/catalogo/busca-da-tela.ts`).
  const parametros = await searchParams;
  const busca = (parametros.busca ?? "").trim();
  const pagina = paginaDaUrl(parametros.pagina);
  const filtro = filtroDaBuscaDoCatalogo(busca);

  const supabase = await createClient();
  const consultaDoCatalogo = (soContar: boolean) => {
    const q = supabase
      .from("catalog_products")
      .select(soContar ? "id" : COLUNAS_DO_PRODUTO, { count: "exact", head: soContar })
      .eq("organization_id", activeOrg.orgId);
    return filtro ? q.or(filtro) : q;
  };

  let produtos: Produto[] = [];
  let total = 0;
  // Termo abaixo do piso (uma letra, só pontuação) NÃO vai ao banco e não lista
  // nada — o mesmo desfecho da rota e da busca de contatos. Ignorar o termo
  // mostraria o catálogo inteiro com a palavra na caixa: ruído que parece resposta.
  if (busca === "" || filtro !== null) {
    const { data, count, error } = await consultaDoCatalogo(false)
      .order("ativo", { ascending: false })
      .order("nome")
      .order("id")
      .range(...intervaloDaPagina(pagina));

    // Página além da última (apagaram o último produto dela, ou o link é antigo):
    // vai para a última que existe, com a mesma busca. Os dois jeitos de o
    // PostgREST dizer isso — 416 quando o início passa do total, e 206 vazio
    // quando começa EXATAMENTE nele — dão no mesmo lugar.
    const alemDoFim = error?.code === FAIXA_ALEM_DO_FIM || (!error && pagina > 1 && (data ?? []).length === 0);
    if (alemDoFim) {
      const agora = error ? (await consultaDoCatalogo(true)).count : count;
      redirect(`/app/products${queryDaTela(busca, ultimaPagina(agora ?? 0))}`);
    }
    // Erro do banco não vira "nenhum produto cadastrado": a tela de erro do app
    // diz que algo falhou, em vez de afirmar que o catálogo está vazio.
    if (error) {
      throw new Error(
        t("Não consegui ler o catálogo: {erro}").replace("{erro}", () => error.message),
      );
    }
    produtos = (data ?? []) as unknown as Produto[];
    if (podeEditar) {
      const comCusto = await comCustoDoCatalogo(activeOrg.orgId, produtos);
      if (!comCusto) throw new Error("Não consegui ler o custo do catálogo.");
      produtos = comCusto;
    }
    total = count ?? produtos.length;
  }

  // O bucket é privado: a tela recebe URL assinada de 1 h, montada aqui. Só
  // caminho que é DO produto (ver `fotoPertenceAoProduto`) — a assinatura é
  // por service role, e a linha é gravável pelo PostgREST.
  const caminhos = produtos.flatMap((p) =>
    (p.fotos ?? []).filter((c) => fotoPertenceAoProduto(c, activeOrg.orgId, p.id)),
  );
  const urlsDasFotos: Record<string, string> = {};
  if (caminhos.length > 0) {
    const { data: assinadas } = await createAdminClient()
      .storage.from(BUCKET_DAS_FOTOS)
      .createSignedUrls(caminhos, 3600);
    for (const a of assinadas ?? []) {
      if (a.path && a.signedUrl) urlsDasFotos[a.path] = a.signedUrl;
    }
  }

  const capacidadeLigada = (await capacidadesDaOrganizacao(supabase, activeOrg.orgId)).includes(
    "capacidade_do_produto",
  );

  // O módulo `catalogo_por_feed` (doc 322, A): desligado, a seção nem existe e a
  // fonte nem é lida. A leitura é pelo cliente da sessão (RLS da organização).
  let fonteDoFeed: ReactNode = null;
  if (await moduloLigado(createAdminClient(), "catalogo_por_feed")) {
    const { data: linha, error: erroDaFonte } = await supabase
      .from("catalog_feed_sources")
      .select("url,formato,ultima_leitura_em,ultimo_resumo,falhas_seguidas,ultimo_erro")
      .eq("organization_id", activeOrg.orgId)
      .maybeSingle();
    if (erroDaFonte) {
      throw new Error(
        t("Não consegui ler a fonte do catálogo: {erro}").replace(
          "{erro}",
          () => erroDaFonte.message,
        ),
      );
    }
    // A URL inteira (que pode levar token) só para quem pode editar (`manager`+).
    const fonte = linha
      ? fonteDoFeedNaTela(linha, {
          podeVerUrl: podeEditar,
          formatarData: (iso) => new Date(iso).toLocaleString(tagDeIdioma(user.idioma)),
        })
      : null;
    fonteDoFeed = <FonteDoFeed fonte={fonte} podeEditar={podeEditar} />;
  }

  return (
    <ProdutosClient
      inicial={produtos}
      total={total}
      pagina={pagina}
      porPagina={PRODUTOS_POR_PAGINA}
      buscaInicial={busca}
      urlsDasFotos={urlsDasFotos}
      podeEditar={podeEditar}
      capacidadeLigada={capacidadeLigada}
      apresentacaoLigada={await apresentacaoDoCatalogoLigada(createAdminClient(), activeOrg.orgId)}
      fonteDoFeed={fonteDoFeed}
      textos={{
        titulo: t("Produtos"),
        subtitulo: t(
          "O catálogo da loja. É daqui que o atendente de IA tira o preço quando alguém pergunta.",
        ),
        vazio: t("Nenhum produto cadastrado ainda"),
        vazioDica: t(
          "Enquanto o catálogo estiver vazio, o atendente responde que não encontrou o produto — mesmo que a loja tenha.",
        ),
      }}
    />
  );
}
