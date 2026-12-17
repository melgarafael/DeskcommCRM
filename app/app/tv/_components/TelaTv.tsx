"use client";

/**
 * A TELA DE TV — o painel que fica aberto numa TV da loja, sem menu lateral.
 *
 * Ela é SÓ LEITURA: não existe botão, link de ação nem campo de escrita nesta
 * fatia. O papel «Somente leitura» abre a mesma tela e vê os mesmos números —
 * sem nenhuma ação para clicar.
 *
 * A atualização é um `setInterval` de 20 s que chama `router.refresh()` (o
 * componente de servidor recalcula os dados) e é limpo no desmonte. Nada de
 * variável de ambiente nova nem serviço pago.
 *
 * Ficam declarados para as fatias seguintes: leads quentes com alarme,
 * negócios parados, vez da roleta e pausa na roleta.
 */
import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { useT } from "@/hooks/i18n/useT";
import { formatValorDoNegocio } from "@/lib/money";
import { mesLegivel } from "@/lib/metas/periodo";
import type { TelaTvDados } from "@/lib/tv/resumo-tela-tv";

export const INTERVALO_DE_ATUALIZACAO_MS = 20_000;

function valorDaMeta(indicador: "vendas_ganhas" | "valor_vendido", valor: number, moeda: string): string {
  return indicador === "valor_vendido" ? formatValorDoNegocio(valor, moeda) : String(valor);
}

export function TelaTv({
  tela,
  intervaloMs = INTERVALO_DE_ATUALIZACAO_MS,
  aoAtualizar,
}: {
  tela: TelaTvDados;
  intervaloMs?: number;
  /** Porta de teste: em produção o padrão chama `router.refresh()`. */
  aoAtualizar?: () => void;
}) {
  const t = useT();
  const router = useRouter();

  useEffect(() => {
    const id = window.setInterval(() => {
      if (aoAtualizar) aoAtualizar();
      else router.refresh();
    }, intervaloMs);
    return () => window.clearInterval(id);
  }, [aoAtualizar, intervaloMs, router]);

  const mes = mesLegivel(tela.periodo);

  return (
    <div data-testid="tela-tv" className="flex min-h-dvh w-full flex-col gap-6 bg-background p-6 text-foreground lg:p-10">
      <header className="flex flex-wrap items-baseline justify-between gap-3 border-b border-border pb-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">{t("Tela de TV")}</h1>
          <p className="text-sm text-text-muted">
            {t("Meta do mês e o dia de hoje, atualizados sozinhos a cada 20 segundos.")}
          </p>
        </div>
        {mes && <span className="text-lg font-medium tabular-nums text-text-muted">{mes}</span>}
      </header>

      {/* ─── Meta do mês por loja ─────────────────────────────────────────── */}
      <section data-testid="tv-metas" className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5">
        <div>
          <h2 className="text-xl font-semibold">{t("Meta do mês por loja")}</h2>
          <p className="text-sm text-text-muted">{t("A meta de cada loja é a soma das metas dos vendedores dela.")}</p>
        </div>
        {tela.metas_por_loja.length === 0 ? (
          <p className="text-base text-text-muted">{t("Nenhuma meta de vendedor cadastrada para este mês.")}</p>
        ) : (
          <div className="flex flex-col gap-5">
            {tela.metas_por_loja.map((meta) => {
              const chave = `${meta.loja_id ?? "sem-loja"}:${meta.indicador}`;
              const largura = Math.max(0, Math.min(100, meta.percentual));
              return (
                <div key={chave} className="flex flex-col gap-2" data-meta-loja={meta.loja_nome ?? "sem-loja"} data-indicador={meta.indicador}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="text-lg font-semibold">{meta.loja_nome ?? t("Sem loja")}</span>
                      <span className="text-sm text-text-muted">
                        {meta.indicador === "valor_vendido" ? t("Valor vendido") : t("Vendas ganhas")}
                      </span>
                    </div>
                    <span className="text-sm tabular-nums text-text-muted" data-meta-percentual>
                      {meta.percentual}%
                    </span>
                  </div>
                  <div className="h-3 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-[width]"
                      style={{ width: `${largura}%` }}
                      data-meta-barra
                    />
                  </div>
                  <div className="flex flex-wrap gap-x-6 gap-y-1 text-base tabular-nums">
                    <span>
                      <span className="text-text-muted">{t("Vendido")}: </span>
                      <span data-meta-vendido>{valorDaMeta(meta.indicador, meta.vendido, tela.moeda)}</span>
                    </span>
                    <span>
                      <span className="text-text-muted">{t("Meta")}: </span>
                      <span data-meta-alvo>{valorDaMeta(meta.indicador, meta.alvo, tela.moeda)}</span>
                    </span>
                    <span>
                      <span className="text-text-muted">{t("Projeção pelo ritmo")}: </span>
                      <span data-meta-projecao>
                        {meta.projecao === null ? "—" : valorDaMeta(meta.indicador, meta.projecao, tela.moeda)}
                      </span>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* ─── Ranking do mês ────────────────────────────────────────────── */}
        <section data-testid="tv-ranking" className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5">
          <h2 className="text-xl font-semibold">{t("Ranking do mês")}</h2>
          {tela.ranking.length === 0 ? (
            <p className="text-base text-text-muted">{t("Nenhuma venda fechada neste mês.")}</p>
          ) : (
            <ol className="flex flex-col gap-2">
              {tela.ranking.map((linha) => (
                <li
                  key={linha.vendedor_id ?? "sem-responsavel"}
                  className="flex items-center gap-4 rounded-lg border border-border/60 px-3 py-2"
                  data-ranking-vendedor={linha.vendedor_id ?? "sem-responsavel"}
                >
                  <span className="w-7 text-lg font-semibold tabular-nums text-text-muted">{linha.posicao}º</span>
                  <span className="min-w-0 flex-1 truncate text-base font-medium">
                    {linha.nome ?? t("Sem nome")}
                  </span>
                  <span className="whitespace-nowrap text-base tabular-nums" data-ranking-vendas>
                    {linha.vendas} {t("vendas")}
                  </span>
                  <span className="whitespace-nowrap text-base font-semibold tabular-nums" data-ranking-valor>
                    {formatValorDoNegocio(linha.centavos, tela.moeda)}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>

        {/* ─── Faixa «Hoje» ──────────────────────────────────────────────── */}
        <section data-testid="tv-hoje" className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5">
          <h2 className="text-xl font-semibold">{t("Hoje")}</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-border/60 p-4" data-hoje="leads_novos">
              <p className="text-sm text-text-muted">{t("Leads novos")}</p>
              <p className="text-3xl font-semibold tabular-nums">{tela.hoje.leads_novos}</p>
            </div>
            <div className="rounded-lg border border-border/60 p-4" data-hoje="passados_pela_ia">
              <p className="text-sm text-text-muted">{t("Passados pela IA")}</p>
              <p className="text-3xl font-semibold tabular-nums">{tela.hoje.passados_pela_ia}</p>
            </div>
            <div className="rounded-lg border border-border/60 p-4" data-hoje="visitas">
              <p className="text-sm text-text-muted">{t("Visitas")}</p>
              <p className="text-3xl font-semibold tabular-nums">{tela.hoje.visitas}</p>
            </div>
            <div className="rounded-lg border border-border/60 p-4" data-hoje="propostas">
              <p className="text-sm text-text-muted">{t("Propostas")}</p>
              <p className="text-3xl font-semibold tabular-nums">{tela.hoje.propostas}</p>
            </div>
            <div className="rounded-lg border border-border/60 p-4" data-hoje="vendas">
              <p className="text-sm text-text-muted">{t("Vendas")}</p>
              <p className="text-3xl font-semibold tabular-nums">{tela.hoje.vendas}</p>
            </div>
          </div>
        </section>
      </div>

      {tela.truncado && (
        <p className="text-sm text-text-muted" data-tv-truncado>
          {t("Alguns números podem estar incompletos porque a leitura atingiu o limite de linhas.")}
        </p>
      )}
    </div>
  );
}
