/**
 * PAINEL COMERCIAL — um dashboard só, ligado ao funil: marketing + inside sales.
 *
 * Capacidade da organização `painel_comercial` (desligada = 404, no layout).
 * Abas: Visão geral · Funil · Origem · Ligações · Disparos · Roleta · Ranking
 * (e Configuração, para a gestão). Filtros globais: período, empreendimento e
 * fonte (tráfego × repescagem).
 *
 * Toda leitura acontece no servidor, e o navegador recebe só agregados:
 * nenhum nome de lead, telefone ou corpo do discador. As contas moram em
 * `lib/painel-comercial/*` (puras, testadas); o miolo de cada aba mora em
 * `_components/ConteudoDoPainel.tsx`, o mesmo do link público da TV
 * (`app/painel/[chave]/page.tsx`). Esta página cuida da sessão, das abas e
 * dos filtros.
 */
import Link from "next/link";
import { redirect } from "next/navigation";

import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { portaDaAplicacao } from "@/lib/db";
import { traduzir } from "@/lib/i18n/dicionario";
import { lerConfigDoPainel } from "@/lib/painel-comercial/config-servidor";
import { GRUPO_SAFIRA, type FiltroDeFonte } from "@/lib/painel-comercial/funil";
import { lerLinkPublico } from "@/lib/painel-comercial/link-publico-servidor";
import { alcancaPapel, PAPEL_DA_CONFIGURACAO } from "@/lib/painel-comercial/porta";

import {
  ABAS,
  filtrosDoPainel,
  montarConteudoDoPainel,
  ROTULO_DA_ABA,
  ROTULO_DA_FONTE,
  um,
} from "./_components/ConteudoDoPainel";

export const metadata = { title: "Painel comercial" };
export const dynamic = "force-dynamic";

const base = "/app/analise/comercial";
const campo = "rounded-md border bg-background px-3 py-2 text-sm";

export default async function PainelComercial({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAuth();
  const t = (texto: string) => traduzir(texto, user.idioma);
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  const db = portaDaAplicacao();
  const config = await lerConfigDoPainel(db, org.orgId);
  if (!alcancaPapel(org.role, config.papel_minimo)) redirect("/403");
  const podeConfigurar = alcancaPapel(org.role, PAPEL_DA_CONFIGURACAO);
  // O link para TV é só do admin da área (mesma régua das outras configurações da área).
  const podeGerarLink = podeAdministrarEmpresa(user, org);

  const params = await searchParams;
  const agora = new Date();
  const abasVisiveis = ABAS.filter((a) => a !== "config" || podeConfigurar);
  const filtros = filtrosDoPainel(params, { timezone: org.timezone ?? null, agora, abas: ABAS });
  const { aba, de, ate, fonte, empreendimento } = filtros;
  const destino = (mudar: Record<string, string>) =>
    `${base}?${new URLSearchParams({ aba, de, ate, emp: empreendimento, fonte, ...mudar })}`;

  // O estado do link público só interessa à aba Configuração (e só a quem configura).
  const linkPublicoDesde =
    aba === "config" && podeConfigurar && podeGerarLink ? ((await lerLinkPublico(db, org.orgId))?.criado_em ?? null) : null;

  const { conteudo, empreendimentos } = await montarConteudoDoPainel({
    db,
    organizationId: org.orgId,
    config,
    filtros,
    agora,
    idioma: user.idioma,
    publico: false,
    podeConfigurar,
    leadId: um(params.lead),
    podeGerarLink,
    linkPublicoDesde,
  });

  const filtraPeriodo = aba !== "roleta" && aba !== "config";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-1 pb-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Painel comercial")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("Funil, origem, ligações, disparos e roleta de corretores, num lugar só.")}
        </p>
      </header>

      <nav aria-label={t("Abas do painel")} className="flex flex-wrap gap-1 border-b">
        {abasVisiveis.map((a) => (
          <Link
            key={a}
            href={destino({ aba: a })}
            aria-current={a === aba ? "page" : undefined}
            className={`rounded-t-md px-3 py-2 text-sm ${a === aba ? "border-b-2 border-primary font-medium" : "text-muted-foreground hover:text-foreground"}`}
          >
            {t(ROTULO_DA_ABA[a])}
          </Link>
        ))}
      </nav>

      {filtraPeriodo ? (
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="aba" value={aba} />
          <label className="grid gap-1 text-xs font-medium">
            {t("De")}
            <input className={campo} required type="date" name="de" defaultValue={de} />
          </label>
          <label className="grid gap-1 text-xs font-medium">
            {t("Até")}
            <input className={campo} required type="date" name="ate" defaultValue={ate} />
          </label>
          <label className="grid gap-1 text-xs font-medium">
            {t("Empreendimento")}
            <select className={campo} name="emp" defaultValue={empreendimento}>
              <option value="todos">{t("Todos")}</option>
              {empreendimentos.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.id === GRUPO_SAFIRA ? t("Safira (base antiga)") : e.nome}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-xs font-medium">
            {t("Fonte")}
            <select className={campo} name="fonte" defaultValue={fonte}>
              {(Object.keys(ROTULO_DA_FONTE) as FiltroDeFonte[]).map((f) => (
                <option key={f} value={f}>
                  {t(ROTULO_DA_FONTE[f])}
                </option>
              ))}
            </select>
          </label>
          <button className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
            {t("Aplicar")}
          </button>
          <span className="flex gap-2 text-sm">
            <Link className="underline-offset-2 hover:underline" href={`${base}?${new URLSearchParams({ aba, atalho: "hoje", emp: empreendimento, fonte })}`}>{t("Hoje")}</Link>
            <Link className="underline-offset-2 hover:underline" href={`${base}?${new URLSearchParams({ aba, atalho: "7d", emp: empreendimento, fonte })}`}>{t("7 dias")}</Link>
            <Link className="underline-offset-2 hover:underline" href={`${base}?${new URLSearchParams({ aba, atalho: "mes", emp: empreendimento, fonte })}`}>{t("Este mês")}</Link>
          </span>
        </form>
      ) : null}

      {conteudo}
    </div>
  );
}
