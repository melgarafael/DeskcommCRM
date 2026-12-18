"use client";
import { useState } from "react";
import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";
import { distanciaDoPrazo } from "@/lib/lgpd/contagem-do-prazo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Paginacao } from "@/components/ui/paginacao";
import { PaginacaoPorCursor } from "@/components/ui/paginacao-por-cursor";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Warning } from "@/lib/ui/icons";
import {
  useLgpdRequests,
  type LgpdRequestStatus,
  type LgpdRequestType,
  type SlaBucket,
} from "@/hooks/useLgpdRequests";
import { SlaBanner } from "./SlaBanner";

// ── Label helpers ─────────────────────────────────────────────────────────────

const TYPE_LABELS: Record<LgpdRequestType, string> = {
  redact: "Anonimização cliente",
  data_request: "Solicitação dados",
  store_redact: "Anonimização tenant",
};

const STATUS_LABELS: Record<LgpdRequestStatus, string> = {
  received: "Recebido",
  processing: "Processando",
  completed: "Concluído",
  failed: "Falhou",
  pending_review: "Revisão pendente",
};

const STATUS_VARIANT: Record<
  LgpdRequestStatus,
  "default" | "secondary" | "destructive" | "outline"
> = {
  received: "secondary",
  processing: "secondary",
  completed: "default",
  failed: "destructive",
  pending_review: "outline",
};

const SLA_VARIANT: Record<
  SlaBucket,
  "default" | "secondary" | "destructive" | "outline"
> = {
  overdue: "destructive",
  critical: "destructive",
  warning: "outline",
  ok: "default",
};

const SLA_LABELS: Record<SlaBucket, string> = {
  overdue: "Vencido",
  critical: "Crítico",
  warning: "Alerta",
  ok: "OK",
};

// ── Date helpers ──────────────────────────────────────────────────────────────

function fmtRelative(iso: string, t: (texto: string) => string): string {
  try {
    const now = Date.now();
    const then = new Date(iso).getTime();
    const diffMs = now - then;
    const diffMin = Math.floor(diffMs / 60_000);
    if (diffMin < 1) return t("agora");
    if (diffMin < 60) return `${diffMin}${t("min atrás")}`;
    const diffH = Math.floor(diffMin / 60);
    if (diffH < 24) return `${diffH}${t("h atrás")}`;
    const diffD = Math.floor(diffH / 24);
    return `${diffD}${t("d atrás")}`;
  } catch {
    return iso;
  }
}

// O rótulo da coluna "Vence em" e o sinal de urgência que pinta a linha vêm de
// `distanciaDoPrazo`, em `lib/lgpd/contagem-do-prazo.ts`.
//
// Aqui ficava `fmtDistance`, e ela media a distância até o INÍCIO do dia do
// prazo: medido, 23 horas dizendo "atrasado hoje" com o prazo ainda por vencer.
// A conta mora em `lib/` para que o teste meça a conta que a TELA faz — um teste
// que reescreve a fórmula no próprio arquivo de teste mede a si mesmo, e foi
// assim que uma regressão de um dia passou verde no #2170.

// ── Select options ────────────────────────────────────────────────────────────

const ALL = "__ALL__";

// ── Component ─────────────────────────────────────────────────────────────────

export function RequestsTable({
  baseDoPedido = "/app/lgpd/requests/",
}: {
  /**
   * Prefixo do "Ver". O hub de `/account-suspended` passa o próprio endereço:
   * o detalhe em `/app/lgpd/requests/[id]` mora sob o layout de `/app`, que
   * devolve a empresa suspensa ao hub. String e não função, porque o hub é
   * Server Component e função não atravessa para o cliente.
   */
  baseDoPedido?: string;
} = {}) {
  const t = useT();
  const [status, setStatus] = useState<LgpdRequestStatus | undefined>();
  const [type, setType] = useState<LgpdRequestType | undefined>();
  const [slaBucket, setSlaBucket] = useState<SlaBucket | undefined>();
  const [page, setPage] = useState(1);
  const [tamanho, setTamanho] = useState(20);

  // Filtro mudou → volta à primeira página (a página 4 de um filtro não
  // existe no outro).
  const chave = `${status ?? ""}|${type ?? ""}|${slaBucket ?? ""}|${tamanho}`;
  const [chaveDaPagina, setChaveDaPagina] = useState(chave);
  if (chaveDaPagina !== chave) {
    setChaveDaPagina(chave);
    setPage(1);
  }

  const q = useLgpdRequests({ status, type, sla_bucket: slaBucket, page, limit: tamanho });
  const rows = q.data?.data ?? [];
  const meta = q.data?.meta;
  // O balde de SLA é filtrado na rota DEPOIS do corte da página: com ele
  // ligado, `meta.total` conta a lista sem o balde e não pode virar
  // "Mostrando x–y de N". Ali só a navegação por página, sem total.
  const totalConfiavel = !slaBucket;
  // O contador do topo lê `meta.total`, que só conhece os filtros que a rota
  // aplica antes do corte (situação e tipo). Com o balde de SLA ligado o texto
  // precisa dizer que NÃO é o total filtrado — senão o topo anuncia 25
  // enquanto a lista mostra 17 linhas.
  const rotuloDoContador =
    meta?.total === 1
      ? slaBucket
        ? t("solicitação no total (sem filtro de SLA)")
        : t("solicitação")
      : slaBucket
        ? t("solicitações no total (sem filtro de SLA)")
        : t("solicitações");

  return (
    <div className="flex flex-col gap-4">
      {/* SLA Banner — shown based on full current page data */}
      {!q.isLoading && rows.length > 0 && <SlaBanner requests={rows} />}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2">
        <Select
          value={status ?? ALL}
          onValueChange={(v) => {
            setStatus(v === ALL ? undefined : (v as LgpdRequestStatus));
            setPage(1);
          }}
        >
          <SelectTrigger className="h-9 w-[170px]">
            <SelectValue placeholder={t("Status: todos")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("Status: todos")}</SelectItem>
            <SelectItem value="received">{t(STATUS_LABELS.received)}</SelectItem>
            <SelectItem value="processing">{t(STATUS_LABELS.processing)}</SelectItem>
            <SelectItem value="completed">{t(STATUS_LABELS.completed)}</SelectItem>
            <SelectItem value="failed">{t(STATUS_LABELS.failed)}</SelectItem>
            <SelectItem value="pending_review">{t(STATUS_LABELS.pending_review)}</SelectItem>
          </SelectContent>
        </Select>

        <Select
          value={type ?? ALL}
          onValueChange={(v) => {
            setType(v === ALL ? undefined : (v as LgpdRequestType));
            setPage(1);
          }}
        >
          <SelectTrigger className="h-9 w-[200px]">
            <SelectValue placeholder={t("Tipo: todos")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("Tipo: todos")}</SelectItem>
            <SelectItem value="redact">{t(TYPE_LABELS.redact)}</SelectItem>
            <SelectItem value="data_request">{t(TYPE_LABELS.data_request)}</SelectItem>
            <SelectItem value="store_redact">{t(TYPE_LABELS.store_redact)}</SelectItem>
          </SelectContent>
        </Select>

        <Select
          value={slaBucket ?? ALL}
          onValueChange={(v) => {
            setSlaBucket(v === ALL ? undefined : (v as SlaBucket));
            setPage(1);
          }}
        >
          <SelectTrigger className="h-9 w-[160px]">
            <SelectValue placeholder={t("SLA: todos")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("SLA: todos")}</SelectItem>
            <SelectItem value="overdue">{t(SLA_LABELS.overdue)}</SelectItem>
            <SelectItem value="critical">{t(SLA_LABELS.critical)}</SelectItem>
            <SelectItem value="warning">{t(SLA_LABELS.warning)}</SelectItem>
            <SelectItem value="ok">{SLA_LABELS.ok}</SelectItem>
          </SelectContent>
        </Select>

        {(status || type || slaBucket) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setStatus(undefined);
              setType(undefined);
              setSlaBucket(undefined);
              setPage(1);
            }}
          >
            {t("Limpar filtros")}
          </Button>
        )}

        {meta && (
          <span
            className="ml-auto text-xs text-muted-foreground"
            data-testid="contador-de-solicitacoes"
          >
            {meta.total} {rotuloDoContador}
          </span>
        )}
      </div>

      {/* Table */}
      <Card className="overflow-hidden">
        <Table className="max-md:block">
          <TableHeader className="max-md:hidden">
            <TableRow>
              <TableHead className="w-[90px]">ID</TableHead>
              <TableHead>{t("Tipo")}</TableHead>
              <TableHead>{t("Sujeito")}</TableHead>
              <TableHead>{t("Recebido")}</TableHead>
              <TableHead>{t("Vence")}</TableHead>
              <TableHead>SLA</TableHead>
              <TableHead>{t("Status")}</TableHead>
              <TableHead className="w-[60px]" />
            </TableRow>
          </TableHeader>
          <TableBody className="max-md:block">
            {q.isLoading ? (
              Array.from({ length: 8 }).map((_, i) => (
                <TableRow key={i}>
                  {Array.from({ length: 8 }).map((__, j) => (
                    <TableCell key={j}>
                      <Skeleton className="h-4 w-full" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : q.isError ? (
              <TableRow>
                <TableCell colSpan={8} className="text-center">
                  <div className="flex flex-col items-center gap-2 py-8 text-sm text-muted-foreground">
                    <Warning size={24} weight="fill" className="text-red-500" aria-hidden />
                    <p>{t("Erro ao carregar solicitações.")}</p>
                    <Button size="sm" variant="outline" onClick={() => q.refetch()}>
                      {t("Tentar novamente")}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-center">
                  <div className="flex flex-col items-center gap-2 py-12 text-sm text-muted-foreground">
                    <Warning size={32} weight="thin" aria-hidden />
                    <p className="font-medium">{t("Nenhuma solicitação LGPD")}</p>
                    <p className="text-xs">
                      {t("Solicitações de dados e anonimizações aparecerão aqui.")}
                    </p>
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              rows.map((r) => {
                const due = distanciaDoPrazo(r.due_at, t);
                const subject = r.external_customer_id
                  ? r.external_customer_id.slice(0, 16)
                  : r.contact_id
                    ? `ctt:${r.contact_id.slice(0, 8)}`
                    : "—";

                return (
                  <TableRow
                    key={r.id}
                    className="max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:px-4 max-md:py-2"
                  >
                    <TableCell className="font-mono text-xs text-muted-foreground max-md:hidden">
                      {r.id.slice(0, 8)}
                    </TableCell>
                    <TableCell className="max-md:p-0">
                      <Badge variant="secondary" className="whitespace-nowrap text-xs">
                        {t(TYPE_LABELS[r.request_type] ?? r.request_type)}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-w-[140px] truncate font-mono text-xs max-md:order-first max-md:max-w-none max-md:basis-full max-md:p-0">
                      {subject}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground max-md:hidden">
                      {fmtRelative(r.received_at, t)}
                    </TableCell>
                    <TableCell
                      data-rotulo={t("Vence")}
                      className={`whitespace-nowrap text-xs font-medium max-md:p-0 max-md:before:mr-1.5 max-md:before:text-muted-foreground max-md:before:content-[attr(data-rotulo)] ${due.urgent ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}
                    >
                      {due.label}
                    </TableCell>
                    <TableCell className="max-md:hidden">
                      <Badge variant={SLA_VARIANT[r.sla_bucket]} className="text-xs">
                        {t(SLA_LABELS[r.sla_bucket])}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-md:p-0">
                      <Badge
                        variant={STATUS_VARIANT[r.status]}
                        className="whitespace-nowrap text-xs"
                      >
                        {t(STATUS_LABELS[r.status] ?? r.status)}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-md:ml-auto max-md:p-0">
                      <Button asChild size="sm" variant="ghost" className="px-2 text-xs max-md:min-w-11 md:h-7">
                        <Link href={`${baseDoPedido}${r.id}`}>{t("Ver")}</Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </Card>

      {/* Paginação */}
      {meta &&
        (totalConfiavel ? (
          meta.total > 0 && (
            <Paginacao
              pagina={page}
              totalDePaginas={Math.max(1, Math.ceil(meta.total / tamanho))}
              total={meta.total}
              tamanho={tamanho}
              onPagina={setPage}
              onTamanho={setTamanho}
              carregando={q.isFetching}
            />
          )
        ) : (
          (meta.page > 1 || meta.has_more) && (
            <PaginacaoPorCursor
              pagina={page}
              temProxima={meta.has_more}
              carregando={q.isFetching}
              onPagina={setPage}
              onProxima={() => setPage((p) => p + 1)}
            />
          )
        ))}
    </div>
  );
}
