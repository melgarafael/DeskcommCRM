/**
 * Configurações → Tags. Onde a organização arruma o vocabulário de etiquetas que
 * os agentes, o Inbox e o funil já escrevem (issue #852, fatia S4).
 *
 * ── Por que esta tela existe ─────────────────────────────────────────────────
 *
 * Até aqui a etiqueta só ENTRAva no vocabulário: cada agente escrevia em `add_tag`
 * o nome que o prompt dele mandasse, e ninguém tinha por onde corrigir. Medido
 * numa instalação real, a operação acumulou as três versões da mesma ideia —
 * "Cliente Novo", "cliente novo" e "novo-cliente" — com o filtro da lista de
 * conversas separando em três grupos a mesma carteira. Não era cosmético: o
 * agente continuava escrevendo a grafia velha porque a regra dele não sabia da
 * nova.
 *
 * ── Por que a tela mostra as regras de agente na MESMA lista ─────────────────
 *
 * É a informação que decide a ação. Uma etiqueta com zero conversas e três
 * regras `add_tag` vai reaparecer amanhã; uma com 200 conversas e zero regras é
 * só arrumação. Sem a coluna, o operador exclui a que "não usa ninguém" e
 * descobre o erro na próxima rodada do agente.
 *
 * ── Por que `manager`, e não `agent` ─────────────────────────────────────────
 *
 * Renomear aqui reescreve o vocabulário de todo mundo da organização, inclusive
 * as regras dos agentes. Mesmo gate do roteamento de filas — configuração, não
 * atendimento.
 */
import { z } from "zod";
import { PaginacaoDeTags } from "./_paginacao";
import { janelaDeTags } from "./_janela";
import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { tagsPageQuerySchema, tagsPageResultSchema } from "@/lib/schemas/tags";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { tagDeContatoNovoDaOrg, tagsDaEquipeDaOrg, tagsInternasDaOrg } from "@/lib/schemas/settings";
import type { LinhaDeVocabulario } from "@/lib/schemas/tags";
import { createClient } from "@/lib/supabase/server";

import { NovaTag } from "./_nova-tag";
import { PainelDeTags } from "./_painel";
import { TagDeContatoNovoForm } from "./_tag-de-contato-novo-form";
import { TagsInternasForm } from "./_tags-internas-form";

export const metadata = { title: "Tags" };
export const dynamic = "force-dynamic";

const queryDaTela = tagsPageQuerySchema.extend({
  tamanho: z.coerce
    .number()
    .refine((v) => [20, 50, 100].includes(v))
    .default(20),
  ordem: z.enum(["asc", "desc"]).default("asc"),
});
export default async function TagsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; busca?: string; tamanho?: string; ordem?: string }>;
}) {
  const query = queryDaTela.safeParse(await searchParams);
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  // ⚠️ SEM ATALHO DE PLATFORM ADMIN, e de propósito. Quem grava é
  // `fn_vocabulario_de_tags_operar`, cujo portão é
  // `fn_role_at_least(p_org, 'manager')` — e `fn_role_at_least` resolve SÓ por
  // `fn_user_role_in_org`, sem ramo de platform admin. Com o atalho aqui, um
  // platform admin que não é manager+ nesta organização via a tela e os três
  // botões, e TODA ação dele voltava 403: controle decorativo, que é pior que
  // controle ausente, porque o 403 na cara lê como "o sistema falhou".
  //
  // A tela e o banco passam a dizer a MESMA coisa. Se um dia o platform admin
  // DEVER operar aqui, o lugar de mudar é o portão da função (e um invariante
  // que prove), nunca só esta linha.
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect("/403");
  }

  // Client da SESSÃO: `fn_vocabulario_de_tags` é `security invoker`, então a
  // organização vem da RLS e do `p_org` da sessão. Ler com o admin client aqui
  // mostraria o vocabulário de qualquer tenant se alguém trocasse o id.
  const supabase = await createClient();
  // A função retorna a ordenação ascendente. Para Z→A, calculamos o corte do
  // fim da lista e invertemos apenas a fatia, sem ordenar só a página atual.
  const contagem = query.success
    ? await supabase.rpc("fn_vocabulario_de_tags_pagina", {
        p_org: activeOrg.orgId,
        p_busca: query.data.busca,
        p_offset: 0,
        p_limit: 1,
      })
    : { data: null, error: { message: "invalid_query" } };
  const primeira = tagsPageResultSchema.safeParse(contagem.data);
  const total = primeira.success ? primeira.data.total : 0;
  const tamanho = query.success ? query.data.tamanho : 20;
  const ordem = query.success ? query.data.ordem : "asc";
  const janela = janelaDeTags(total, query.success ? query.data.page : 1, tamanho, ordem);
  const consulta =
    query.success && !contagem.error && primeira.success && janela.quantidade > 0
      ? await supabase.rpc("fn_vocabulario_de_tags_pagina", {
          p_org: activeOrg.orgId,
          p_busca: query.data.busca,
          p_offset: janela.offset,
          p_limit: janela.quantidade,
        })
      : { data: primeira.success ? { ...primeira.data, items: [] } : null, error: contagem.error };
  const result = tagsPageResultSchema.safeParse(consulta.data);
  const error = contagem.error ?? consulta.error;
  const pageNumber = janela.pagina;
  const search = query.success ? query.data.busca : "";
  const linhas =
    result.success && ordem === "desc"
      ? [...result.data.items].reverse()
      : result.success
        ? result.data.items
        : [];

  // A lista de contato interno (#2353) lê o `settings` da própria organização
  // pela SESSÃO: a policy `orgs_select` isola a linha, e o admin client aqui
  // mostraria o settings de qualquer tenant se alguém trocasse o id.
  const { data: linhaDaOrganizacao } = await supabase
    .from("organizations")
    .select("settings")
    .eq("id", activeOrg.orgId)
    .maybeSingle();
  const tagsInternas = tagsInternasDaOrg(
    (linhaDaOrganizacao as { settings?: unknown } | null)?.settings,
  );
  // #3534: a lista da equipe sai da MESMA leitura de `settings`, com a mesma
  // régua de normalização — só muda a chave lida.
  const tagsDaEquipe = tagsDaEquipeDaOrg(
    (linhaDaOrganizacao as { settings?: unknown } | null)?.settings,
  );
  // Doc 436: a tag da ficha nova sai da MESMA leitura de `settings`.
  const tagDeContatoNovo = tagDeContatoNovoDaOrg(
    (linhaDaOrganizacao as { settings?: unknown } | null)?.settings,
  );

  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto md:p-6">
      <CabecalhoDaSubTela titulo={t("Tags")} idioma={idioma}>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t(
            "As etiquetas que os agentes, o Inbox e o funil usam nesta organização. Renomear ou juntar corrige também as regras de agente que escrevem a etiqueta, na mesma operação.",
          )}
        </p>
      </CabecalhoDaSubTela>

      {/* #5012 (T1): criar a etiqueta com nome e cor antes do primeiro uso. Fica
          FORA do bloco da lista: funciona também com o vocabulário vazio ou com
          a leitura falhando — a escrita tem portão próprio na rota. A lista
          única de sugestões vem do vocabulário que a tela já leu. */}
      <NovaTag idioma={idioma} sugestoes={linhas.map((linha) => linha.tag)} />

      <form method="get" className="flex max-w-xl items-center gap-2">
        <Input
          name="busca"
          aria-label={t("Buscar etiquetas")}
          placeholder={t("Buscar etiquetas")}
          defaultValue={search}
          maxLength={60}
        />
        <input type="hidden" name="tamanho" value={tamanho} />
        <input type="hidden" name="ordem" value={ordem} />
        <Button type="submit">{t("Buscar")}</Button>
      </form>
      {error || !result.success ? (
        // A falha NÃO vira lista vazia: "nenhuma etiqueta" e "não consegui ler"
        // levam o operador a decisões opostas (uma convida a criar tudo de novo).
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm">
          {t("Não foi possível carregar as etiquetas agora. Recarregue a página.")}
        </div>
      ) : (
        <>
          {total === 0 ? (
            <p>{t("Nenhuma etiqueta encontrada.")}</p>
          ) : (
            <PainelDeTags
              key={pageNumber + ":" + search + ":" + ordem + ":" + tamanho}
              tags={linhas as LinhaDeVocabulario[]}
              idioma={idioma}
              paginado
            />
          )}
          {total > 0 && (
            <PaginacaoDeTags
              pagina={pageNumber}
              total={total}
              tamanho={tamanho}
              busca={search}
              ordem={ordem}
            />
          )}
        </>
      )}

      {/* #2353: a lista de contato interno não depende do vocabulário (que pode
          ter falhado acima) — vive em `settings` e é independente dele. */}
      <TagsInternasForm tags={tagsInternas} idioma={idioma} />
      {/* #3534: a lista da EQUIPE, ao lado e não no lugar da interna. Contato
          aqui continua sendo atendido; o que ele não tem é repasse por clima. */}
      <TagsInternasForm tags={tagsDaEquipe} idioma={idioma} variante="equipe" />
      {/* Doc 436: a tag que a ficha NOVA recebe ao nascer. Desligada de fábrica. */}
      <TagDeContatoNovoForm tag={tagDeContatoNovo} idioma={idioma} />
    </div>
  );
}
