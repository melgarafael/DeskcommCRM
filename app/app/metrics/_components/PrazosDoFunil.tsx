/**
 * «Prazos do funil» — seção do Desempenho: semáforo do prazo por etapa e as
 * pendências, um funil por vez (`?funil=`). Só leitura.
 *
 * Falha de leitura vira aviso na própria seção: ela não derruba o Desempenho.
 */
import { randomUUID } from "node:crypto";
import Link from "next/link";

import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { lerPrazosDoFunil } from "@/lib/metrics/ler-prazos-do-funil";
import { SEMAFOROS, type CaixaDaEtapa, type Semaforo, diasEHoras } from "@/lib/metrics/prazos-do-funil";
import { formatSomaPorMoeda, formatValorDoNegocio } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";

const COR: Record<Semaforo, string> = {
  verde: "bg-success",
  amarelo: "bg-warning",
  vermelho: "bg-destructive",
  estourado: "bg-destructive ring-2 ring-destructive ring-offset-2 ring-offset-surface",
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

export async function PrazosDoFunil({
  organizationId,
  funilPedido,
  idioma,
}: {
  organizationId: string;
  funilPedido: string | undefined;
  idioma: Idioma;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const db = await createClient();

  let funis: Array<{ id: string; name: string; is_default: boolean }> = [];
  let funilId = "";
  let dados: Awaited<ReturnType<typeof lerPrazosDoFunil>> | null = null;
  try {
    const { data, error } = await db
      .from("crm_pipelines")
      .select("id, name, is_default")
      .eq("organization_id", organizationId)
      .eq("is_archived", false)
      .order("position");
    if (error) throw new Error(error.message);
    funis = (data ?? []) as typeof funis;
    const funil =
      funis.find((f) => f.id === funilPedido) ?? funis.find((f) => f.is_default) ?? funis[0];
    if (!funil) return null;
    funilId = funil.id;
    dados = await lerPrazosDoFunil(db, { organizationId, pipelineId: funilId, agora: new Date() });
  } catch (erro) {
    logger.error("prazos_do_funil_falhou", {
      request_id: randomUUID(),
      organization_id: organizationId,
      err: String(erro),
    });
  }

  const dinheiro = (soma: ReadonlyMap<string, number>) =>
    formatSomaPorMoeda(soma, (c, m) => formatValorDoNegocio(c, m, { semCentavos: true })) || "—";

  const desenharCaixa = (c: CaixaDaEtapa, nome: string) => (
    <div key={c.id ?? "fora"} data-etapa={nome} className={`${CAIXA} min-w-52 flex-1`}>
      <p className="truncate text-xs font-semibold uppercase text-muted-foreground">{nome}</p>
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
          ? `${t("Prazo na etapa")}: ${diasEHoras(c.prazoHoras)}`
          : t("Etapa sem prazo configurado")}
        {c.medianaHoras !== null
          ? ` · ${t("Mediana na etapa")}: ${diasEHoras(c.medianaHoras)}`
          : ""}
      </p>
    </div>
  );

  return (
    <section data-testid="prazos-do-funil" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("Prazos do funil")}</h2>
        <Link href="/app/radar" className="text-sm font-medium text-primary">
          {t("Ver no Radar o que agir primeiro")}
        </Link>
      </div>

      {funis.length > 1 ? (
        <nav aria-label={t("Funil")} className="flex flex-wrap gap-2">
          {funis.map((f) => (
            <Link
              key={f.id}
              href={`/app/metrics?funil=${encodeURIComponent(f.id)}`}
              scroll={false}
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

      {!dados ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("Não foi possível ler os prazos do funil agora.")}
        </p>
      ) : (
        <>
          {dados.truncado ? (
            <p role="status" className="text-sm text-warning-fg">
              {t("Há mais negócios do que é lido de uma vez: os números são um recorte.")}
            </p>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                [t("Negócios abertos"), String(dados.abertos)],
                [t("Valor dos negócios abertos"), dinheiro(dados.valor)],
              ] as const
            ).map(([rotulo, valor]) => (
              <div key={rotulo} className={CAIXA}>
                <p className="text-sm text-muted-foreground">{rotulo}</p>
                <p className="text-3xl font-semibold tabular-nums">{valor}</p>
              </div>
            ))}
          </div>
          <div className="flex gap-3 overflow-x-auto pb-2">
            {dados.caixas.map((c) => desenharCaixa(c, c.nome))}
            {dados.foraDasEtapas ? desenharCaixa(dados.foraDasEtapas, t("Fora das etapas")) : null}
          </div>
          <ul className="flex flex-wrap gap-4 text-xs text-muted-foreground">
            {SEMAFOROS.map((s) => (
              <li key={s} className="flex items-center gap-1">
                <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${COR[s]}`} />
                {t(NOME_DA_COR[s])}
              </li>
            ))}
          </ul>
          <div className="grid gap-3 sm:grid-cols-4">
            {(
              [
                [t("Prazo estourado"), dados.estourados],
                [t("Sem próxima tarefa"), dados.semProximaTarefa],
                [t("Tarefa atrasada"), dados.comTarefaAtrasada],
                [t("Sem valor"), dados.semValor],
              ] as const
            ).map(([rotulo, n]) => (
              <div key={rotulo} className={CAIXA}>
                <p className="text-sm text-muted-foreground">{rotulo}</p>
                <p className="text-2xl font-semibold tabular-nums">{n}</p>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
