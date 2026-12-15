/**
 * GET /painel/<chave> — o painel comercial só leitura, para TV, sem login.
 *
 * Pública: quem abre não tem sessão. A chave (`pnl_…`, 256 bits) é o único dado
 * da URL; a organização sai da LINHA cujo hash bate (`organizacaoPelaChave`),
 * nunca do pedido. Chave fora do formato, chave errada, revogada, trocada,
 * organização que não opera e painel desligado: o MESMO 404 (`notFound()`), sem
 * dizer por quê.
 *
 * Mostra o miolo da tela logada (`ConteudoDoPainel`) em modo público: só as
 * abas de `ABAS_PUBLICAS` (sem Roleta nem Configuração), sem filtros de
 * formulário, sem menus do app, sem e-mail de usuário no ranking. Período pela
 * URL: `?atalho=hoje|7d|mes` (padrão: este mês), e `aba`, `emp`, `fonte` como na
 * tela logada. Atualiza sozinho a cada 5 minutos.
 *
 * Cabeçalhos (`next.config.ts`, bloco `/painel/`): `X-Robots-Tag: noindex,
 * nofollow` e `Referrer-Policy: no-referrer`; a página é dinâmica, então o Next
 * responde `Cache-Control: private, no-store`. Teto por IP antes de qualquer
 * leitura do banco, contra quem tenta adivinhar chave.
 */
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { portaDaAplicacao } from "@/lib/db";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { idiomaDoVisitante } from "@/lib/i18n/idiomaAnonimo";
import { caminhoDoPainelPublico } from "@/lib/painel-comercial/link-publico";
import { organizacaoPelaChave } from "@/lib/painel-comercial/link-publico-servidor";
import { painelLigado } from "@/lib/painel-comercial/porta";

import {
  ABAS_PUBLICAS,
  filtrosDoPainel,
  montarConteudoDoPainel,
  ROTULO_DA_ABA,
  um,
  type ParametrosDaUrl,
} from "@/app/app/analise/comercial/_components/ConteudoDoPainel";

import { AtualizarSozinho } from "./_components/AtualizarSozinho";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Painel comercial",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/** Por IP: 30 aberturas por minuto. A TV pede uma a cada 5 minutos. */
const LIMITE_POR_IP = 30;
const JANELA_SEGUNDOS = 60;
const INTERVALO_DE_ATUALIZACAO_MS = 5 * 60 * 1000;

export default async function PainelPublico({
  params,
  searchParams,
}: {
  params: Promise<{ chave: string }>;
  searchParams: Promise<ParametrosDaUrl>;
}) {
  const idioma = await idiomaDoVisitante(null);
  const t = (texto: string) => traduzir(texto, idioma);

  const ip = ipDoCliente(await headers()) ?? "sem-ip";
  const teto = await checkRateLimit(`painel_comercial:publico:ip:${ip}`, LIMITE_POR_IP, JANELA_SEGUNDOS);
  if (!teto.allowed) {
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <p role="alert">{t("Muitas aberturas seguidas. Tente de novo em um minuto.")}</p>
      </main>
    );
  }

  const { chave } = await params;
  const db = portaDaAplicacao();
  const painel = await organizacaoPelaChave(db, chave);
  if (!painel || !(await painelLigado(painel.organizationId))) notFound();

  const sp = await searchParams;
  const agora = new Date();
  const filtros = filtrosDoPainel(sp, { timezone: painel.timezone, agora, abas: ABAS_PUBLICAS });
  const { aba, de, ate, fonte, empreendimento, fuso } = filtros;
  const atalho = um(sp.atalho);
  const atalhoAtual = atalho ?? (um(sp.de) || um(sp.ate) ? null : "mes");

  const { conteudo } = await montarConteudoDoPainel({
    db,
    organizationId: painel.organizationId,
    config: painel.config,
    filtros,
    agora,
    idioma,
    publico: true,
  });

  const tag = tagDeIdioma(idioma);
  const hora = new Intl.DateTimeFormat(tag, { hour: "2-digit", minute: "2-digit", timeZone: fuso }).format(agora);
  const data = (iso: string) =>
    new Intl.DateTimeFormat(tag, { dateStyle: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
  const base = caminhoDoPainelPublico(chave);
  const preservar = { emp: empreendimento, fonte, ...(atalho ? { atalho } : { de, ate }) };
  const destino = (mudar: Record<string, string>) => `${base}?${new URLSearchParams({ aba, ...preservar, ...mudar })}`;
  const destinoDoAtalho = (a: string) => `${base}?${new URLSearchParams({ aba, emp: empreendimento, fonte, atalho: a })}`;

  return (
    <IdiomaProvider locale={idioma}>
      <main className="flex min-h-screen flex-col gap-5 bg-background p-4 text-foreground sm:p-6 xl:p-10 2xl:text-lg 2xl:[&_strong]:text-4xl">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight 2xl:text-4xl">
              {t("Painel comercial")}
              {painel.nome ? <span className="text-muted-foreground"> · {painel.nome}</span> : null}
            </h1>
            <p className="text-sm text-muted-foreground 2xl:text-base">
              {data(de)} – {data(ate)} · {fuso}
            </p>
          </div>
          <p className="text-sm text-muted-foreground 2xl:text-base" aria-live="polite">
            {t("Atualizado às")} {hora}
          </p>
        </header>

        <nav aria-label={t("Abas do painel")} className="flex flex-wrap items-center gap-1 border-b">
          {ABAS_PUBLICAS.map((a) => (
            <Link
              key={a}
              href={destino({ aba: a })}
              prefetch={false}
              aria-current={a === aba ? "page" : undefined}
              className={`rounded-t-md px-3 py-2 text-sm 2xl:text-base ${a === aba ? "border-b-2 border-primary font-medium" : "text-muted-foreground hover:text-foreground"}`}
            >
              {t(ROTULO_DA_ABA[a])}
            </Link>
          ))}
          <span className="ml-auto flex gap-3 px-3 text-sm 2xl:text-base">
            {[
              { atalho: "hoje", rotulo: t("Hoje") },
              { atalho: "7d", rotulo: t("7 dias") },
              { atalho: "mes", rotulo: t("Este mês") },
            ].map((x) => (
              <Link
                key={x.atalho}
                href={destinoDoAtalho(x.atalho)}
                prefetch={false}
                aria-current={atalhoAtual === x.atalho ? "true" : undefined}
                className="underline-offset-2 hover:underline aria-[current=true]:font-medium aria-[current=true]:underline"
              >
                {x.rotulo}
              </Link>
            ))}
          </span>
        </nav>

        {conteudo}

        <AtualizarSozinho intervaloMs={INTERVALO_DE_ATUALIZACAO_MS} />
      </main>
    </IdiomaProvider>
  );
}
