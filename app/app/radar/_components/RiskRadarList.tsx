"use client";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useT } from "@/hooks/i18n/useT";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useClaimConversation } from "@/hooks/inbox/useClaimConversation";
import { useAtRiskLeads, type AtRiskLead } from "@/hooks/leads/useAtRiskLeads";
import { useLeituraComercial } from "@/hooks/leads/useLeituraComercial";
import { LeituraComercialDoNegocio } from "@/components/kanban/LeituraComercialDoNegocio";
import type { LeituraComercial } from "@/lib/leads/leitura-comercial";
import type { RiskBucket } from "@/lib/leads/risk-radar";
import {
  ArrowRight,
  CheckCircle,
  ClockCountdown,
  PaperPlaneTilt,
  Warning,
} from "@/lib/ui/icons";

const RISK_META: Record<
  Exclude<RiskBucket, "em_dia">,
  { label: string; variant: "error" | "warning" | "info" }
> = {
  critico: { label: "Crítico", variant: "error" },
  em_risco: { label: "Em risco", variant: "warning" },
  em_voo: { label: "Em voo", variant: "info" },
};

function coldFor(hours: number, t: (texto: string) => string): string {
  if (hours < 48) return `${t("parado há")} ${hours}h`;
  return `${t("parado há")} ${Math.round(hours / 24)}d`;
}

function followupWhen(iso: string, t: (texto: string) => string): string {
  const diffMs = new Date(iso).getTime() - Date.now();
  if (diffMs <= 0) return t("agora");
  const hours = Math.round(diffMs / 3_600_000);
  if (hours < 48) return `${t("em")} ${Math.max(1, hours)}h`;
  return `${t("em")} ${Math.round(hours / 24)}d`;
}

/**
 * #2035 (Parte 1) — o destino do item "demanda aberta sem próximo passo".
 * Com conversa, abre a conversa VIGENTE da demanda no inbox; sem conversa, cai
 * na ficha do contato (onde o painel de demandas lista a demanda). Função pura,
 * testada à parte.
 */
export function destinoDaDemandaSemPasso(demanda: {
  conversation_id: string | null;
  contact_id: string;
}): string {
  if (demanda.conversation_id) return `/app/inbox?id=${demanda.conversation_id}`;
  return `/app/contacts/${demanda.contact_id}`;
}

export function RiskRadarList() {
  const t = useT();
  const { data, isLoading } = useAtRiskLeads();
  // A leitura comercial por negócio: motivos onde o risco do radar já aparece.
  const { itens: leiturasComerciais } = useLeituraComercial();
  const leituraPorLead = new Map(leiturasComerciais.map((l) => [l.lead_id, l]));

  if (isLoading) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  // O vazio só é vazio se as TRÊS listas estiverem vazias. Sem esta condição,
  // uma organização com proposta vencida sem retomada e nenhum lead frio
  // veria "Nenhuma demanda em risco" — escondendo exatamente o vazamento que
  // a lista nova existe para denunciar (mesma armadilha do invariante 4).
  const semPasso = data?.sem_proximo_passo ?? [];
  const vencidas = data?.propostas_vencidas_sem_retomada ?? [];
  const esperandoRevisao = data?.propostas_esperando_revisao ?? [];
  if (!data || (data.total === 0 && semPasso.length === 0 && vencidas.length === 0 && esperandoRevisao.length === 0)) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center"
        data-testid="radar-empty"
      >
        <CheckCircle size={28} className="text-success-fg/70" aria-hidden />
        <p className="text-sm font-medium">{t("Nenhuma demanda em risco")}</p>
        <p className="text-xs text-muted-foreground">
          {t("Toda demanda aberta teve atividade recente ou já tem um retorno agendado.")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {/* INVARIANTE 4 em forma acionável: o índice de atrito publica a CONTAGEM
          ("N demandas abertas sem próximo passo"); contagem sem lugar para agir
          viola o invariante 5. Esta é a lista que responde "e daí?". */}
      {semPasso.length > 0 ? (
        <section
          className="rounded-lg border border-warning-border bg-warning-bg/40 p-3"
          data-testid="radar-sem-proximo-passo"
        >
          <p className="text-sm font-medium">
            {semPasso.length}{" "}
            {semPasso.length === 1
              ? t("demanda aberta sem próximo passo")
              : t("demandas abertas sem próximo passo")}
          </p>
          <p className="mb-2 text-xs text-muted-foreground">
            {t(
              "Ninguém marcou o que acontece a seguir. Cada uma é alguém esperando sem que nada esteja combinado.",
            )}
          </p>
          <ul className="flex flex-col gap-1">
            {semPasso.slice(0, 8).map((d) => (
              <li key={d.id} className="flex items-baseline justify-between gap-3 text-xs max-md:items-center">
                <Link
                  href={destinoDaDemandaSemPasso(d)}
                  className="truncate hover:underline max-md:block max-md:min-w-0 max-md:flex-1 max-md:py-3.5"
                  data-testid="radar-sem-passo-link"
                >
                  {d.contact_name ?? t("Contato sem nome")}
                </Link>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {t("aberta há")} {d.horas_aberta}h
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* N3 — proposta VENCIDA sem proposta mais nova: o cliente recebeu, não
          decidiu, e ninguém retomou. Mesma estrutura da seção de cima (lista
          paralela, não misturada nos itens do radar). */}
      {vencidas.length > 0 ? (
        <section
          className="rounded-lg border border-warning-border bg-warning-bg/40 p-3"
          data-testid="radar-propostas-vencidas"
        >
          <p className="text-sm font-medium">
            {vencidas.length}{" "}
            {vencidas.length === 1
              ? t("proposta vencida sem retomada")
              : t("propostas vencidas sem retomada")}
          </p>
          <p className="mb-2 text-xs text-muted-foreground">
            {t("O cliente recebeu e não decidiu. Retome antes que esfrie de vez.")}
          </p>
          <ul className="flex flex-col gap-1">
            {vencidas.slice(0, 8).map((p) => (
              <li key={p.proposal_id} className="flex items-baseline justify-between gap-3 text-xs max-md:items-center">
                <Link href={`/app/proposals/${p.proposal_id}`} className="truncate hover:underline max-md:block max-md:min-w-0 max-md:flex-1 max-md:py-3.5">
                  {p.numero != null && p.ano != null ? `${String(p.numero).padStart(4, "0")}/${p.ano}` : t("Proposta sem número")}
                </Link>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {t("venceu em")} {p.valid_until ?? "—"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* C6 — rascunho com aviso de revisão ABERTO: a IA terminou, ninguém
          conferiu. Mesma estrutura das seções paralelas acima (lista própria,
          não misturada nos itens do radar). */}
      {esperandoRevisao.length > 0 ? (
        <section
          className="rounded-lg border border-warning-border bg-warning-bg/40 p-3"
          data-testid="radar-propostas-esperando-revisao"
        >
          <p className="text-sm font-medium">
            {esperandoRevisao.length}{" "}
            {esperandoRevisao.length === 1
              ? t("proposta esperando revisão")
              : t("propostas esperando revisão")}
          </p>
          <p className="mb-2 text-xs text-muted-foreground">
            {t("Rascunhos que a IA terminou e ninguém revisou. Confira antes de enviar.")}
          </p>
          <ul className="flex flex-col gap-1">
            {esperandoRevisao.slice(0, 8).map((p) => (
              <li key={p.proposal_id} className="flex items-baseline justify-between gap-3 text-xs max-md:items-center">
                <Link href={`/app/proposals/${p.proposal_id}`} className="truncate hover:underline max-md:block max-md:min-w-0 max-md:flex-1 max-md:py-3.5">
                  {p.titulo ?? t("Proposta sem título")}
                </Link>
                <span className="shrink-0 truncate text-muted-foreground">
                  {p.contact_name ?? "—"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="flex flex-wrap gap-2" data-testid="radar-counts">
        <Badge variant="error">
          {data.counts.critico} {t("crítico")}
        </Badge>
        <Badge variant="warning">
          {data.counts.em_risco} {t("em risco")}
        </Badge>
        <Badge variant="info">
          {data.counts.em_voo} {t("em voo")}
        </Badge>
      </div>

      <ul className="divide-y divide-border rounded-lg border border-border">
        {data.items.map((lead) => (
          <RadarRow key={lead.id} lead={lead} leitura={leituraPorLead.get(lead.id) ?? null} />
        ))}
      </ul>
    </div>
  );
}

function RadarRow({ lead, leitura }: { lead: AtRiskLead; leitura?: LeituraComercial | null }) {
  const t = useT();
  const meta = RISK_META[lead.risk as Exclude<RiskBucket, "em_dia">] ?? RISK_META.em_risco;
  // Sem conversa não há inbox para abrir: o destino é o QUADRO do funil onde o
  // negócio está — e com o `?lead=` junto, porque sem ele o board abre no funil
  // certo mas no card errado (a pessoa tinha de procurá-lo no quadro).
  const href = lead.conversation_id
    ? `/app/inbox?id=${lead.conversation_id}`
    : `/app/pipelines/${lead.pipeline_id}?lead=${lead.id}`;

  const claim = useClaimConversation();
  const qc = useQueryClient();

  // Dono do NEGÓCIO — humano OU agente (0070). Antes desta linha o radar lia só
  // `owner_user_id`, então um lead que a IA trabalha há dezenas de turnos aparecia
  // como "Sem dono" e mandava um humano resgatar o que já estava sendo tocado.
  // A distinção é a MESMA do card (OwnerBadge): geométrica, nunca ícone de robô —
  // uma fonte de verdade para "quem é o dono", em todas as telas.
  const dono =
    lead.owner_kind === "ai"
      ? `${t("Agente:")} ${lead.owner_agent_name ?? t("sem nome")}`
      : lead.owner_user_id || lead.assignee_kind === "user"
        ? t("Com atendente")
        : lead.assignee_kind === "ai"
          ? t("Assistente na conversa")
          : t("Sem dono");

  // "Assumir" é tirar da IA e trazer para si: continua valendo enquanto não há
  // dono HUMANO — dono agente não bloqueia o handoff, é justamente o caso dele.
  const ownedByHuman = Boolean(lead.owner_user_id) || lead.assignee_kind === "user";
  const canClaim = Boolean(lead.conversation_id) && !ownedByHuman;

  function handleClaim() {
    if (!lead.conversation_id) return;
    claim.mutate(
      { conversation_id: lead.conversation_id },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["leads-at-risk"] });
          toast.success(t("Você assumiu a demanda"));
        },
      },
    );
  }

  return (
    <li
      data-testid="radar-item"
      data-risk={lead.risk}
      className="flex items-start gap-2 pr-3 transition-colors hover:bg-accent/50 max-md:flex-wrap"
    >
      <Link href={href} className="flex min-w-0 flex-1 items-start gap-3 px-4 py-3">
        <Badge variant={meta.variant} className="mt-0.5 shrink-0">
          {t(meta.label)}
        </Badge>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{lead.title}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {lead.contact_name ? <span className="truncate">{lead.contact_name}</span> : null}
            <span className="inline-flex items-center gap-1">
              <ClockCountdown size={13} aria-hidden />
              {coldFor(lead.hours_since_activity, t)}
            </span>
            <span className="inline-flex items-center gap-1" data-testid="radar-assignee">
              {dono}
            </span>
          </p>
          {lead.agenda?.appointment_id ? (
            <p className="mt-1 text-xs text-info-fg">{t(lead.agenda.motivo === "presenca_vencida" ? "Presença não confirmada · revise o compromisso" : lead.agenda.motivo === "presenca_pendente" ? "Confirme a presença · cobrança aguardando" : "Compromisso agendado · cobrança aguardando")}</p>
          ) : lead.in_flight && lead.next_followup_at ? (
            <p className="mt-1 inline-flex items-center gap-1 text-xs text-info-fg">
              <PaperPlaneTilt size={13} aria-hidden />
              {t("Assistente retorna")} {followupWhen(lead.next_followup_at, t)}
            </p>
          ) : (
            <p className="mt-1 inline-flex items-center gap-1 text-xs text-warning-fg">
              <Warning size={13} aria-hidden />
              {t("Sem próximo passo agendado")}
            </p>
          )}
          {leitura ? <LeituraComercialDoNegocio leitura={leitura} compacto /> : null}
        </div>
      </Link>
      {/* No celular a seta some, então sem compromisso nem "Assumir" a faixa de
          ações ficaria vazia e ainda somaria o `pb-3`: ela some junto. As
          classes de computador são as mesmas nos dois casos. */}
      <div
        className={`flex shrink-0 items-center gap-2 self-center ${
          lead.agenda?.appointment_id || canClaim
            ? "max-md:w-full max-md:justify-end max-md:self-auto max-md:px-4 max-md:pb-3"
            : "max-md:hidden"
        }`}
      >
        {lead.agenda?.appointment_id ? <Link className="text-xs underline max-md:inline-flex max-md:min-h-11 max-md:items-center" href={`/app/agenda?compromisso=${lead.agenda.appointment_id}`}>{t("Ver compromisso")}</Link> : null}
        {canClaim ? (
          <Button
            size="sm"
            variant="outline"
            disabled={claim.isPending}
            onClick={handleClaim}
            data-testid="radar-claim"
          >
            {t("Assumir")}
          </Button>
        ) : null}
        <ArrowRight size={16} className="text-muted-foreground max-md:hidden" aria-hidden />
      </div>
    </li>
  );
}
