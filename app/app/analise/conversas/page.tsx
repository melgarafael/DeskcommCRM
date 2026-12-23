import { redirect } from "next/navigation";
import Link from "next/link";
import { z } from "zod";
import { traduzir } from "@/lib/i18n/dicionario";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { consultarConversasAnteriores, consultarConversasEVendas, consultarFunilDasConversas, origens, type LinhaDoPainel } from "@/lib/relatorios/conversas-e-vendas";
import { periodoDoAtalho } from "@/lib/relatorios/atalhos-de-periodo";
import { fusoDoRelatorio, janelaDoRelatorio, periodoPassaDoTeto, proximoDia } from "@/lib/relatorios/janela";
import { logger } from "@/lib/logger";
import { formatCents, MOEDA_PADRAO } from "@/lib/money";

export const metadata = { title: "Conversas e vendas" };
export const dynamic = "force-dynamic";

const fontes = {
  meta: "#2563eb",
  google: "#0f9f78",
  outras: "#8b5cf6",
  sem_origem: "#e28a19",
};
type Rotulos = Record<(typeof origens)[number], string>;
const filtros = z.object({
  de: z.iso.date(),
  ate: z.iso.date(),
  origem: z.enum(["todas", ...origens]).default("todas"),
  funil: z.string().catch(""),
}).refine(({ de, ate }) => de >= "1900-01-01" && ate <= "9998-12-31" && de <= ate && !periodoPassaDoTeto(de, ate));
const diaMs = 86_400_000;
const painel = "min-w-0 rounded-xl border bg-card p-5 text-card-foreground";
const campo = "rounded-md border bg-background px-3 py-2 text-sm";
const somar = (linhas: LinhaDoPainel[], chave: Exclude<keyof LinhaDoPainel, "dia" | "origem">) =>
  linhas.reduce((total, linha) => total + linha[chave], 0);

function Barras({ dias, linhas, vendas, rotulos, t }: { dias: string[]; linhas: LinhaDoPainel[]; vendas?: boolean; rotulos: Rotulos; t: (texto: string) => string }) {
  const porDia = new Map<string, LinhaDoPainel[]>();
  for (const linha of linhas) {
    const grupo = porDia.get(linha.dia) ?? [];
    grupo.push(linha);
    porDia.set(linha.dia, grupo);
  }
  const chave = vendas ? "vendas" : "conversas";
  const maximo = Math.max(1, ...Array.from(porDia.values(), (grupo) => somar(grupo, chave)));
  if (!somar(linhas, chave)) return <p className="grid h-48 place-items-center rounded-lg bg-muted/40 px-4 text-center text-sm text-muted-foreground">{vendas ? t("Sem vendas neste recorte.") : t("Sem conversas neste recorte.")}</p>;

  return (
    <div className="overflow-x-auto pb-1" tabIndex={0} aria-label={vendas ? t("Vendas por dia") : t("Conversas por origem e dia")}>
      <div className="flex gap-1" style={{ minWidth: Math.max(0, dias.length * 28) }}>
        {dias.map((dia) => {
          const grupo = porDia.get(dia) ?? [];
          const total = somar(grupo, chave);
          const detalhe = grupo.filter((linha) => linha.conversas).map((linha) => `${rotulos[linha.origem]}: ${linha.conversas}`).join(", ");
          return (
            <div key={dia} className="min-w-0 flex-1 text-center" title={`${dia}: ${total}${!vendas && detalhe ? ` (${detalhe})` : ""}`}>
              <div className="flex h-40 flex-col justify-end rounded-b border-b bg-muted/20 px-px" aria-hidden="true">
                {vendas ? <div className="bg-blue-600" style={{ height: `${100 * total / maximo}%` }} /> :
                  grupo.map((linha) => <div key={linha.origem} style={{ height: `${100 * linha.conversas / maximo}%`, backgroundColor: fontes[linha.origem] }} />)}
              </div>
              <div className="mt-2 text-[10px] text-muted-foreground">{dia.slice(8)}/{dia.slice(5, 7)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default async function ConversasEVendasPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAuth();
  const t = (texto: string) => traduzir(texto, user.idioma);
  const tag = tagDeIdioma(user.idioma);
  const numero = new Intl.NumberFormat(tag);
  const percentual = new Intl.NumberFormat(tag, { style: "percent", maximumFractionDigits: 1 });
  const taxa = (parte: number, total: number) => total ? percentual.format(parte / total) : "—";
  const rotulos: Rotulos = {
    meta: "Meta Ads",
    google: "Google Ads",
    outras: t("Outras origens"),
    sem_origem: t("Não rastreada"),
  };
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (ROLE_RANK[org.role] < ROLE_RANK.manager) redirect("/403");
  const fuso = fusoDoRelatorio(org.timezone);
  const padrao = periodoDoAtalho("mes", new Date(), fuso);
  const parametros = await searchParams;
  const resultado = filtros.safeParse({ ...padrao, ...parametros });
  const { de, ate, origem, funil: funilPedido } = resultado.success ? resultado.data : { ...padrao, origem: "todas" as const, funil: "" };
  const inicio = Date.parse(de);
  const diasNoPeriodo = (Date.parse(ate) - inicio) / diaMs + 1;
  const dataIso = (instante: number) => new Date(instante).toISOString().slice(0, 10);
  const deAnterior = dataIso(inicio - diasNoPeriodo * diaMs);
  const ateAnterior = dataIso(inicio - diaMs);
  const moeda = org.currency?.trim().toUpperCase() || MOEDA_PADRAO;
  const [atual, anterior, funilDoPeriodo] = await Promise.allSettled([
    consultarConversasEVendas(org.orgId, janelaDoRelatorio(de, ate, fuso), origem, moeda),
    consultarConversasAnteriores(org.orgId, janelaDoRelatorio(deAnterior, ateAnterior, fuso)),
    consultarFunilDasConversas(org.orgId, janelaDoRelatorio(de, ate, fuso), origem, funilPedido),
  ]);
  const resposta = atual.status === "fulfilled" ? atual.value : null;
  if (atual.status === "rejected") {
    const erro = atual.reason;
    logger.error("painel_conversas_e_vendas.consulta_falhou", { erro: erro instanceof Error ? erro.message : String(erro) });
  }
  const conversasAnteriores = anterior.status === "fulfilled"
    ? anterior.value.reduce((total, linha) =>
      origem === "todas" || linha.origem === origem ? total + linha.conversas : total, 0)
    : null;
  if (anterior.status === "rejected") {
    const erro = anterior.reason;
    logger.warn("painel_conversas_e_vendas.comparacao_falhou", { erro: erro instanceof Error ? erro.message : String(erro) });
  }

  const funil = funilDoPeriodo.status === "fulfilled" ? funilDoPeriodo.value : null;
  if (funilDoPeriodo.status === "rejected") {
    const erro = funilDoPeriodo.reason;
    logger.warn("painel_conversas_e_vendas.funil_falhou", { erro: erro instanceof Error ? erro.message : String(erro) });
  }
  const etapas = funil?.etapas ?? [];
  const negociosNoFunil = etapas.reduce((total, etapa) => total + etapa.total, 0);
  const nomeDoFunil = funil?.funis.find(({ id }) => id === funil.selecionado)?.nome;

  const dias = [];
  for (let dia = de; dia <= ate; dia = proximoDia(dia)) dias.push(dia);
  const dados = resposta?.linhas ?? [];
  const conversas = somar(dados, "conversas");
  const contatos = somar(dados, "contatos");
  const rastreadas = somar(dados.filter((linha) => linha.origem !== "sem_origem"), "conversas");
  const vendas = somar(dados, "vendas");
  const convertidos = somar(dados, "convertidos");
  const csv = [
    t("Data;Origem;Conversas;Contatos;Contatos com negócio;Contatos com negócio ganho;Vendas;Valor vendido (centavos);Moeda"),
    ...dados.map((l) => [l.dia, rotulos[l.origem], l.conversas, l.contatos, l.em_negociacao, l.convertidos, l.vendas, l.valor_centavos, moeda].join(";")),
  ].join("\r\n");

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-1 pb-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("Conversas e vendas")}</h1>
          <p className="text-sm text-muted-foreground">{t("Acompanhe da origem da conversa até o negócio ganho.")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link className={campo} href="/app/radar">{t("Ver negócios em risco")}</Link>
          <Link className={campo} href="/app/analise/leads">{t("Ver leads por origem")}</Link>
        </div>
      </header>
      <form className="flex flex-wrap items-end gap-3" method="get">
        <label className="grid gap-1 text-xs font-medium">{t("De")}<input className={campo} required type="date" name="de" defaultValue={de} /></label>
        <label className="grid gap-1 text-xs font-medium">{t("Até")}<input className={campo} required type="date" name="ate" defaultValue={ate} /></label>
        <label className="grid gap-1 text-xs font-medium">{t("Origem")}<select className={campo} name="origem" defaultValue={origem}>
          <option value="todas">{t("Todas as origens")}</option>
          {origens.map((chave) => <option value={chave} key={chave}>{rotulos[chave]}</option>)}
        </select></label>
        {funil && funil.funis.length > 1 && <label className="grid gap-1 text-xs font-medium">{t("Funil")}<select className={campo} name="funil" defaultValue={funil.selecionado ?? ""}>
          {funil.funis.map(({ id, nome }) => <option value={id} key={id}>{nome}</option>)}
        </select></label>}
        <button className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">{t("Aplicar")}</button>
        {resposta && <a className={`${campo} ml-auto`} href={`data:text/csv;charset=utf-8,${encodeURIComponent("\uFEFF" + csv)}`} download={`conversas-e-vendas-${de}-${ate}.csv`}>{t("Baixar CSV")}</a>}
      </form>
      {!resultado.success && <p role="status" className="text-sm text-muted-foreground">{t("Período inválido. Exibindo o mês atual.")}</p>}
      {!resposta ? <p role="alert">{t("Não foi possível carregar os dados. Tente aplicar os filtros novamente.")}</p> : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <section className={painel}>
            <h2 className="font-semibold">{t("Visão geral das conversas")}</h2>
            <p className="mt-3 text-4xl font-semibold tabular-nums">{numero.format(conversas)}</p>
            <p className="text-sm text-muted-foreground">{t("Conversas novas")}</p>
            {conversasAnteriores !== null && conversasAnteriores > 0 && <p className="mt-1 text-xs text-muted-foreground">{percentual.format(conversas / conversasAnteriores - 1)} {t("em relação ao período anterior")}</p>}
            {conversasAnteriores === null && <p className="mt-1 text-xs text-muted-foreground">{t("Comparação com o período anterior indisponível.")}</p>}
            <div className="mt-6 flex h-3 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <div className="bg-emerald-600" style={{ width: conversas ? `${rastreadas / conversas * 100}%` : 0 }} />
              {conversas > 0 && <div className="flex-1 bg-amber-500" />}
            </div>
            <dl className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between gap-3"><dt>{t("Rastreadas")}</dt><dd>{numero.format(rastreadas)} · {taxa(rastreadas, conversas)}</dd></div>
              <div className="flex justify-between gap-3"><dt>{t("Não rastreadas")}</dt><dd>{numero.format(conversas - rastreadas)} · {taxa(conversas - rastreadas, conversas)}</dd></div>
            </dl>
          </section>
          <section className={painel}>
            <h2 className="font-semibold">{t("Origem das conversas")}</h2>
            <dl className="my-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {origens.map((chave) => <div key={chave}><dt className="text-xs text-muted-foreground"><span className="mr-1.5 inline-block size-2 rounded-full" style={{ background: fontes[chave] }} />{rotulos[chave]}</dt><dd className="text-xl font-semibold">{numero.format(somar(dados.filter((linha) => linha.origem === chave), "conversas"))}</dd></div>)}
            </dl>
            <Barras dias={dias} linhas={dados} rotulos={rotulos} t={t} />
          </section>
          <section className={painel}>
            <h2 className="font-semibold">{t("Funil da jornada de compra")}</h2>
            {nomeDoFunil && <p className="text-sm text-muted-foreground">{nomeDoFunil} · {numero.format(negociosNoFunil)} {t("negócio(s)")}</p>}
            {!funil && <p className="mt-4 text-sm text-muted-foreground">{t("Não foi possível carregar o funil. Tente aplicar os filtros novamente.")}</p>}
            {funil && !etapas.length && <p className="mt-4 text-sm text-muted-foreground">{t("Nenhuma etapa configurada em Funis.")}</p>}
            <ol className="mt-4 grid gap-3">
              {etapas.map(({ id, nome, total }) => <li key={id}>
                <div className="mb-1 flex justify-between gap-2 text-sm"><span className="min-w-0 break-words">{nome}</span><span className="shrink-0 tabular-nums">{numero.format(total)} · {taxa(total, negociosNoFunil)}</span></div>
                <div className="h-2 rounded-full bg-muted"><div className="h-full rounded-full bg-blue-600" style={{ width: negociosNoFunil ? `${total / negociosNoFunil * 100}%` : 0 }} /></div>
              </li>)}
            </ol>
          </section>
          <section className={painel}>
            <h2 className="font-semibold">{t("Vendas")}</h2>
            <dl className="my-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div><dt className="text-xs text-muted-foreground">{t("Total de vendas")}</dt><dd className="text-xl font-semibold">{numero.format(vendas)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">{t("Conversão de contatos")}</dt><dd className="text-xl font-semibold">{taxa(convertidos, contatos)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">{t("Valor vendido")} ({moeda})</dt><dd className="text-xl font-semibold">{formatCents(somar(dados, "valor_centavos"), moeda)}</dd></div>
            </dl>
            {resposta.semValor > 0 && <p className="mb-3 text-xs text-muted-foreground">{numero.format(resposta.semValor)} {t("venda(s) sem valor preenchido: contam em Vendas, mas não no valor.")}</p>}
            {resposta.outraMoeda > 0 && <p className="mb-3 text-xs text-muted-foreground">{numero.format(resposta.outraMoeda)} {t("venda(s) em outra moeda: contam em Vendas, mas não no valor.")}</p>}
            <Barras dias={dias} linhas={dados} rotulos={rotulos} t={t} vendas />
          </section>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{t("Fuso:")} {fuso}. {t("O funil mostra em que etapa estão hoje os negócios dos contatos com conversa nova no período. O cartão de vendas soma as vendas registradas desses contatos e os ganhos sem venda registrada. Não representa receita recebida.")}</p>
    </div>
  );
}
