"use client";

import { useT } from "@/hooks/i18n/useT";
import { useState } from "react";

import { PedirAEquipe } from "@/components/trabalhadores/PedirAEquipe";
import { Button } from "@/components/ui/button";
import { useAttendantMetrics, type AttendantMetric, type AttendantMetrics } from "@/hooks/metrics/useAttendantMetrics";
import { EmptyState } from "@/components/empty/EmptyState";
import { Skeleton } from "@/components/ui/skeleton";
import { formatarDuracao } from "@/lib/metrics/canais";
import { MS_POR_DIA, datasDaJanela, type DiasDoPeriodo, type JanelaIso } from "@/lib/metrics/periodo-do-desempenho";
import { urlDaExportacao } from "@/lib/relatorios/vendas-csv";
import { DownloadSimple, WarningOctagon } from "@/lib/ui/icons";
import { AtritoPanel } from "./AtritoPanel";
import { CanaisPanel } from "./CanaisPanel";
import { ContatosNovosPanel } from "./ContatosNovosPanel";
import { MetaDoMesPanel, type EstadoDaMeta } from "./MetaDoMesPanel";
import { PerdasPanel } from "./PerdasPanel";
import { PeriodoDoDesempenho } from "./PeriodoDoDesempenho";
import { PrevisaoPanel } from "./PrevisaoPanel";
import { SeriePanel } from "./SeriePanel";
import { type FunilDaSerie } from "@/hooks/metrics/useSerieTemporal";
import { useMetasDoMes } from "@/hooks/metrics/useMetasDoMes";
import { janelaDoMes, mesLocal } from "@/lib/metas/periodo";
import { useTeamMembers } from "@/hooks/team/useTeamMembers";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

const ALL = "__all__";

/**
 * Célula de número que, no celular, vira "Rótulo valor" dentro do cartão: o
 * cabeçalho some abaixo de `md` e o rótulo vem do `data-rotulo` da própria
 * célula. Só classes `max-md:` — no computador é a tabela de sempre.
 */
const CELULA_DE_NUMERO = "text-right tabular-nums max-md:p-0 max-md:text-left max-md:before:mr-1 max-md:before:text-muted-foreground max-md:before:content-[attr(data-rotulo)]";

function attendantLabel(a: AttendantMetric, t: (texto: string) => string): string {
  return rotuloDoMembro({ full_name: a.name, email: a.email, user_id: a.user_id }, t);
}

interface Props {
  canCompare: boolean;
  currentUserId: string;
  fuso: string;
  /**
   * Os funis da organização, para o recorte dos ganhos (#4918). Vêm do
   * componente de SERVIDOR, como no Kanban: `GET /api/v1/pipelines` exige
   * manager+ e `/app/metrics` é de qualquer papel — um agent que pedisse a
   * lista por ali levaria 403 e ficaria sem o seletor.
   */
  funis: FunilDaSerie[];
}

export function MetricsClient({ canCompare, currentUserId, fuso, funis }: Props) {
  const t = useT();
  const [owner, setOwner] = useState<string>(ALL);
  const selectedOwner = owner === ALL ? null : owner;
  const [periodo, setPeriodo] = useState<{ dias: DiasDoPeriodo; janela: JanelaIso } | null>(null);
  const [reinicio, setReinicio] = useState(0);
  // O que a tela mostra sem datas escolhidas, em dias civis da empresa: vai no pedido à equipe de IA.
  const [ultimos30Dias] = useState(() => {
    const to = new Date();
    return datasDaJanela({ from: new Date(to.getTime() - 29 * MS_POR_DIA), to }, fuso);
  });
  const { data, isLoading, isError, isFetching, refetch } =
    useAttendantMetrics(selectedOwner, periodo?.janela ?? null, reinicio);
  const metrics = isError ? undefined : data?.data;
  // Sem datas escolhidas, o relógio do servidor define os últimos 30 dias.
  // Se a leitura por atendente falhar, as outras rotas ainda podem consultar
  // seus últimos 30 dias como faziam antes de compartilhar a janela.
  const janela = periodo?.janela ?? metrics?.window ?? (isLoading ? undefined : null);
  // Opções do filtro: só manager+ (a rota /team é manager+). Agent nem vê o filtro.
  const team = useTeamMembers({ enabled: canCompare });

  // A meta é MENSAL e a janela é o mês corrente de quem está olhando a tela
  // (o mês é o dele, não um instante UTC — ver `lib/metas/periodo.ts`). Fixada
  // uma vez por montagem: remontar a cada render refaria o pedido sem mudança
  // nenhuma de dado.
  const [janelaDaMeta] = useState(() => janelaDoMes(mesLocal()));
  const metasDoMes = useMetasDoMes(janelaDaMeta);
  // #4796: a meta do vendedor precisa de NOME no painel. A lista da equipe é a
  // mesma que o filtro de atendente já carrega; quem não pode vê-la (agent) cai
  // no rótulo genérico "Vendedor", porque o número continua valendo.
  const nomesDaEquipe = Object.fromEntries(
    (team.data?.data ?? []).map((membro) => [
      membro.user_id,
      rotuloDoMembro(
        { full_name: membro.full_name, email: membro.email, user_id: membro.user_id },
        t,
      ),
    ]),
  );
  const estadoDaMeta: EstadoDaMeta = metasDoMes.isLoading
    ? "carregando"
    : metasDoMes.isError || !metasDoMes.data
      ? "erro"
      : metasDoMes.data.data.motivo === "sem_meta"
        ? "vazio"
        : "ok";

  return (
    <div className="flex flex-col gap-6">
      <PeriodoDoDesempenho
        fuso={fuso}
        aplicado={periodo?.dias ?? null}
        onApply={(dias, janelaAplicada) => setPeriodo({ dias, janela: janelaAplicada })}
        onClear={() => {
          setPeriodo(null);
          setReinicio((anterior) => anterior + 1);
        }}
      />
      {canCompare ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-muted-foreground">{t("Atendente")}</span>
          <Select value={owner} onValueChange={setOwner}>
            <SelectTrigger className="w-full max-w-64" aria-label={t("Atendente")}>
              <SelectValue placeholder={t("Todos os atendentes")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("Todos os atendentes")}</SelectItem>
              {(team.data?.data ?? [])
                .filter((m) => m.role !== "viewer")
                .map((m) => (
                  <SelectItem key={m.user_id} value={m.user_id}>
                    {rotuloDoMembro(m, t)}
                    {m.user_id === currentUserId ? ` ${t("(você)")}` : ""}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            disabled={!metrics || isFetching}
            onClick={() => {
              if (metrics) window.location.href = urlDaExportacao(metrics.owner_user_id, metrics.window);
            }}
          >
            <DownloadSimple size={16} weight="bold" aria-hidden />
            <span>{t("Exportar vendas")}</span>
          </Button>
          <PedirAEquipe de="metricas" periodo={periodo?.dias ?? ultimos30Dias} />
        </div>
      ) : null}

      {/* Acima do funil e da performance de propósito: é o número do sistema
          inteiro, ao qual as métricas de área se subordinam (doutrina §3.6).
          Não filtra por atendente — atrito é propriedade do sistema, e quebrá-lo
          por pessoa convida a otimização local que degrada o todo. */}
      <AtritoPanel podeEditarRegua={canCompare} janela={janela} />

      {/* Relatório "Perdas" (#1537): manager+, porque é o funil inteiro — o
          mesmo critério do /metrics para quem compara. */}
      {canCompare && <PerdasPanel janela={janela} />}

      {/* Previsão ponderada do funil (issue #1535): por mês × moeda, com os
          baldes "sem data" e "sem probabilidade" à parte. Depois do atrito de
          propósito — é o número da EQUIPE comercial, que se subordina ao do
          sistema inteiro acima. */}
      <PrevisaoPanel />

      {/* A meta do mês (issue #3025, fatia 1) logo acima do funil: é o ALVO, e
          as barras do funil abaixo são o caminho até ele. O denominador é da
          empresa (não do atendente filtrado), então este painel não segue o
          `Select` — o alvo é um só, e o realizado é o que a empresa fechou.
          `canCompare` (manager+) abre a porta do cadastro, a mesma régua da
          action. */}
      <MetaDoMesPanel
        estado={estadoDaMeta}
        periodo={metasDoMes.data?.data.periodo ?? null}
        metas={metasDoMes.data?.data.metas ?? []}
        podeConfigurar={canCompare}
        valores={metasDoMes.data?.data.valores_do_periodo ?? null}
        nomes={nomesDaEquipe}
      />

      {isLoading ? (
        <div aria-busy="true" aria-label={t("Carregando o desempenho")} className="flex flex-col gap-2">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : metrics ? (
        <ResultadosPorAtendente
          metrics={metrics}
          canCompare={canCompare}
          currentUserId={currentUserId}
        />
      ) : (
        <EmptyState
          icon={WarningOctagon}
          headline={t("Não consegui carregar o desempenho")}
          subcopy="Tente novamente ou escolha um período menor."
          primary={{ label: t("Tentar de novo"), onClick: () => void refetch() }}
        />
      )}

      {/* Contatos novos (#5627): a ENTRADA do período, por anúncio de primeiro
          toque. Fica ao lado do "Por canal" porque é a mesma janela e a mesma
          pergunta de operação — quantos chegaram e por onde. */}
      <ContatosNovosPanel janela={janela} />

      {/* Relatório "Por canal" (issue #2390): o mesmo corte de período e de
          atendente da página, agora pelo NÚMERO — a unidade de trabalho da
          operação (rodízio #1330). Fora do filtro de atendente a RLS é quem
          escopa: agent vê as próprias conversas, manager+ a organização. */}
      <CanaisPanel owner={selectedOwner} janela={janela} />
      <SeriePanel funis={funis} janela={janela} />
    </div>
  );
}


function ResultadosPorAtendente({
  metrics,
  canCompare,
  currentUserId,
}: {
  metrics: AttendantMetrics;
  canCompare: boolean;
  currentUserId: string;
}) {
  const t = useT();
  const funnelTotal = metrics.funnel.reduce((acc, etapa) => acc + etapa.count, 0);
  // #4918: os dois campos novos podem faltar num servidor ainda sem a migration
  // 9671 — o painel degrada para "nada a mostrar", nunca quebra a tela inteira.
  // Sem `canCompare` (papel agent) a rota não recebe `owner`, e a função do
  // banco só zera `no_owner`/`ai_agents` quando recebe — os dois blocos chegam
  // com números da ORGANIZAÇÃO. «Sua performance» é só a linha do atendente.
  const semDono = (canCompare ? metrics.no_owner : null) ?? { won: 0, lost: 0 };
  const agentes = (canCompare ? metrics.ai_agents : null) ?? [];
  const maxCount = Math.max(1, ...metrics.funnel.map((etapa) => etapa.count));

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {t("Funil atual")} {metrics.owner_user_id ? t("do atendente") : ""} · {funnelTotal}{" "}
            {funnelTotal === 1 ? t("aberto") : t("abertos")}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {metrics.funnel.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("Nenhuma etapa configurada.")}</p>
          ) : (
            metrics.funnel.map((s) => (
              <div key={s.stage_id} className="flex items-center gap-3">
                <span className="w-24 shrink-0 truncate text-sm md:w-40">{s.stage_name}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary transition-[width]"
                    style={{ width: `${(s.count / maxCount) * 100}%` }}
                  />
                </div>
                <span className="w-8 shrink-0 text-right text-sm tabular-nums">{s.count}</span>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {canCompare ? t("Performance por atendente") : t("Sua performance")}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {metrics.attendants.length === 0 && semDono.won + semDono.lost === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("Sem atividade no período (ganhos/perdidos, conversas ou respostas).")}
            </p>
          ) : (
            <Table className="max-md:block">
              <TableHeader className="max-md:hidden">
                <TableRow>
                  <TableHead>{t("Atendente")}</TableHead>
                  <TableHead className="text-right">{t("Ganhos")}</TableHead>
                  {/* #4918: a parte do agente de IA DENTRO dos ganhos da linha —
                      subset de «Ganhos», nunca um pote separado. */}
                  <TableHead className="text-right">{t("Com agente de IA")}</TableHead>
                  <TableHead className="text-right">{t("Perdidos")}</TableHead>
                  <TableHead className="text-right">{t("Conversas")}</TableHead>
                  <TableHead className="text-right">{t("1ª resposta (média / mediana)")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="max-md:block">
                {metrics.attendants.map((a) => (
                  <TableRow
                    key={a.user_id}
                    className="max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:py-2"
                  >
                    <TableCell className="font-medium max-md:col-span-2 max-md:p-0">
                      {attendantLabel(a, t)}
                      {a.user_id === currentUserId ? (
                        <span className="text-muted-foreground"> {t("(você)")}</span>
                      ) : null}
                    </TableCell>
                    <TableCell data-rotulo={t("Ganhos")} className={CELULA_DE_NUMERO}>
                      {a.won}
                    </TableCell>
                    <TableCell data-rotulo={t("Com agente de IA")} className={CELULA_DE_NUMERO}>
                      {a.won_with_agent}
                    </TableCell>
                    <TableCell data-rotulo={t("Perdidos")} className={CELULA_DE_NUMERO}>
                      {a.lost}
                    </TableCell>
                    <TableCell data-rotulo={t("Conversas")} className={CELULA_DE_NUMERO}>
                      {a.conversations_handled}
                    </TableCell>
                    <TableCell
                      data-rotulo={t("1ª resposta (média / mediana)")}
                      className={`${CELULA_DE_NUMERO} max-md:col-span-2`}
                    >
                      {formatarDuracao(a.avg_first_response_seconds)} ·{" "}
                      {formatarDuracao(a.median_first_response_seconds)}
                    </TableCell>
                  </TableRow>
                ))}
                {/* #4918: fechado sem dono nenhum. A linha existe para o número
                    não sumir: antes ele era descartado sem aparecer em lugar
                    nenhum, e a soma das partes não fechava com o total. */}
                {semDono.won + semDono.lost > 0 ? (
                  <TableRow
                    data-testid="linha-sem-atendente"
                    className="text-muted-foreground max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:py-2"
                  >
                    <TableCell className="font-medium max-md:col-span-2 max-md:p-0">
                      {t("Sem atendente")}
                    </TableCell>
                    <TableCell data-rotulo={t("Ganhos")} className={CELULA_DE_NUMERO}>
                      {semDono.won}
                    </TableCell>
                    <TableCell data-rotulo={t("Com agente de IA")} className={CELULA_DE_NUMERO}>
                      {"—"}
                    </TableCell>
                    <TableCell data-rotulo={t("Perdidos")} className={CELULA_DE_NUMERO}>
                      {semDono.lost}
                    </TableCell>
                    <TableCell data-rotulo={t("Conversas")} className={CELULA_DE_NUMERO}>
                      {"—"}
                    </TableCell>
                    <TableCell
                      data-rotulo={t("1ª resposta (média / mediana)")}
                      className={`${CELULA_DE_NUMERO} max-md:col-span-2`}
                    >
                      {"—"}
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* #4918 — o quadro irmão que a issue pediu: o ganho de quem fechou o
          negócio sendo AGENTE (`owner_kind = 'ai'`). Antes essa linha não existia
          em conta nenhuma; agora tem nome e número, sem rateio em atendente. */}
      {agentes.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("Performance por agente de IA")}</CardTitle>
          </CardHeader>
          <CardContent>
            <Table className="max-md:block">
              <TableHeader className="max-md:hidden">
                <TableRow>
                  <TableHead>{t("Agente de IA")}</TableHead>
                  <TableHead className="text-right">{t("Ganhos")}</TableHead>
                  <TableHead className="text-right">{t("Perdidos")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="max-md:block">
                {agentes.map((agente) => (
                  <TableRow
                    key={agente.agent_id}
                    data-testid="linha-do-agente"
                    className="max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:py-2"
                  >
                    <TableCell className="font-medium max-md:col-span-2 max-md:p-0">
                      {agente.name ?? t("Agente de IA")}
                    </TableCell>
                    <TableCell data-rotulo={t("Ganhos")} className={CELULA_DE_NUMERO}>
                      {agente.won}
                    </TableCell>
                    <TableCell data-rotulo={t("Perdidos")} className={CELULA_DE_NUMERO}>
                      {agente.lost}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="mt-2 text-xs text-muted-foreground">
              {t(
                "Negócios em que o agente de IA é o dono no fechamento. Ganhos em que ele trabalhou a conversa de um atendente aparecem em «Com agente de IA», na tabela acima.",
              )}
            </p>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}

