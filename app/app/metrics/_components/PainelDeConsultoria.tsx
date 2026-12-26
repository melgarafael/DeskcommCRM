/**
 * PAINEL DE CONSULTORIA — a tela `/app/metrics/consultoria`.
 *
 * Só leitura, um funil por vez. Os números chegam calculados pela página de
 * servidor (`lib/metrics/ler-painel-consultoria.ts`); aqui só se desenha. Com
 * `tv`, cobre a tela inteira e se atualiza sozinho.
 */
import Link from "next/link";

import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { PainelCarregado } from "@/lib/metrics/ler-painel-consultoria";
import { SEMAFOROS, type Semaforo } from "@/lib/metrics/painel-consultoria";
import { formatSomaPorMoeda, formatValorDoNegocio } from "@/lib/money";
import { rotuloDoMotivoDePerda } from "@/lib/schemas/leads";

import { AtualizarSozinho } from "./AtualizarSozinho";

const COR: Record<Semaforo, string> = {
  verde: "bg-green-500",
  amarelo: "bg-yellow-400",
  vermelho: "bg-red-500",
  estourado: "bg-red-900 ring-2 ring-red-500",
  sem_prazo: "bg-muted-foreground/40",
};

const NOME_DA_COR: Record<Semaforo, string> = {
  verde: "Verde",
  amarelo: "Amarelo",
  vermelho: "Vermelho",
  estourado: "Estourado",
  sem_prazo: "Sem prazo",
};

const CAIXA = "rounded-xl border border-border bg-surface p-4";

export function PainelDeConsultoria({
  dados,
  funis,
  funilId,
  responsaveis,
  idioma,
  tv,
}: {
  dados: PainelCarregado;
  funis: Array<{ id: string; name: string }>;
  funilId: string;
  responsaveis: Record<string, string>;
  idioma: Idioma;
  tv: boolean;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const { painel, mes, previsao } = dados;
  const dinheiro = (soma: ReadonlyMap<string, number>) =>
    formatSomaPorMoeda(soma, (c, m) => formatValorDoNegocio(c, m, { semCentavos: true })) || "—";
  const esperado = new Map(previsao.totais.map((b) => [b.moeda, b.unico.ponderado_cents]));
  const semChance = previsao.sem_probabilidade.reduce((n, b) => n + b.n, 0);
  const endereco = (id: string) =>
    `/app/metrics/consultoria?funil=${encodeURIComponent(id)}${tv ? "&modo=tv" : ""}`;

  const totais = [
    [t("Negócios abertos"), String(painel.abertos)],
    [t("Valor em aberto"), dinheiro(painel.valor)],
    [t("Valor esperado"), dinheiro(esperado)],
  ];
  const pendencias = [
    [t("Prazo estourado"), painel.estourados],
    [t("Sem próxima tarefa"), painel.semProximaTarefa],
    [t("Tarefa atrasada"), painel.comTarefaAtrasada],
    [t("Sem valor"), painel.semValor],
  ] as const;

  return (
    <div
      data-testid="painel-consultoria"
      className={
        tv
          ? "fixed inset-0 z-[60] flex min-h-dvh w-full flex-col gap-5 overflow-y-auto bg-background p-6 text-foreground lg:p-10"
          : "flex h-full flex-col gap-5 md:p-6"
      }
    >
      {tv ? <AtualizarSozinho /> : null}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("Painel de consultoria")}</h1>
          <p className="text-sm text-muted-foreground">
            {t("O funil de hoje, os prazos de cada etapa e o que agir primeiro.")}
          </p>
        </div>
        <div className="flex gap-4 text-sm font-medium text-primary">
          <Link href={tv ? `/app/metrics/consultoria?funil=${funilId}` : `${endereco(funilId)}&modo=tv`}>
            {tv ? t("Sair do modo TV") : t("Abrir modo TV")}
          </Link>
          <Link href="/app/metrics">{t("Voltar ao Desempenho")}</Link>
        </div>
      </header>

      {funis.length > 1 ? (
        <nav aria-label={t("Funil")} className="flex flex-wrap gap-2">
          {funis.map((f) => (
            <Link
              key={f.id}
              href={endereco(f.id)}
              aria-current={f.id === funilId ? "page" : undefined}
              className={`rounded-md border px-3 py-1.5 text-sm ${
                f.id === funilId ? "border-primary bg-muted font-medium" : "border-border"
              }`}
            >
              {f.name}
            </Link>
          ))}
        </nav>
      ) : null}

      {dados.truncado ? (
        <p role="status" className="text-sm text-warning-fg">
          {t("Há mais negócios do que o painel lê de uma vez: os números são um recorte.")}
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-3">
        {totais.map(([rotulo, valor]) => (
          <div key={rotulo} className={CAIXA}>
            <p className="text-sm text-muted-foreground">{rotulo}</p>
            <p className="text-3xl font-semibold tabular-nums">{valor}</p>
          </div>
        ))}
      </div>
      {semChance > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("Fora do valor esperado, por falta de chance na etapa:")} {semChance}
        </p>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{t("Funil")}</h2>
        <div className="flex gap-3 overflow-x-auto pb-2">
          {painel.caixas.map((c) => (
            <div key={c.id} data-etapa={c.nome} className={`${CAIXA} min-w-52 flex-1`}>
              <p className="truncate text-xs font-semibold uppercase text-muted-foreground">{c.nome}</p>
              <p className="text-3xl font-semibold tabular-nums">{c.quantidade}</p>
              <p className="text-sm">{dinheiro(c.valor)}</p>
              <ul className="mt-3 flex flex-wrap gap-3 text-sm tabular-nums">
                {SEMAFOROS.filter((s) => s !== "sem_prazo" || c.semaforos[s] > 0).map((s) => (
                  <li key={s} title={t(NOME_DA_COR[s])} className="flex items-center gap-1">
                    <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${COR[s]}`} />
                    <span className="sr-only">{t(NOME_DA_COR[s])}</span>
                    {c.semaforos[s]}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">
                {c.prazoHoras
                  ? `${t("Prazo em dias")}: ${Math.round(c.prazoHoras / 24)}`
                  : t("Etapa sem prazo configurado")}
                {c.medianaHoras !== null
                  ? ` · ${t("Mediana de dias na etapa")}: ${Math.floor(c.medianaHoras / 24)}`
                  : ""}
              </p>
            </div>
          ))}
        </div>
        <ul className="flex flex-wrap gap-4 text-xs text-muted-foreground">
          {SEMAFOROS.map((s) => (
            <li key={s} className="flex items-center gap-1">
              <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${COR[s]}`} />
              {t(NOME_DA_COR[s])}
            </li>
          ))}
        </ul>
      </section>

      <div className="grid gap-3 sm:grid-cols-4">
        {pendencias.map(([rotulo, n]) => (
          <div key={rotulo} className={CAIXA}>
            <p className="text-sm text-muted-foreground">{rotulo}</p>
            <p className="text-2xl font-semibold tabular-nums">{n}</p>
          </div>
        ))}
      </div>

      <section className={CAIXA}>
        <h2 className="text-lg font-semibold">{t("Agir hoje")}</h2>
        {painel.fila.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("Nada urgente neste funil.")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {painel.fila.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${COR[i.semaforo]}`} />
                <Link href={`/app/leads/${i.id}`} className="font-medium underline-offset-4 hover:underline">
                  {i.titulo}
                </Link>
                <span className="text-muted-foreground">
                  {i.etapa} · {t("Dias na etapa")}: {i.dias} ·{" "}
                  {(i.responsavelId && responsaveis[i.responsavelId]) || t("Sem atendente")}
                </span>
                <span className={`ml-auto ${i.tarefaAtrasada ? "text-destructive" : ""}`}>
                  {i.proximaTarefa ?? t("Sem próxima tarefa")}
                  {i.tarefaAtrasada ? ` (${t("atrasada")})` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="grid gap-3 md:grid-cols-2">
        <section className={CAIXA}>
          <h2 className="text-lg font-semibold">{t("Resultado do mês")}</h2>
          <dl className="grid grid-cols-2 gap-1 text-sm tabular-nums">
            <dt>{t("Ganhos")}</dt>
            <dd>
              {mes.ganhos} · {dinheiro(mes.valorGanho)}
            </dd>
            <dt>{t("Perdidos")}</dt>
            <dd>{mes.perdidos}</dd>
            <dt>{t("Taxa de conversão")}</dt>
            <dd>{mes.conversao === null ? "—" : `${mes.conversao}%`}</dd>
          </dl>
          {mes.motivos.length > 0 ? (
            <>
              <h3 className="mt-3 text-sm font-semibold">{t("Motivos de perda")}</h3>
              <ul className="text-sm">
                {mes.motivos.map((m) => (
                  <li key={m.motivo}>
                    {m.motivo === ""
                      ? t("Sem motivo")
                      : rotuloDoMotivoDePerda(m.motivo) === m.motivo
                        ? m.motivo
                        : t(rotuloDoMotivoDePerda(m.motivo))}
                    : {m.quantidade}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>

        <section className={CAIXA}>
          <h2 className="text-lg font-semibold">{t("Previsão")}</h2>
          {previsao.meses.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("Sem negócios com data prevista e chance na etapa.")}
            </p>
          ) : (
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th>{t("Mês")}</th>
                  <th>{t("Valor único")}</th>
                  <th>{t("Mensalidade")}</th>
                </tr>
              </thead>
              <tbody>
                {previsao.meses.slice(0, 6).map((f) => (
                  <tr key={`${f.moeda}-${f.mes}`}>
                    <td>
                      {f.mes.slice(5)}/{f.mes.slice(0, 4)}
                    </td>
                    <td>{formatValorDoNegocio(f.unico.ponderado_cents, f.moeda, { semCentavos: true })}</td>
                    <td>{formatValorDoNegocio(f.recorrente_mensal.ponderado_cents, f.moeda, { semCentavos: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  );
}
