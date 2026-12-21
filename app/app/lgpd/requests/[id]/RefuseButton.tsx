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

interface RefuseButtonProps {
  requestId: string;
  status: string;
  attempts: number;
  requestPayload: unknown;
}

/** Recusa o pedido com motivo (#6680). A tela já é só de admin (`page.tsx`). */
export function RefuseButton({ requestId, status, attempts, requestPayload }: RefuseButtonProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);
  const { mutate, isPending } = useMutation({
    mutationFn: (refused_reason: string) =>
      apiClient.post(`/api/v1/lgpd/requests/${requestId}/refuse`, { refused_reason }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["lgpd-request", requestId] });
      void queryClient.invalidateQueries({ queryKey: ["lgpd-requests"] });
    },
  });

  if (!podeSerRecusado({ status, attempts, request_payload: requestPayload })) return null;

  const isValid = reason.trim().length >= 10;

  function handleConfirm() {
    if (!isValid) return;
    mutate(reason.trim(), {
      onSuccess: () => {
        toast.success(t("Solicitação recusada."));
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
              "Recuse quando a solicitação não é desta empresa ou não procede. Nenhum dado é apagado e o aviso de prazo para. Se a empresa está fora do Brasil, o titular recebe por e-mail o aviso da recusa com o motivo escrito aqui (quando há e-mail dele e o envio de e-mail está configurado). No Brasil, nada é enviado ao titular e o motivo fica só na auditoria.",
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
