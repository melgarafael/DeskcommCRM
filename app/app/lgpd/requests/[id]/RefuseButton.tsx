"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useT } from "@/hooks/i18n/useT";
import { XCircle } from "@/lib/ui/icons";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { apiClient } from "@/lib/api/client";
import { podeSerRecusado } from "@/lib/lgpd/types";

/** O estado do aviso ao titular que a rota devolve junto da recusa (#6739). */
interface AvisoDaRecusa {
  enviado?: boolean;
  causa?: string;
}

/**
 * O que quem recusou precisa saber sobre o aviso ao titular. A recusa já está
 * gravada em todos os casos; o que muda é se o motivo digitado chegou a ele.
 */
export function desfechoDoAviso(
  aviso: AvisoDaRecusa | undefined,
  t: (texto: string) => string,
): { tom: "success" | "warning"; texto: string } {
  if (aviso?.enviado) {
    return {
      tom: "success",
      texto: t("Solicitação recusada. O aviso da recusa, com o motivo, foi enviado por e-mail ao titular."),
    };
  }
  switch (aviso?.causa) {
    case "email_nao_configurado":
      return {
        tom: "warning",
        texto: t("Solicitação recusada. O aviso ao titular não foi enviado porque o envio de e-mail não está configurado nesta instalação."),
      };
    case "falha_envio":
      return {
        tom: "warning",
        texto: t("Solicitação recusada. O envio do aviso ao titular falhou; o motivo ficou na auditoria."),
      };
    case "sem_email":
      return {
        tom: "warning",
        texto: t("Solicitação recusada. O aviso não foi enviado porque o pedido não tem e-mail do titular."),
      };
    case "ja_avisado":
      return {
        tom: "warning",
        texto: t("Solicitação recusada. O titular já tinha recebido um aviso de recusa antes, por isso nada foi enviado agora: o motivo digitado aqui não chegou a ele."),
      };
    case "so_fora_do_brasil":
      return {
        tom: "success",
        texto: t("Solicitação recusada. Pelo país da empresa, nenhum aviso é enviado ao titular; o motivo ficou só na auditoria."),
      };
    default:
      return { tom: "success", texto: t("Solicitação recusada.") };
  }
}

interface RefuseButtonProps {
  requestId: string;
  requestType: string;
  status: string;
  attempts: number;
  errorMessage: string | null;
  /** Nulo quando nenhuma passada executou; o worker grava antes do 1º efeito (#6741). */
  execucaoIniciadaEm: string | null;
  requestPayload: unknown;
}

/** Recusa o pedido com motivo (#6680). A tela já é só de admin (`page.tsx`). */
export function RefuseButton({
  requestId,
  requestType,
  status,
  attempts,
  errorMessage,
  execucaoIniciadaEm,
  requestPayload,
}: RefuseButtonProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);
  const { mutate, isPending } = useMutation({
    mutationFn: (refused_reason: string) =>
      apiClient.post<{ data?: { aviso?: AvisoDaRecusa } }>(
        `/api/v1/lgpd/requests/${requestId}/refuse`,
        { refused_reason },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["lgpd-request", requestId] });
      void queryClient.invalidateQueries({ queryKey: ["lgpd-requests"] });
    },
  });

  if (
    !podeSerRecusado({
      status,
      attempts,
      request_type: requestType,
      error_message: errorMessage,
      execucao_iniciada_em: execucaoIniciadaEm,
      request_payload: requestPayload,
    })
  )
    return null;

  const isValid = reason.trim().length >= 10;

  function handleConfirm() {
    if (!isValid) return;
    mutate(reason.trim(), {
      onSuccess: (resposta) => {
        const { tom, texto } = desfechoDoAviso(resposta?.data?.aviso, t);
        if (tom === "warning") toast.warning(texto, { duration: 10_000 });
        else toast.success(texto, { duration: 8_000 });
        setOpen(false);
        setReason("");
      },
      onError: () => {
        toast.error(t("Falha ao recusar a solicitação. Tente novamente."));
      },
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="outline" className="gap-2">
          <XCircle size={16} aria-hidden />
          {t("Recusar")}
        </Button>
      </AlertDialogTrigger>

      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("Recusar solicitação")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              "Recuse quando a solicitação não é desta empresa ou não procede. Nenhum dado é apagado e o aviso de prazo para. O que acontece com o motivo depende do país da empresa em Configurações › Organização: com Portugal, Ucrânia ou Outro país, o titular recebe por e-mail o aviso da recusa com o motivo escrito aqui, se houver e-mail dele e o envio de e-mail estiver configurado; com Brasil ou com o país em branco, nada é enviado ao titular e o motivo fica só na auditoria.",
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-2 py-2">
          <Label htmlFor="refused_reason">
            {t("Motivo")}{" "}
            <span className="text-muted-foreground text-xs">({t("mínimo 10 caracteres")})</span>
          </Label>
          <Textarea
            id="refused_reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t("Por que esta solicitação está sendo recusada (o titular pode ler este texto)…")}
            rows={3}
            maxLength={500}
            className="resize-none"
          />
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              e.preventDefault();
              handleConfirm();
            }}
            disabled={!isValid || isPending}
          >
            {isPending ? t("Recusando…") : t("Confirmar recusa")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
