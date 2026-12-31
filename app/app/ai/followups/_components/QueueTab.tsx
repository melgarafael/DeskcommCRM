"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { format, formatDistanceToNowStrict } from "date-fns";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CaretDown, CaretUp, Clock, MagnifyingGlass, Trash } from "@/lib/ui/icons";
import { Paginacao } from "@/components/ui/paginacao";
import { useT } from "@/hooks/i18n/useT";
import { rotuloDoStatus, tomDoStatus } from "@/lib/followup/eventos-legiveis";
import { statusCancelavel } from "@/lib/followup/vocabulario";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useFollowupFlows } from "@/hooks/followup/useFollowupFlows";
import {
  useCancelFollowupEnrollment,
  useCancelFollowupPromise,
  useFollowupQueue,
  FOLLOWUP_QUEUE_PAGE_SIZE,
  type FollowupEnrollmentStatus,
  type FollowupQueueOrderBy,
  type FollowupQueueRow,
} from "@/hooks/followup/useFollowupQueue";

interface Props {
  canWrite: boolean;
}

/**
 * Os status filtráveis, na ordem em que fazem sentido para quem opera: primeiro
 * o que está andando, depois o que parou, depois o que terminou. O RÓTULO vem de
 * `rotuloDoStatus` — a tabela morava aqui, e a segunda tela que mostrasse status
 * (o dossiê) nasceria com a segunda cópia.
 */
const STATUS_OPTIONS: FollowupEnrollmentStatus[] = [
  "active",
  "waiting_reply",
  "dormente",
  "paused_manual",
  "paused_handoff",
  // O roteiro de atendimento em andamento (0394). Só aparece como opção com o
  // módulo ligado — desligado, a fila fica como era.
  "coletando",
  "completed",
  "cancelled",
  "dead",
];

// Aqui "vivo" INCLUI o dormente, e é o oposto de LIVE_STATUSES da reatividade:
// quem espera a data do retorno tem de aparecer na fila. Um acompanhamento que
// some da tela por 28 dias é uma ilha — ninguém sabe que ele existe nem o
// cancela quando a cliente já voltou por outro caminho. A lista em si mora em
// `STATUS_CANCELAVEIS` (lib/followup/vocabulario.ts), a mesma que o dossiê e a
// rota leem desde o #3434: três cópias à mão foi o que deixou o dossiê de fora.

/**
 * O que ainda dá para desmarcar.
 *
 * A fila mostrava promessa e enrollment lado a lado e só oferecia o botão para o
 * segundo: o agente prometia voltar, a pessoa via na tela e não tinha o que
 * fazer. As duas famílias são canceláveis agora, por rotas diferentes — o
 * significado do cancelamento não é o mesmo, e um comando único atingiria a
 * linha errada em silêncio.
 */
function podeCancelar(row: FollowupQueueRow): boolean {
  return row.source === "enrollment" ? statusCancelavel(row.status) : row.status === "agendada";
}

function QueueStatusBadge({ status }: { status: string }) {
  const t = useT();
  return (
    <Badge variant={tomDoStatus(status)} aria-label={`${t("status")}: ${rotuloDoStatus(status, t)}`}>
      {rotuloDoStatus(status, t)}
    </Badge>
  );
}

type FiltroDeStatus = FollowupEnrollmentStatus | "live" | "all";

/**
 * Cabeçalho que ordena: clicar na coluna ativa inverte a direção; clicar em
 * outra começa ascendente. A ordem é a do servidor — a fila inteira, não só a
 * página que está na tela.
 */
function CabecalhoOrdenavel({
  rotulo,
  coluna,
  ordem,
  direcao,
  onOrdenar,
}: {
  rotulo: string;
  coluna: FollowupQueueOrderBy;
  ordem: FollowupQueueOrderBy;
  direcao: "asc" | "desc";
  onOrdenar: (coluna: FollowupQueueOrderBy) => void;
}) {
  const ativa = ordem === coluna;
  return (
    <TableHead aria-sort={ativa ? (direcao === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => onOrdenar(coluna)}
        className="inline-flex items-center gap-1 font-medium hover:text-foreground"
        data-testid={`ordenar-${coluna}`}
      >
        {rotulo}
        <span className="inline-flex flex-col -space-y-1" aria-hidden>
          <CaretUp
            size={12}
            weight="bold"
            className={ativa && direcao === "asc" ? "text-foreground" : "text-muted-foreground"}
          />
          <CaretDown
            size={12}
            weight="bold"
            className={ativa && direcao === "desc" ? "text-foreground" : "text-muted-foreground"}
          />
        </span>
      </button>
    </TableHead>
  );
}

function NextFireCell({ iso }: { iso: string | null }) {
  const localeDaData = useLocaleDeData();
  if (!iso) return <span className="text-text-muted">—</span>;
  const d = new Date(iso);
  const relative = formatDistanceToNowStrict(d, { addSuffix: true, locale: localeDaData });
  const absolute = format(d, "dd/MM/yyyy HH:mm", { locale: localeDaData });
  return (
    <div title={absolute} className="flex flex-col">
      <span className="text-sm">{relative}</span>
      <span className="text-xs text-text-muted">{absolute}</span>
    </div>
  );
}

export function QueueTab({ canWrite }: Props) {
  const t = useT();
  // Abre em "Em andamento": a fila abria cheia de Cancelado e Concluído, e o
  // que ainda vai disparar ficava no meio deles.
  const [status, setStatus] = useState<FiltroDeStatus>("live");
  const [pointerId, setPointerId] = useState<string>("all");
  const [searchInput, setSearchInput] = useState("");
  const [q, setQ] = useState("");
  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(FOLLOWUP_QUEUE_PAGE_SIZE);
  const [ordem, setOrdem] = useState<FollowupQueueOrderBy>("next_fire_at");
  const [direcao, setDirecao] = useState<"asc" | "desc">("asc");
  const [pendingCancel, setPendingCancel] = useState<FollowupQueueRow | null>(null);
  const topoDaLista = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(searchInput.trim());
      setPagina(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  function ordenarPor(coluna: FollowupQueueOrderBy) {
    if (coluna === ordem) setDirecao((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setOrdem(coluna);
      setDirecao("asc");
    }
    setPagina(1);
  }

  function irPara(n: number) {
    setPagina(n);
    // O rodapé fica embaixo da lista: trocar de página sem subir deixaria a
    // pessoa olhando o fim da página nova.
    topoDaLista.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  const { data: flows } = useFollowupFlows();
  const { activeOrg } = useAuth();
  const roteirosLigados = activeOrg?.modulos_ligados?.includes("fluxos_atendimento") === true;
  const filters = useMemo(
    () => ({
      status: status === "all" ? undefined : status,
      pointer_id: pointerId === "all" ? undefined : pointerId,
      q: q || undefined,
      page: pagina,
      page_size: tamanho,
      order_by: ordem,
      order_dir: direcao,
    }),
    [status, pointerId, q, pagina, tamanho, ordem, direcao],
  );
  const { data, isLoading, isFetching, isPlaceholderData } = useFollowupQueue(filters);
  const cancelEnrollment = useCancelFollowupEnrollment();
  const cancelPromise = useCancelFollowupPromise();

  const rows: FollowupQueueRow[] = data?.data ?? [];
  const meta = data?.meta;
  const total = meta?.total ?? rows.length;
  const totalDePaginas = meta?.total_pages ?? 1;
  // A rota devolve a última página quando a pedida passou do fim (cancelamentos
  // encolheram a fila): o rodapé mostra a que veio, não a que foi pedida.
  const paginaExibida = isPlaceholderData ? pagina : (meta?.page ?? pagina);

  return (
    <div ref={topoDaLista} className="flex scroll-mt-4 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-56">
          <MagnifyingGlass
            size={14}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted"
            aria-hidden
          />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t("Buscar contato…")}
            className="h-9 w-full pl-8 text-sm"
            aria-label={t("Buscar contato")}
          />
        </div>

        <Select
          value={status}
          onValueChange={(v) => {
            setStatus(v as FiltroDeStatus);
            setPagina(1);
          }}
        >
          <SelectTrigger className="h-9 w-48 text-sm" aria-label={t("Filtrar por status")}>
            <SelectValue placeholder={t("Todos os status")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="live">{t("Em andamento")}</SelectItem>
            <SelectItem value="all">{t("Todos os status")}</SelectItem>
            {STATUS_OPTIONS.filter((s) => s !== "coletando" || roteirosLigados).map((s) => (
              <SelectItem key={s} value={s}>
                {rotuloDoStatus(s, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={pointerId}
          onValueChange={(v) => {
            setPointerId(v);
            setPagina(1);
          }}
        >
          <SelectTrigger className="h-9 w-48 text-sm" aria-label={t("Filtrar por fluxo")}>
            <SelectValue placeholder={t("Todos os fluxos")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("Todos os fluxos")}</SelectItem>
            {(flows ?? []).map((f) => (
              <SelectItem key={f.id} value={f.id}>
                {f.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* No celular o cabeçalho da tabela some (vira cartão): a ordem vem daqui. */}
        <Select
          value={`${ordem}:${direcao}`}
          onValueChange={(v) => {
            const [o, d] = v.split(":") as [FollowupQueueOrderBy, "asc" | "desc"];
            setOrdem(o);
            setDirecao(d);
            setPagina(1);
          }}
        >
          <SelectTrigger className="h-9 w-full text-sm md:hidden" aria-label={t("Ordenar por")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="next_fire_at:asc">{t("Próximo disparo — mais cedo")}</SelectItem>
            <SelectItem value="next_fire_at:desc">{t("Próximo disparo — mais tarde")}</SelectItem>
            <SelectItem value="status:asc">{t("Status — em andamento primeiro")}</SelectItem>
            <SelectItem value="status:desc">{t("Status — encerrados primeiro")}</SelectItem>
            <SelectItem value="flow:asc">{t("Fluxo — A a Z")}</SelectItem>
            <SelectItem value="flow:desc">{t("Fluxo — Z a A")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {!isLoading && rows.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-md border border-border py-16 text-center">
          <Clock size={36} className="text-text-muted" aria-hidden />
          <h2 className="font-medium">{t("Nenhum item na fila")}</h2>
          <p className="max-w-sm text-sm text-text-muted">
            {t("Enrollments ativos e promessas de retorno agendadas pela IA aparecem aqui.")}
          </p>
          {status === "live" && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setStatus("all");
                setPagina(1);
              }}
            >
              {t("Ver todos os status")}
            </Button>
          )}
        </div>
      ) : (
        <div
          className={`rounded-md border border-border transition-opacity ${isPlaceholderData ? "opacity-60" : ""}`}
          aria-busy={isFetching}
        >
          <Table className="max-md:block">
            <TableHeader className="max-md:hidden">
              <TableRow>
                <TableHead>{t("Contato")}</TableHead>
                <CabecalhoOrdenavel
                  rotulo={t("Fluxo / Promessa")}
                  coluna="flow"
                  ordem={ordem}
                  direcao={direcao}
                  onOrdenar={ordenarPor}
                />
                <TableHead>{t("Nó atual / Motivo")}</TableHead>
                <CabecalhoOrdenavel
                  rotulo={t("Próximo disparo")}
                  coluna="next_fire_at"
                  ordem={ordem}
                  direcao={direcao}
                  onOrdenar={ordenarPor}
                />
                <CabecalhoOrdenavel
                  rotulo={t("Status")}
                  coluna="status"
                  ordem={ordem}
                  direcao={direcao}
                  onOrdenar={ordenarPor}
                />
                {canWrite && <TableHead className="w-[100px]" />}
              </TableRow>
            </TableHeader>
            <TableBody className="max-md:block">
              {rows.map((row) => {
                const canCancel = canWrite && podeCancelar(row);
                return (
                  <TableRow
                    key={`${row.source}:${row.id}`}
                    data-testid="queue-row"
                    className="max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:px-3 max-md:py-2"
                  >
                    <TableCell className="font-medium max-md:min-w-0 max-md:flex-1 max-md:p-0">
                      {/*
                        A porta do dossiê. Só enrollment tem história para contar:
                        a promessa (`cron_jobs`) é uma linha só — um horário e um
                        motivo — e um link que abrisse uma tela vazia ensinaria
                        que o dossiê às vezes não funciona.
                      */}
                      {row.source === "enrollment" ? (
                        <Link
                          href={`/app/ai/followups/enrollments/${row.id}`}
                          className="underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center"
                          data-testid="queue-abrir-dossie"
                        >
                          {row.contact.name}
                        </Link>
                      ) : (
                        row.contact.name
                      )}
                    </TableCell>
                    <TableCell className="max-md:basis-full max-md:p-0 max-md:text-xs">
                      <div className="flex flex-col">
                        <span>{row.flow_name ?? <span className="text-text-muted">{t("Promessa")}</span>}</span>
                        {row.agent_name && (
                          <span className="text-xs text-text-muted">{t("agente")} {row.agent_name}</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell
                      className="max-w-[280px] truncate text-sm max-md:max-w-none max-md:basis-full max-md:whitespace-normal max-md:p-0 max-md:text-xs"
                      title={row.node_or_reason}
                    >
                      {row.node_or_reason}
                    </TableCell>
                    <TableCell className="max-md:basis-full max-md:p-0 max-md:text-xs">
                      <NextFireCell iso={row.next_fire_at} />
                    </TableCell>
                    <TableCell className="max-md:p-0">
                      <QueueStatusBadge status={row.status} />
                    </TableCell>
                    {canWrite && (
                      <TableCell className="max-md:ml-auto max-md:p-0">
                        {canCancel && (
                          <Button
                            variant="ghost"
                            size="sm"
                            data-testid="cancelar-item-da-fila"
                            aria-label={
                              row.source === "promise" ? t("Cancelar retorno") : t("Cancelar follow-up")
                            }
                            onClick={() => setPendingCancel(row)}
                          >
                            <Trash size={14} aria-hidden className="mr-1 text-error" /> {t("Cancelar")}
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {rows.length > 0 && (
        <Paginacao
          pagina={paginaExibida}
          totalDePaginas={totalDePaginas}
          total={total}
          tamanho={tamanho}
          onPagina={irPara}
          onTamanho={(n) => {
            setTamanho(n);
            setPagina(1);
          }}
          carregando={isPlaceholderData}
        />
      )}
      {meta?.ordem_parcial && (
        <p className="text-xs text-text-muted">
          {t("A fila é grande: esta ordem considera os itens com disparo mais próximo. Use os filtros para estreitar.")}
        </p>
      )}

      <AlertDialog open={pendingCancel !== null} onOpenChange={(open) => !open && setPendingCancel(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingCancel?.source === "promise"
                ? t("Cancelar este retorno?")
                : t("Cancelar este follow-up?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingCancel?.source === "promise"
                ? t("O agente não voltará a falar com esta pessoa no horário combinado, e vai saber que você desmarcou.")
                : t("O lead não receberá mais mensagens deste fluxo. Essa ação não pode ser desfeita.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Voltar")}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => {
                if (pendingCancel?.source === "promise") cancelPromise.mutate(pendingCancel.id);
                else if (pendingCancel) cancelEnrollment.mutate(pendingCancel.id);
                setPendingCancel(null);
              }}
            >
              {pendingCancel?.source === "promise" ? t("Cancelar retorno") : t("Cancelar follow-up")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
