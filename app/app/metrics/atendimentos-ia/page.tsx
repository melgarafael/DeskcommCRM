import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import {
  canaisDeAtendimentos,
  lerAtendimentos,
  MAXIMO_DIAS,
  periodoDeAtendimentos,
  type CanalDoRelatorio,
  type DiaDeAtendimentos,
} from "@/lib/reports/atendimentos-ia";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Atendimentos da IA" };

const classeDoCampo = "h-10 w-full rounded-md border bg-background px-3 text-sm";

export default async function AtendimentosDaIa({
  searchParams,
}: {
  searchParams: Promise<{ de?: string | string[]; ate?: string | string[]; canal?: string | string[] }>;
}) {
  const usuario = await requireAuth();
  const t = (texto: string) => traduzir(texto, usuario.idioma);
  const idioma = tagDeIdioma(usuario.idioma);
  const numero = new Intl.NumberFormat(idioma);
  const percentual = new Intl.NumberFormat(idioma, { style: "percent", maximumFractionDigits: 1 });
  const dataCurta = new Intl.DateTimeFormat(idioma, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
  const org = await resolveActiveOrg(usuario);
  if (!org || !roleAtLeast(org.role, "manager")) redirect("/app/metrics");

  const params = await searchParams;
  const periodo = periodoDeAtendimentos(params.de, params.ate, org.timezone);
  let canais: CanalDoRelatorio[] = [];
  let selecionado = "";
  let dias: DiaDeAtendimentos[] = [];
  let erro: string | undefined;
  try {
    const pool = getRequestPool();
    canais = await canaisDeAtendimentos(pool, org.orgId);
    const ativos = canais.filter((canal) => !canal.arquivado);
    selecionado = typeof params.canal === "string" ? params.canal : ativos.length === 1 ? (ativos[0]?.id ?? "") : "";
    const ids = selecionado ? canais.filter((canal) => canal.id === selecionado).map((canal) => canal.id)
      : ativos.map((canal) => canal.id);
    if (!periodo.valido) erro = t("Escolha datas válidas em um período de até {dias} dias.").replace("{dias}", String(MAXIMO_DIAS));
    else if ((selecionado && ids.length === 0) || Array.isArray(params.canal)) erro = t("Escolha um canal da lista.");
    else dias = await lerAtendimentos(pool, org.orgId, ids, periodo);
  } catch (error) {
    logger.warn("Não foi possível consultar o relatório de atendimentos da IA", {
      organization_id: org.orgId, erro: error instanceof Error ? error.name : typeof error,
    });
    erro = t("Não foi possível carregar o relatório agora. Tente aplicar os filtros novamente.");
  }

  const totais = dias.reduce(
    (soma, dia) => ({
      total: soma.total + dia.total,
      matricula: soma.matricula + dia.matricula,
      semTema: soma.semTema + dia.semTema,
      experimentais: soma.experimentais + dia.experimentais,
    }),
    { total: 0, matricula: 0, semTema: 0, experimentais: 0 },
  );
  const maximo = Math.max(1, ...dias.map((dia) => dia.total));

  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 p-4 md:p-6">
      <header className="space-y-2">
        <Link href="/app/metrics" className="text-sm font-medium text-primary hover:underline">← {t("Desempenho")}</Link>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Atendimentos da IA")}</h1>
        <p className="text-sm text-muted-foreground">{t("Conversas respondidas pela IA no WhatsApp e procura por matrícula no período.")}</p>
      </header>

      <form method="get" className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-[1fr_1fr_1.5fr_auto] sm:items-end">
        <label className="min-w-0 space-y-1 text-sm font-medium">
          <span>{t("Data inicial")}</span>
          <input type="date" name="de" defaultValue={periodo.inicio} className={classeDoCampo} required />
        </label>
        <label className="min-w-0 space-y-1 text-sm font-medium">
          <span>{t("Data final")}</span>
          <input type="date" name="ate" defaultValue={periodo.fim} className={classeDoCampo} required />
        </label>
        <label className="min-w-0 space-y-1 text-sm font-medium">
          <span>{t("WhatsApp")}</span>
          <select name="canal" defaultValue={selecionado} className={classeDoCampo}>
            <option value="">{t("Todos os números ativos")}</option>
            {canais.map((canal) => (
              <option key={canal.id} value={canal.id}>{canal.nome}{canal.arquivado ? " (" + t("arquivado") + ")" : ""}</option>
            ))}
          </select>
        </label>
        <button type="submit" className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90">
          Aplicar
        </button>
      </form>

      {erro ? <p role="alert" className="rounded-lg border p-4 text-sm">{erro}</p> : (totais.total > 0 || totais.experimentais > 0) ? (
        <>
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border bg-card p-4">
              <dt className="text-sm font-medium text-muted-foreground">{t("Conversas atendidas pela IA")}</dt>
              <dd className="mt-1 text-3xl font-semibold tabular-nums">{numero.format(totais.total)}</dd>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <dt className="text-sm font-medium text-muted-foreground">{t("Procura por matrícula")}</dt>
              <dd className="mt-1 text-3xl font-semibold tabular-nums text-primary">{numero.format(totais.matricula)}</dd>
              {totais.total > 0 && <dd className="mt-1 text-sm text-muted-foreground">{percentual.format(totais.matricula / totais.total)} {t("das atendidas")}</dd>}
            </div>
            <div className="rounded-xl border bg-card p-4">
              <dt className="text-sm font-medium text-muted-foreground">{t("Aulas experimentais agendadas pela IA")}</dt>
              <dd className="mt-1 text-3xl font-semibold tabular-nums">{numero.format(totais.experimentais)}</dd>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <dt className="text-sm font-medium text-muted-foreground">{t("Conversas sem tema registrado")}</dt>
              <dd className="mt-1 text-3xl font-semibold tabular-nums">{numero.format(totais.semTema)}</dd>
            </div>
          </dl>

          <section className="rounded-xl border bg-card" aria-labelledby="titulo-por-dia">
            <h2 id="titulo-por-dia" className="px-4 py-3 text-base font-semibold">{t("Atendimentos por dia")}</h2>
            <div className="overflow-x-auto">
              <table className="w-full table-fixed text-xs sm:table-auto sm:text-sm">
                <thead className="border-y bg-muted/50">
                  <tr>
                    <th scope="col" className="px-2 py-2 text-left font-medium sm:px-4">{t("Data")}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium sm:px-3">{t("Atendidas")}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium sm:px-3">{t("Matrícula")}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium sm:px-3">
                      <span className="sm:hidden">{t("Aulas")}</span>
                      <span className="hidden sm:inline">{t("Experimentais")}</span>
                    </th>
                    <th scope="col" className="hidden px-4 py-2 text-left font-medium sm:table-cell">{t("Volume e matrículas")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {dias.map((dia) => (
                    <tr key={dia.data}>
                      <th scope="row" className="whitespace-nowrap px-2 py-2 text-left font-normal sm:px-4">
                        <time dateTime={dia.data}>{dataCurta.format(new Date(dia.data))}</time>
                      </th>
                      <td className="px-2 py-2 text-right tabular-nums sm:px-3">{numero.format(dia.total)}</td>
                      <td className="px-2 py-2 text-right font-medium tabular-nums text-primary sm:px-3">{numero.format(dia.matricula)}</td>
                      <td className="px-2 py-2 text-right tabular-nums sm:px-3">{numero.format(dia.experimentais)}</td>
                      <td className="hidden w-[45%] px-4 py-2 sm:table-cell">
                        {dia.total > 0 && (
                          <div aria-hidden="true" className="h-2.5 overflow-hidden rounded bg-primary/20" style={{ width: `${dia.total / maximo * 100}%` }}>
                            <div className="h-full bg-primary" style={{ width: `${dia.matricula / dia.total * 100}%` }} />
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <p className="rounded-lg border p-4 text-sm">
          {canais.length > 0 ? t("Nenhum atendimento ou agendamento pela IA neste período e WhatsApp.") : t("Nenhum número de WhatsApp disponível para consultar.")}
        </p>
      )}

      <details className="rounded-xl border bg-card px-4 py-3 text-sm">
        <summary className="cursor-pointer font-medium">{t("Como as conversas são contadas?")}</summary>
        <p className="mt-2 text-muted-foreground">
          {t("Cada conversa conta uma vez no período, no dia da primeira resposta enviada com sucesso pela IA dentro dele.")} {" "}
          {t("A procura por matrícula usa os temas registrados no atendimento, como interesse em matrícula, aula experimental, planos, valores e horários para novos alunos.")} {" "}
          {t("Conversas sem tema entram apenas no total de atendidas.")}
        </p>
        <p className="mt-2 text-muted-foreground">
          {t("As aulas experimentais são contadas no dia em que a IA fez a reserva, incluindo as realizadas e as faltas. Reservas manuais, pendentes e canceladas ficam fora.")}
        </p>
        <p className="mt-2 text-muted-foreground">{t("As duas datas são incluídas. Fuso horário {fuso}.").replace("{fuso}", periodo.fuso)}</p>
      </details>
    </main>
  );
}
