"use client";
import { MeetDoCompromisso, type MeetingDetail } from "./MeetDoCompromisso";
import { SincronizacaoDoCompromisso, type SyncDetail } from "./SincronizacaoDoCompromisso";
import { SincronizacaoDoOutlook } from "./SincronizacaoDoOutlook";
import type { SincronizacaoNoOutlook } from "@/lib/agenda/microsoft/cartao";
import { useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { apiClient } from "@/lib/api/client";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { erroComNomeDoResponsavel } from "@/lib/agenda/erro-de-responsavel";
import { rotuloDoLocal } from "@/lib/agenda/locais";
import { ResponsaveisDoCompromisso } from "./ResponsaveisDoCompromisso";
import type { Pessoa } from "./tipos";

type Detalhe = {
  meeting?: MeetingDetail | null;
  google_sync?: SyncDetail;
  /** Presente quando a agenda do compromisso é a do Outlook: o cartão deixa de falar do Google. */
  outlook_sync?: SincronizacaoNoOutlook | null;
  id: string;
  title: string;
  description: string | null;
  /**
   * A anotação INTERNA do compromisso — o resumo que o assistente grava ao
   * marcar. Distinta de `description`, que é a observação publicável e sobe
   * para o calendário do cliente; esta fica no CRM, e é o que quem vai atender
   * precisa ler. A coluna era gravada e não aparecia em tela nenhuma.
   */
  notes: string | null;
  location_kind: string | null;
  location_details: string | null;
  service_space_id: string | null;
  calendar_resources: { name: string } | { name: string }[] | null;
  starts_at: string;
  ends_at: string;
  time_zone: string;
  status: string;
  revision: number;
  contact_id: string | null;
  conversation_id: string | null;
  /** Quem conduz (#3067): o principal e os adicionais, por id. */
  principal_user_id?: string | null;
  responsaveis?: string[];
  /** Sessão coletiva: a equipe é travada por quem abre a sessão (#3067). */
  equipe_travada?: boolean;
  outcome_source_kind: string | null;
  outcome_recorded_at: string | null;
  recovery: {
    result: string;
    enrollment_id: string | null;
    invalidated_at: string | null;
    enrollment_status: string | null;
    cancel_reason: string | null;
  } | null;
  evidence_messages: Array<{ id: string; body: string | null; sent_at: string }>;
};
const RESULTS: Record<string, string> = {
  started: "Recuperação iniciada",
  other_flow: "Não iniciada: outro acompanhamento já está ativo.",
  ambiguous: "Não iniciada: mais de um fluxo foi configurado para esta falta.",
  not_configured: "Não iniciada: configure um fluxo e habilite-o em um assistente publicado.",
  stale: "Não iniciada: o atendimento ou a resposta do cliente mudou.",
  no_contact: "Sem contato vinculado. Este compromisso não inicia uma recuperação.",
};
const STATUS: Record<string, { rotulo: string; variante: BadgeProps["variant"] }> = {
  pending: { rotulo: "Aguardando confirmação", variante: "warning" },
  confirmed: { rotulo: "Agendado", variante: "info" },
  completed: { rotulo: "Compareceu", variante: "success" },
  no_show: { rotulo: "Faltou", variante: "error" },
  cancelled: { rotulo: "Cancelado", variante: "neutral" },
};
/** Fonte de 16px no celular: abaixo disso o iOS amplia a página ao focar o campo. */
const CAMPO =
  "mt-2 min-h-11 w-full rounded-md border bg-surface p-2 text-base lg:min-h-0 lg:text-sm";

export function DetalheDoCompromisso({
  id,
  onClose,
  podeEditar = true,
}: {
  id: string | null;
  onClose: () => void;
  podeEditar?: boolean;
}) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const qc = useQueryClient();
  const titulo = useRef<HTMLHeadingElement>(null);
  const [evidence, setEvidence] = useState("");
  const [reason, setReason] = useState("");
  const [draftRevision, setDraftRevision] = useState<number | null>(null);
  const [conflict, setConflict] = useState(false);
  const [equipe, setEquipe] = useState<string[] | null>(null);
  const query = useQuery({
    queryKey: ["agenda", "detalhe", id],
    enabled: !!id,
    refetchInterval: 5000,
    queryFn: async () =>
      (await apiClient.get<{ data: Detalhe }>(`/api/v1/agenda/agendamentos/${id}`)).data,
  });
  const a = query.data;
  const formatoDeData =
    a &&
    new Intl.DateTimeFormat(tagDoIdioma, {
      timeZone: a.time_zone,
      dateStyle: "medium",
      timeStyle: "short",
      hourCycle: "h23",
    });
  /*
    Uma vez no alto, a sincronização fica no alto até a gaveta trocar de
    compromisso. A consulta se repete a cada 5s: se o cartão descesse assim que
    o erro sumisse, ele fugiria do dedo e perderia o recibo da decisão tomada.
  */
  const travada =
    !!a &&
    (a.outlook_sync
      ? ["erro", "conflito"].includes(a.outlook_sync.estado)
      : !!a.google_sync && (!!a.google_sync.error || !!a.google_sync.conflict));
  const [comAtencao, setComAtencao] = useState<string | null>(null);
  if (a && travada && comAtencao !== a.id) setComAtencao(a.id);
  const precisaDeAtencao = travada || (!!a && comAtencao === a.id);
  const staleDraft = conflict || (draftRevision !== null && a?.revision !== draftRevision);
  function beginDraft() {
    if (draftRevision === null && a) setDraftRevision(a.revision);
  }
  function resetDraft() {
    setEvidence("");
    setReason("");
    setDraftRevision(null);
    setConflict(false);
    setEquipe(null);
  }
  function mutationFailed(error: unknown) {
    showApiError(
      erroComNomeDoResponsavel(
        error,
        qc.getQueryData<Pessoa[]>(["agenda", "pessoas"]) ?? [],
        t(
          "{nome} não está disponível neste horário. Escolha outro horário ou retire essa pessoa de Quem conduz.",
        ),
      ),
    );
    setConflict(true);
    void query.refetch();
  }
  const mutation = useMutation({
    mutationFn: async (decision: { revision: number; patch: Record<string, unknown> }) =>
      apiClient.patch("/api/v1/agenda/agendamentos", {
        id,
        revision: decision.revision,
        ...decision.patch,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["agenda"] });
      void qc.invalidateQueries({ queryKey: ["agent-inbox"] });
      resetDraft();
    },
    onError: mutationFailed,
  });
  const cancel = useMutation({
    mutationFn: async (decision: { revision: number; reason: string }) =>
      apiClient.delete("/api/v1/agenda/agendamentos", { id, ...decision }),
    onSuccess: () => {
      resetDraft();
      void qc.invalidateQueries({ queryKey: ["agenda"] });
    },
    onError: mutationFailed,
  });
  function decide(patch: Record<string, unknown>) {
    if (a && !staleDraft) mutation.mutate({ revision: draftRevision ?? a.revision, patch });
  }
  /*
    Os blocos cuja POSIÇÃO depende do estado nascem aqui, uma vez cada.
    A presença sobe quando o horário já começou: é a decisão que falta. A
    sincronização sobe quando trava a entrega e, em dia, fica no fim: é
    encanamento, não o que a pessoa abriu a gaveta para ler.
  */
  const sincronizacao = a?.outlook_sync ? (
    <SincronizacaoDoOutlook key={a.id} sync={a.outlook_sync} />
  ) : a?.google_sync ? (
    <SincronizacaoDoCompromisso
      key={a.id}
      id={a.id}
      sync={a.google_sync}
      onSaved={() => void query.refetch()}
    />
  ) : null;
  const jaComecou = !!a && Date.parse(a.starts_at) <= query.dataUpdatedAt;
  const presenca =
    a && formatoDeData ? (
      <div className="space-y-4" data-testid="compromisso-presenca">
        {a.outcome_recorded_at ? (
          <p data-testid="compromisso-autoria-da-presenca">
            {/* #4515: `api_token` é o carimbo do RPC de comparecimento por
                token. Dizer "pela equipe" ali atribuiria a uma pessoa o que
                uma integração declarou. */}
            {a.outcome_source_kind === "api_token"
              ? t("Presença registrada por uma integração (token de API)")
              : t("Presença registrada pela equipe")}
            : {formatoDeData.format(new Date(a.outcome_recorded_at))}
          </p>
        ) : (
          <p className="text-sm text-text-muted">
            {t("O horário sozinho não confirma falta. A equipe precisa registrar o que aconteceu.")}
          </p>
        )}
        {a.recovery ? (
          <div className="rounded-lg border p-3" role="status">
            <p>
              {t(
                a.recovery.invalidated_at && a.recovery.result === "started"
                  ? "Recuperação iniciada e interrompida porque o cliente respondeu."
                  : a.recovery.enrollment_status &&
                      ["cancelled", "completed", "dead"].includes(a.recovery.enrollment_status)
                    ? "Recuperação encerrada. Revise o próximo passo."
                    : (RESULTS[a.recovery.result] ?? "Revise o próximo passo."),
              )}
            </p>
            {a.recovery.cancel_reason ? (
              <p className="mt-2 text-sm">{a.recovery.cancel_reason}</p>
            ) : null}
            {a.recovery.enrollment_id ? (
              <Link
                className="underline"
                href={`/app/ai/followups/enrollments/${a.recovery.enrollment_id}`}
              >
                {t("Abrir acompanhamento")}
              </Link>
            ) : (
              <Link className="underline" href="/app/ai/followups">
                {t("Revisar acompanhamentos")}
              </Link>
            )}
          </div>
        ) : a.status === "no_show" && a.contact_id && a.outcome_recorded_at ? (
          <div role="status" className="rounded-lg border p-3">
            <p>{t("Falta confirmada. O resultado da recuperação ainda não está disponível.")}</p>
            <Link className="underline" href="/app/ai/followups">
              {t("Revisar acompanhamentos")}
            </Link>
          </div>
        ) : null}
        {podeEditar && a.status !== "cancelled" ? (
          <div className="space-y-4">
            <label className="block text-sm">
              {t("Mensagem do cliente usada como evidência (opcional)")}
              <select
                className={CAMPO}
                aria-label={t("Mensagem de evidência")}
                value={evidence}
                onChange={(e) => {
                  beginDraft();
                  setEvidence(e.target.value);
                }}
              >
                <option value="">{t("Confirmação da equipe, sem mensagem")}</option>
                {a.evidence_messages.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.body?.slice(0, 140) ?? t("Mensagem sem texto")}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-sm text-text-muted">
              {t("Ao confirmar, você valida o significado da mensagem para este compromisso.")}
            </p>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
              {(
                [
                  ["completed", "Compareceu"],
                  ["no_show", "Faltou"],
                ] as const
              ).map(([status, label]) => (
                <Button
                  key={status}
                  onClick={() =>
                    decide({
                      status,
                      ...(evidence ? { outcome_message_id: evidence } : {}),
                    })
                  }
                  disabled={
                    mutation.isPending ||
                    staleDraft ||
                    Date.parse(a.starts_at) > query.dataUpdatedAt ||
                    a.status === status
                  }
                >
                  {t(label)}
                </Button>
              ))}
            </div>
            {["pending", "confirmed"].includes(a.status) ? (
              <Button
                variant="outline"
                disabled={mutation.isPending || staleDraft}
                onClick={() =>
                  decide({
                    confirmation_next_at: new Date(Date.now() + 60 * 60_000).toISOString(),
                  })
                }
              >
                {t("Lembrar em uma hora")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    ) : null;
  return (
    <Sheet
      open={!!id}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {/* Quem rola é o corpo, não a gaveta: assim o título e o X ficam parados.
          No celular a gaveta cobre a tela, e um X que rolasse para fora
          deixaria a pessoa sem saída à vista. */}
      <SheetContent
        className="flex flex-col gap-0 overflow-hidden p-0"
        onOpenAutoFocus={(evento) => {
          // O padrão focaria o X, o primeiro botão: quem chega por um link
          // veria o anel de foco em volta de "fechar".
          evento.preventDefault();
          titulo.current?.focus();
        }}
      >
        <SheetHeader className="shrink-0 border-b px-4 pt-4 pr-14 pb-3 sm:px-6 sm:pr-14">
          <SheetTitle
            ref={titulo}
            tabIndex={-1}
            className="leading-tight [overflow-wrap:anywhere] outline-hidden"
          >
            {a?.title ?? t("Compromisso")}
          </SheetTitle>
          {a && formatoDeData ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <p data-testid="compromisso-horario" className="text-sm font-medium">
                {formatoDeData.formatRange(new Date(a.starts_at), new Date(a.ends_at))}
              </p>
              <Badge variant={STATUS[a.status]?.variante ?? "neutral"}>
                {t(STATUS[a.status]?.rotulo ?? a.status)}
              </Badge>
            </div>
          ) : null}
        </SheetHeader>
        <div
          data-testid="compromisso-corpo"
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-4 pb-area-segura sm:px-6"
        >
          {query.isPending ? (
            <p>{t("Carregando…")}</p>
          ) : query.isError ? (
            <div role="alert">
              <p>{t("Este compromisso está indisponível para você.")}</p>
              <Button onClick={() => void query.refetch()}>{t("Tentar novamente")}</Button>
            </div>
          ) : a && formatoDeData ? (
            <div className="space-y-5">
              {staleDraft ? (
                <div
                  role="alert"
                  className="sticky top-0 z-10 space-y-2 rounded-lg border bg-background p-3"
                >
                  <p>
                    {t(
                      "O compromisso mudou ou a alteração não foi concluída. Revise os dados antes de decidir novamente.",
                    )}
                  </p>
                  <Button variant="outline" onClick={resetDraft}>
                    {t("Descartar rascunho e revisar")}
                  </Button>
                </div>
              ) : null}
              {/*
              O SIM que faltava. `pending` é pré-reserva: o horário já está
              segurado, e só vira compromisso quando alguém aprova. A rota
              aceita `confirmed` desde sempre, a IA escreve por
              `crm_confirm_appointment` — e a tela, não. Sem este botão, num
              negócio com `requires_confirmation` o pedido ou é confirmado
              pelo cliente via IA, ou expira em `agenda-expira-pendentes`.
            */}
              {podeEditar && a.status === "pending" ? (
                <Button
                  data-testid="confirmar-compromisso"
                  className="w-full"
                  disabled={mutation.isPending || staleDraft}
                  onClick={() => decide({ status: "confirmed" })}
                >
                  {t("Confirmar horário")}
                </Button>
              ) : null}
              {a.contact_id ? (
                <div className="flex gap-2">
                  {a.conversation_id ? (
                    <Button asChild variant="outline" className="flex-1">
                      <Link href={`/app/inbox/${a.conversation_id}`}>{t("Abrir conversa")}</Link>
                    </Button>
                  ) : null}
                  <Button asChild variant="outline" className="flex-1">
                    <Link href={`/app/contacts/${a.contact_id}`}>{t("Ver contato")}</Link>
                  </Button>
                </div>
              ) : (
                <p className="text-sm text-text-muted">
                  {t("Compromisso pessoal, sem cliente vinculado.")}
                </p>
              )}
              {precisaDeAtencao ? sincronizacao : null}
              {rotuloDoLocal(a.location_kind, a.location_details) ? (
                <p data-testid="compromisso-local">
                  {rotuloDoLocal(a.location_kind, a.location_details)}
                </p>
              ) : null}
              {(() => {
                const spaceName = Array.isArray(a.calendar_resources)
                  ? (a.calendar_resources[0]?.name ?? null)
                  : (a.calendar_resources?.name ?? null);
                return spaceName && a.service_space_id ? (
                  <p data-testid="compromisso-lugar">
                    {t("Lugar")}: {spaceName}
                  </p>
                ) : null;
              })()}
              {a.description?.trim() ? (
                <p data-testid="compromisso-observacao" className="whitespace-pre-wrap">
                  {a.description}
                </p>
              ) : null}
              {/*
              A anotação INTERNA — o resumo que o assistente grava ao marcar, e o
              que quem vai atender precisa ler. É distinta da observação acima:
              aquela sobe para o calendário do cliente, esta fica no CRM. Com
              rótulo, e não o texto solto, porque as duas são texto livre no mesmo
              painel e sem rótulo ninguém sabe qual delas é interna.
            */}
              {a.notes?.trim() ? (
                <div data-testid="compromisso-anotacao">
                  <p className="text-sm text-text-muted">{t("Anotação")}</p>
                  <p className="whitespace-pre-wrap">{a.notes}</p>
                </div>
              ) : null}
              {jaComecou ? presenca : null}
              {a.meeting ? (
                <MeetDoCompromisso
                  id={a.id}
                  revision={a.google_sync?.revision ?? String(a.revision)}
                  meeting={a.meeting}
                  sincronizacaoParada={!a.outlook_sync && !!a.google_sync?.error}
                  onSaved={() => void query.refetch()}
                />
              ) : null}
              {a.principal_user_id ? (
                <ResponsaveisDoCompromisso
                  principalId={a.principal_user_id}
                  gravados={a.responsaveis ?? []}
                  rascunho={equipe}
                  podeEditar={podeEditar && ["pending", "confirmed"].includes(a.status)}
                  desabilitado={mutation.isPending || staleDraft}
                  travada={a.equipe_travada === true}
                  onChange={(ids) => {
                    beginDraft();
                    setEquipe(ids);
                  }}
                  onSalvar={(ids) => decide({ responsible_user_ids: ids })}
                />
              ) : null}
              {jaComecou ? null : presenca}
              {precisaDeAtencao ? null : sincronizacao}
              {podeEditar && a.status !== "cancelled" ? (
                <div className="space-y-4 border-t pt-5">
                  <label className="block text-sm">
                    {t("Motivo do cancelamento")}
                    <input
                      className={CAMPO}
                      value={reason}
                      onChange={(e) => {
                        beginDraft();
                        setReason(e.target.value);
                      }}
                    />
                  </label>
                  <Button
                    variant="outline"
                    disabled={!reason.trim() || cancel.isPending || staleDraft}
                    onClick={() => cancel.mutate({ revision: draftRevision ?? a.revision, reason })}
                  >
                    {t("Cancelar agendamento")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
