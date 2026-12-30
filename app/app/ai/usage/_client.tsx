"use client";
import { useSearchParams } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAiUsage, type AiUsageFilters } from "@/hooks/ai/useAiUsage";
import { UsageFilters, type UsageFiltersAgent } from "@/components/ai/UsageFilters";
import { UsageChart } from "@/components/ai/UsageChart";
import { formatCentsUSD } from "@/lib/money";
import { avisoDaTaxaDePassagens } from "@/lib/metrics/aviso-do-registro-de-passagens";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";

interface Props {
  agents: UsageFiltersAgent[];
  initial: {
    agent_id?: string;
    invocation_kind?: string;
    from?: string;
    to?: string;
  };
}

/** Custo por turno costuma ficar abaixo de um centavo: duas casas mostrariam US$ 0,00. */
function formatCentsUSDFino(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 4,
  });
}

function StatCard({
  label,
  value,
  aviso,
  hint,
}: {
  label: string;
  value: string;
  /** Ressalva do próprio número, logo abaixo dele. */
  aviso?: string | null;
  hint?: string;
}) {
  return (
    <Card className="p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight">{value}</p>
      {aviso && <p className="mt-1 text-xs">{aviso}</p>}
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </Card>
  );
}

function StatSkeletons() {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: 7 }).map((_, i) => (
        <Card key={i} className="p-4">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="mt-2 h-8 w-32" />
        </Card>
      ))}
    </div>
  );
}

function ChartSkeletons() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="rounded-lg border bg-card p-4">
          <Skeleton className="h-3 w-32" />
          <Skeleton className="mt-4 h-[200px] w-full" />
        </div>
      ))}
    </div>
  );
}

export function UsageDashboardClient({ agents, initial }: Props) {
  const t = useT();
  const tag = useTagDeIdioma();
  const searchParams = useSearchParams();

  const filters: AiUsageFilters = {
    agent_id: searchParams.get("agent_id") ?? undefined,
    invocation_kind: searchParams.get("invocation_kind") ?? undefined,
    from: searchParams.get("from") ?? undefined,
    to: searchParams.get("to") ?? undefined,
  };

  const q = useAiUsage(filters);
  // As opções de "Tipo de uso" vêm da mesma consulta SEM o filtro de tipo: o
  // `by_kind` da consulta filtrada só tem o tipo escolhido, e a lista encolheria
  // para ele. Sem filtro de tipo a chave é a mesma e o react-query não repete a ida.
  const semTipo = useAiUsage({ ...filters, invocation_kind: undefined });
  const kinds = Object.keys(semTipo.data?.by_kind ?? {});

  return (
    <div className="flex flex-col gap-6">
      <UsageFilters agents={agents} kinds={kinds} initial={initial} />

      {q.isLoading || !q.data ? (
        <>
          <StatSkeletons />
          <ChartSkeletons />
        </>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard
              label={t("Custo no período")}
              // DÓLAR: esta tela mostrava o MESMO número em duas moedas — o card de
              // orçamento logo acima em US$ e este StatCard em R$, dois centímetros abaixo.
              value={formatCentsUSD(q.data.totals.cost_cents)}
            />
            {/*
              O total de tokens do período (#6866): quem compra a IA dentro de um
              plano compra em tokens, e o número só existia ponto a ponto no
              gráfico. Entrada e saída vão no hint porque têm preços diferentes.
              A entrada já inclui a parte lida do cache.
            */}
            <StatCard
              label={t("Tokens no período")}
              value={q.data.totals.total_tokens.toLocaleString(tag)}
              hint={`${q.data.totals.input_tokens.toLocaleString(tag)} ${t("de entrada (com o cache)")} · ${(
                q.data.totals.total_tokens - q.data.totals.input_tokens
              ).toLocaleString(tag)} ${t("de saída")}`}
            />
            {/*
              Este card se chamava "Atendimentos com IA" e contava linhas de
              `llm_calls` — CHAMADAS ao modelo. Um turno do agente faz várias
              (ferramentas, classificadores), então o número inflava o volume de
              atendimento. Os turnos têm o card ao lado.
            */}
            <StatCard
              label={t("Chamadas de IA")}
              value={q.data.totals.invocations.toLocaleString(tag)}
              hint={t("cada resposta do agente pode fazer várias")}
            />
            {/*
              Turno = um job distinto com chamada `agent_turn` ou `followup_turn`
              (o follow-up, migration 9097) que deu certo, e
              o custo dele é o do job inteiro mesmo com filtro. `llm_calls.job_id`
              vira null quando a poda da fila apaga o job, então o turno antigo
              deixa de contar — o hint diz isso em vez de esconder.
            */}
            <StatCard
              label={t("Turnos do agente")}
              value={q.data.totals.agent_turns.toLocaleString(tag)}
              hint={
                q.data.totals.avg_cost_per_turn_cents === null
                  ? t("sem turnos no período")
                  : `${t("custo médio por turno:")} ${formatCentsUSDFino(q.data.totals.avg_cost_per_turn_cents)} · ${t("conta só os turnos que a fila ainda guarda (padrão: 90 dias)")}`
              }
            />
            <StatCard
              label={t("Taxa de cache")}
              // Sem chamada cacheável no recorte não há o que medir: "0%" leria
              // como cache quebrado, o falso alarme que o #4362 tira da tela.
              value={
                q.data.totals.cacheable_invocations === 0
                  ? "—"
                  : `${(q.data.totals.cache_hit_rate * 100).toLocaleString(tag, {
                      maximumFractionDigits: 1,
                    })}%`
              }
              hint={
                q.data.totals.cacheable_invocations === 0
                  ? t("nenhuma chamada no período passa do tamanho que o provedor guarda em cache")
                  : t(
                      "do texto das chamadas que o provedor guarda em cache (entrada ≥ 1.024 tokens); as menores ficam fora da conta",
                    )
              }
            />
            <StatCard
              label={t("Passaram para uma pessoa")}
              value={
                q.data.totals.handoff_rate === null
                  ? "—"
                  : `${(q.data.totals.handoff_rate * 100).toFixed(2)}%`
              }
              aviso={avisoDaTaxaDePassagens(
                q.data.totals.passagens_registro_desde,
                q.data.range,
                // Dia UTC, como o período e os gráficos desta tela.
                (iso) => new Date(iso).toLocaleDateString(tag, { timeZone: "UTC" }),
                t,
              )}
              hint={t("das mensagens recebidas; quanto mais alto, mais a IA precisou de ajuda")}
            />
            {/*
              "p95" quer dizer: em 95 das 100 chamadas o tempo foi ATÉ isso. É a
              medida honesta (a média esconde os casos ruins), mas o rótulo não
              pode ser a sigla. E é o tempo de UMA chamada ao modelo — um turno
              do agente encadeia várias, então isto não é o tempo que o cliente
              esperou pela resposta. O rótulo antigo, "Tempo de resposta",
              prometia o segundo e media o primeiro.
            */}
            <StatCard
              label={t("Tempo de uma chamada à IA")}
              value={`${(q.data.totals.p95_latency_ms / 1000).toLocaleString(tag, {
                maximumFractionDigits: 1,
              })} s`}
              hint={`${t("a maioria responde em")} ${(
                q.data.totals.p50_latency_ms / 1000
              ).toLocaleString(tag, { maximumFractionDigits: 1 })} s; ${t("este é o pior caso comum")}`}
            />
          </div>

          <UsageChart payload={q.data} />
        </>
      )}
    </div>
  );
}
