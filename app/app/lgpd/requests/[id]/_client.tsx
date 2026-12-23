"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";

import Link from "next/link";
import { format } from "date-fns";
import { useT } from "@/hooks/i18n/useT";
import { CaretLeft } from "@/lib/ui/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useLgpdRequest } from "@/hooks/useLgpdRequest";
import { prazoEmBr } from "@/lib/lgpd/sla";
import { SlaTimeline } from "./SlaTimeline";
import { PreviewPanel } from "./PreviewPanel";
import { ApproveButton } from "./ApproveButton";
import { RefuseButton } from "./RefuseButton";
import { AuditTrail } from "./AuditTrail";
import type { LgpdRequestStatus, LgpdRequestType } from "@/hooks/useLgpdRequests";

interface Props {
  id: string;
  /** Volta para a lista. O hub de `/account-suspended` passa o próprio endereço (ver `RequestsTable`). */
  hrefDaLista?: string;
}

const TYPE_LABELS: Record<LgpdRequestType, string> = {
  redact: "Anonimização cliente",
  data_request: "Solicitação de dados",
  store_redact: "Anonimização tenant",
};

const STATUS_LABELS: Record<LgpdRequestStatus, string> = {
  received: "Recebido",
  processing: "Processando",
  completed: "Concluído",
  failed: "Falhou",
  pending_review: "Revisão pendente",
  refused: "Recusado",
};

const STATUS_VARIANT: Record<
  LgpdRequestStatus,
  "default" | "secondary" | "destructive" | "outline"
> = {
  received: "secondary",
  processing: "default",
  completed: "outline",
  failed: "destructive",
  pending_review: "secondary",
  refused: "outline",
};

export function LgpdRequestDetail({ id, hrefDaLista = "/app/lgpd/requests" }: Props) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  const { data, isLoading, error } = useLgpdRequest(id);

  if (isLoading) {
    return (
      <div className="flex flex-col gap-6">
        <Skeleton className="h-8 w-64" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Skeleton className="h-48 rounded-lg" />
          <Skeleton className="h-48 rounded-lg" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
        {t("Falha ao carregar solicitação.")}
      </div>
    );
  }

  const { request, audit_trail, signed_pdf_url, signed_json_url, titular } = data.data;

  const shortId = request.id.slice(0, 8);
  const typeLabel = t(TYPE_LABELS[request.request_type] ?? request.request_type);
  const statusLabel = t(STATUS_LABELS[request.status] ?? request.status);

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" asChild className="-ml-2 gap-1 text-muted-foreground">
            <Link href={hrefDaLista}>
              <CaretLeft size={14} aria-hidden />
              {t("Solicitações")}
            </Link>
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold tracking-tight font-mono">
            #{shortId}
          </h1>
          <Badge variant={STATUS_VARIANT[request.status] ?? "secondary"}>
            {statusLabel}
          </Badge>
          <Badge variant="outline">{typeLabel}</Badge>
          {request.emergency && (
            <Badge variant="destructive">{t("Urgente")}</Badge>
          )}
        </div>

        <p className="text-sm text-muted-foreground">
          {t("Recebido em")}{" "}
          {format(new Date(request.received_at), `dd/MM/yyyy '${t("às")}' HH:mm`, { locale: localeDaData })}
          {request.due_at && (
            <>
              {" · "}
              {t("Vence em")} {prazoEmBr(request.due_at)}
            </>
          )}
        </p>
      </div>

      {/* Export download: delivered (completed) or for the operator to deliver by
          hand (pending_review). São DOIS arquivos: o PDF e a cópia que ele resume
          (issue #2341) — o manual entregava só o primeiro. */}
      {(signed_pdf_url || signed_json_url) && (
        <div className="rounded-md border bg-muted/30 px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-4">
          <span>{t("Relatório de exportação disponível (expira em 72h).")}</span>
          <div className="flex flex-wrap items-center gap-2">
            {signed_pdf_url && (
              <Button size="sm" variant="outline" asChild className="shrink-0">
                <a href={signed_pdf_url} download>
                  {t("Baixar PDF")}
                </a>
              </Button>
            )}
            {signed_json_url && (
              <Button size="sm" variant="outline" asChild className="shrink-0">
                <a href={signed_json_url} download>
                  {t("Baixar arquivo de dados (data.json)")}
                </a>
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Action row */}
      <div className="flex flex-wrap items-center gap-3">
        <PreviewPanel requestId={request.id} />
        <ApproveButton
          requestId={request.id}
          requestType={request.request_type}
          status={request.status}
          titular={titular}
          motivo={request.error_message}
        />
        <RefuseButton
          requestId={request.id}
          requestType={request.request_type}
          status={request.status}
          attempts={request.attempts}
          errorMessage={request.error_message}
          execucaoIniciadaEm={request.execucao_iniciada_em}
          requestPayload={request.request_payload}
        />
      </div>

      {/* 2-col grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* SLA Timeline */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">{t("Linha do tempo SLA")}</CardTitle>
          </CardHeader>
          <CardContent>
            {request.due_at ? (
              <SlaTimeline
                received_at={request.received_at}
                due_at={request.due_at}
                request_type={request.request_type}
              />
            ) : (
              <p className="text-sm text-muted-foreground">{t("SLA não definido.")}</p>
            )}
          </CardContent>
        </Card>

        {/* Request info */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">{t("Detalhes")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <Row label={t("ID completo")} value={request.id} mono />
            <Row label={t("Tipo")} value={typeLabel} />
            <Row label={t("Status")} value={statusLabel} />
            <Row label={t("Origem")} value={request.source ?? "—"} />
            <Row label={t("Escopo")} value={request.scope} />
            <Row label={t("Tentativas")} value={String(request.attempts)} />
            {request.contact_id && (
              <Row label="Contact ID" value={request.contact_id} mono />
            )}
            {request.external_customer_id && (
              <Row label="External customer ID" value={request.external_customer_id} />
            )}
            {request.completed_at && (
              <Row
                label={t("Concluído em")}
                value={format(new Date(request.completed_at), "dd/MM/yyyy HH:mm", { locale: localeDaData })}
              />
            )}
            {request.error_message && (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1">
                <p className="text-xs text-muted-foreground">{t("Erro")}</p>
                <p className="text-destructive text-xs">
                  {/* Motivo de revisão com frase própria; o resto aparece como o código. */}
                  {request.error_message === "store_redact_reinstalacao_recente"
                    ? t(
                        "A loja foi conectada ou mudou de empresa perto da chegada deste aviso. Ele pode ser da instalação anterior, e nada foi apagado.",
                      )
                    : request.error_message}
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Audit trail (spans both cols) */}
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-sm font-medium">
              {t("Trilha de auditoria")} ({audit_trail.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <AuditTrail entries={audit_trail} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Row({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-muted-foreground shrink-0">{label}</span>
      {/* `title` dá o valor completo em hover — sem isso um uuid truncado
          (id do contato, id externo) virava informação irrecuperável na
          tela, justo num relatório que existe pra ser conferido. */}
      <span
        className={`text-right truncate ${mono ? "font-mono text-xs" : ""}`}
        title={value}
      >
        {value}
      </span>
    </div>
  );
}
