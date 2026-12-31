import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { traduzir } from "@/lib/i18n/dicionario";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { query } from "@/lib/db";
import { logger } from "@/lib/logger";
import { periodoDoAtalho } from "@/lib/relatorios/atalhos-de-periodo";
import { origens as chaves, sqlDeLeadsPorOrigem, type Origem } from "@/lib/relatorios/conversas-e-vendas";
import {
  consultarCliquesDeAnuncioDoPeriodo,
  type CliquesDeAnuncioDoPeriodo,
} from "@/lib/relatorios/cliques-de-anuncio";
import {
  fusoDoRelatorio,
  inicioDoDia,
  janelaDoRelatorio,
  periodoPassaDoTeto,
  proximoDia,
} from "@/lib/relatorios/janela";

export const metadata = { title: "Leads por origem" };
export const dynamic = "force-dynamic";

const origens = {
  meta: "bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200",
  google: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  outras: "bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200",
  sem_origem: "bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-200",
};
const filtros = z.object({
  de: z.iso.date(),
  ate: z.iso.date(),
  origem: z.enum(["todas", ...chaves]).default("todas"),
  pagina: z.coerce.number().int().min(1).max(1_000_000).default(1),
}).refine(({ de, ate }) => de >= "1900-01-01" && ate <= "9998-12-31" && de <= ate && !periodoPassaDoTeto(de, ate));
const todasAsChaves = ["todas", ...chaves] as const;
const tamanho = 25;
const campo = "rounded-md border bg-background px-3 py-2 text-sm";
const base = "/app/analise/leads";
type Lead = {
  id: string;
  nome: string | null;
  criado_em: string;
  origem: Origem;
  fonte: string | null;
  campanha: string | null;
  anuncio: string | null;
  conjunto: string | null;
};
type Resposta = { totais: Partial<Record<Origem, number>>; leads: Lead[] };

export default async function LeadsPorOrigem({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAuth();
  const t = (texto: string) => traduzir(texto, user.idioma);
  const rotulos = {
    todas: t("Todos os leads"),
    meta: "Meta Ads",
    google: "Google Ads",
    outras: t("Outras origens"),
    sem_origem: t("Sem rastreio"),
  };
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (ROLE_RANK[org.role] < ROLE_RANK.manager) redirect("/403");

  const fuso = fusoDoRelatorio(org.timezone);
  const padrao = periodoDoAtalho("mes", new Date(), fuso);
  const validado = filtros.safeParse({ ...padrao, ...await searchParams });
  const { de, ate, origem, pagina } = validado.success
    ? validado.data
    : { ...padrao, origem: "todas" as const, pagina: 1 };

  let dados: Resposta | undefined;
  try {
    [dados] = await query<Resposta>(
      sqlDeLeadsPorOrigem,
      [org.orgId, inicioDoDia(de, fuso), inicioDoDia(proximoDia(ate), fuso), origem, tamanho, (pagina - 1) * tamanho],
    );
  } catch (erro) {
    logger.error("leads_por_origem.consulta_falhou", { erro: erro instanceof Error ? erro.message : String(erro) });
  }
  let cliques: CliquesDeAnuncioDoPeriodo | undefined;
  try {
    cliques = await consultarCliquesDeAnuncioDoPeriodo(org.orgId, janelaDoRelatorio(de, ate, fuso), origem);
  } catch (erro) {
    logger.error("entradas_por_anuncio.consulta_falhou", { erro: erro instanceof Error ? erro.message : String(erro) });
  }
  const totalGeral = chaves.reduce((total, chave) => total + (dados?.totais[chave] ?? 0), 0);
  const total = origem === "todas" ? totalGeral : dados?.totais[origem] ?? 0;
  const paginas = Math.max(1, Math.ceil(total / tamanho));
  const destino = (filtro: string, numero = 1) => `${base}?${new URLSearchParams({ de, ate, origem: filtro, pagina: String(numero) })}`;
  const tag = tagDeIdioma(user.idioma);
  const data = new Intl.DateTimeFormat(tag, { dateStyle: "short", timeStyle: "short", timeZone: fuso });
  const numero = new Intl.NumberFormat(tag);
  const linhasDeClique = cliques ? cliques.linhas : [];
  const origensDeClique = ["meta", "google", "outras"] as const;
  const totalDeCliques = !cliques
    ? 0
    : origem === "todas"
      ? cliques.totais.meta + cliques.totais.google + cliques.totais.outras
      : origem === "sem_origem"
        ? 0
        : cliques.totais[origem];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-1 pb-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("Leads por origem")}</h1>
          <p className="text-sm text-muted-foreground">{t("Veja quem chegou, de onde veio e quais entradas ficaram sem rastreio.")}</p>
        </div>
        <Link className={campo} href="/app/analise/conversas">{t("Ver conversas e vendas")}</Link>
      </header>

      <form method="get" className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs font-medium">{t("De")}<input className={campo} required type="date" name="de" defaultValue={de} /></label>
        <label className="grid gap-1 text-xs font-medium">{t("Até")}<input className={campo} required type="date" name="ate" defaultValue={ate} /></label>
        <input type="hidden" name="origem" value={origem} />
        <button className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">{t("Aplicar período")}</button>
      </form>
      {!validado.success && <p role="status" className="text-sm text-muted-foreground">{t("Filtros inválidos. Exibindo o mês atual.")}</p>}
      {!dados ? <p role="alert">{t("Não foi possível carregar os leads. Tente novamente.")}</p> : (
        <>
          <nav aria-label={t("Filtrar por origem")} className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
            {todasAsChaves.map((chave) => (
              <Link key={chave} href={destino(chave)} aria-current={origem === chave ? "true" : undefined}
                className={`rounded-xl border bg-card px-4 py-3 hover:bg-muted ${origem === chave ? "ring-2 ring-primary ring-inset" : ""}`}>
                <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${chave === "todas" ? "bg-muted" : origens[chave]}`}>
                  {rotulos[chave]}
                </span>
                <strong className="mt-2 block text-2xl tabular-nums">{numero.format(chave === "todas" ? totalGeral : dados.totais[chave] ?? 0)}</strong>
              </Link>
            ))}
          </nav>
          <section className="rounded-xl border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <h2 className="font-semibold">{t("Entradas no período")}</h2>
              <span className="text-xs text-muted-foreground">{numero.format(total)} {t("no filtro")} · {fuso}</span>
            </div>
            {dados.leads.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground"><tr>
                    <th className="px-4 py-3" scope="col">{t("Lead")}</th>
                    <th className="px-4 py-3" scope="col">{t("Origem")}</th>
                    <th className="px-4 py-3" scope="col">{t("Campanha / anúncio")}</th>
                    <th className="px-4 py-3" scope="col">{t("Entrada")}</th>
                  </tr></thead>
                  <tbody className="divide-y">
                    {dados.leads.map((lead) => <tr key={lead.id} className="align-top hover:bg-muted/30">
                      <th scope="row" className="break-words px-4 py-3 font-medium"><Link className="hover:underline" href={`/app/contacts/${lead.id}`}>{lead.nome ?? t("Contato sem nome")}</Link></th>
                      <td className="px-4 py-3">
                        <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${origens[lead.origem]}`}>{rotulos[lead.origem]}</span>
                        {lead.fonte && <p className="mt-1 break-words text-xs text-muted-foreground">{lead.fonte}</p>}
                      </td>
                      <td className="max-w-xs break-words px-4 py-3">
                        <p>{lead.campanha ?? lead.anuncio ?? "—"}</p>
                        {lead.conjunto && <p className="text-xs text-muted-foreground">{t("Conjunto:")} {lead.conjunto}</p>}
                        {lead.campanha && lead.anuncio && <p className="text-xs text-muted-foreground">{t("Anúncio:")} {lead.anuncio}</p>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 tabular-nums">{data.format(new Date(lead.criado_em))}</td>
                    </tr>)}
                  </tbody>
                </table>
              </div>
            ) : <p className="px-4 py-10 text-center text-sm text-muted-foreground">{pagina > paginas ? t("Esta página não tem mais resultados.") : t("Nenhum lead neste período e origem.")}</p>}
            {(paginas > 1 || pagina > 1) && <nav className="flex items-center justify-between gap-2 border-t px-4 py-3 text-sm" aria-label={t("Páginas de leads")}>
              {pagina > 1 ? <Link className={campo} href={destino(origem, Math.min(pagina - 1, paginas))}>{t("Anterior")}</Link> : <span />}
              <span>{t("Página")} {numero.format(pagina)} {t("de")} {numero.format(paginas)}</span>
              {pagina < paginas ? <Link className={campo} href={destino(origem, pagina + 1)}>{t("Próxima")}</Link> : <span />}
            </nav>}
          </section>
          <section className="rounded-xl border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <div>
                <h2 className="font-semibold">{t("Entradas por anúncio")}</h2>
                <p className="text-xs text-muted-foreground">{t("Cliques de anúncio que viraram conversa no período. Contato novo e contato que já existia contam igual.")}</p>
              </div>
              <span className="text-xs text-muted-foreground">{numero.format(totalDeCliques)} {t("no filtro")} · {fuso}</span>
            </div>
            {!cliques ? <p role="alert" className="px-4 py-6 text-sm">{t("Não foi possível carregar as entradas por anúncio.")}</p> : (
              <>
                <dl className="grid grid-cols-2 gap-3 border-b px-4 py-4 sm:grid-cols-4">
                  {origensDeClique.map((chave) => (
                    <div key={chave}>
                      <dt className="text-xs text-muted-foreground"><span className={`mr-1.5 inline-block size-2 rounded-full ${origens[chave]}`} />{rotulos[chave]}</dt>
                      <dd className="text-xl font-semibold tabular-nums">{numero.format(cliques.totais[chave])}</dd>
                    </div>
                  ))}
                </dl>
                {totalDeCliques > linhasDeClique.length && (
                  <p className="border-b px-4 py-2 text-xs text-muted-foreground">
                    {t("Mostrando {mostradas} de {total} entradas por anúncio.")
                      .replace("{mostradas}", numero.format(linhasDeClique.length))
                      .replace("{total}", numero.format(totalDeCliques))}
                  </p>
                )}
                {linhasDeClique.length ? (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[640px] text-left text-sm">
                      <thead className="bg-muted/50 text-xs text-muted-foreground"><tr>
                        <th className="px-4 py-3" scope="col">{t("Contato")}</th>
                        <th className="px-4 py-3" scope="col">{t("Origem")}</th>
                        <th className="px-4 py-3" scope="col">{t("Anúncio")}</th>
                        <th className="px-4 py-3" scope="col">{t("Data do clique")}</th>
                      </tr></thead>
                      <tbody className="divide-y">
                        {linhasDeClique.map((linha) => <tr key={linha.chave} className="align-top hover:bg-muted/30">
                          <th scope="row" className="break-words px-4 py-3 font-medium">
                            <Link className="hover:underline" href={`/app/contacts/${linha.contato_id}`}>{linha.nome ?? t("Contato sem nome")}</Link>
                            {linha.ja_era_contato && <span className="ml-2 inline-block rounded-full bg-muted px-2 py-0.5 text-xs font-medium">{t("já era contato")}</span>}
                          </th>
                          <td className="px-4 py-3">
                            <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${origens[linha.origem]}`}>{rotulos[linha.origem]}</span>
                          </td>
                          <td className="max-w-xs break-words px-4 py-3">
                            <p>{linha.anuncio ?? linha.campanha ?? "—"}</p>
                            {linha.campanha && linha.anuncio && <p className="text-xs text-muted-foreground">{t("Campanha:")} {linha.campanha}</p>}
                            {linha.conjunto && <p className="text-xs text-muted-foreground">{t("Conjunto:")} {linha.conjunto}</p>}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 tabular-nums">{data.format(new Date(linha.clique_em))}</td>
                        </tr>)}
                      </tbody>
                    </table>
                  </div>
                ) : <p className="px-4 py-10 text-center text-sm text-muted-foreground">{t("Nenhum clique de anúncio virou conversa neste período.")}</p>}
                <p className="border-t px-4 py-3 text-xs text-muted-foreground">{t("A anonimização de um contato apaga os cliques dele; por isso um mês fechado pode diminuir.")}</p>
              </>
            )}
          </section>
          <p className="text-xs text-muted-foreground">{t("Uma linha por contato novo, mesmo sem negócio aberto. Campanha, conjunto e anúncio aparecem quando foram capturados. Para investigar entradas sem rastreio,")} <Link href="/app/settings/conversoes" className="underline">{t("consulte a configuração de conversões e links rastreáveis")}</Link>.</p>
        </>
      )}
    </div>
  );
}
