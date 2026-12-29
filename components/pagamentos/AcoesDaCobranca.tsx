"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ROLE_RANK } from "@/lib/auth/types";
import { copyToClipboard } from "@/lib/clipboard";
import { Copy } from "@/lib/ui/icons";

import type { CobrancaDaTela } from "./situacao";

/** Copiar link, copiar código e cancelar: os mesmos três botões no cartão e na lista. */
export function AcoesDaCobranca({ cobranca }: { cobranca: CobrancaDaTela }) {
  const t = useT();
  const consultas = useQueryClient();
  const org = useActiveOrg();
  const [confirmando, setConfirmando] = useState(false);
  const podeCancelar = cobranca.cancelavel && org !== null && ROLE_RANK[org.role] >= ROLE_RANK.agent;

  const cancelar = useMutation({
    mutationFn: () => apiClient.post(`/api/v1/pagamentos/cobrancas/${cobranca.id}/cancelar`, {}),
    onSuccess: () => toast.success(t("Cobrança cancelada.")),
    onError: showApiError,
    // Também no erro: "já foi pago" muda o que a tela tem de mostrar.
    onSettled: () => {
      setConfirmando(false);
      void consultas.invalidateQueries({ queryKey: ["cobrancas"] });
    },
  });

  async function copiar(texto: string) {
    if (await copyToClipboard(texto)) toast.success(t("Copiado."));
    else toast.error(t("Não consegui copiar. Selecione o texto e copie à mão."));
  }

  const { link_url: link, pix_copia_e_cola: codigo } = cobranca;
  if (!link && !codigo && !podeCancelar) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {link && (
        <Button type="button" size="sm" variant="outline" className="pointer-coarse:min-h-11" onClick={() => void copiar(link)}>
          <Copy size={14} aria-hidden /> {t("Copiar link")}
        </Button>
      )}
      {codigo && (
        <Button type="button" size="sm" variant="outline" className="pointer-coarse:min-h-11" onClick={() => void copiar(codigo)}>
          <Copy size={14} aria-hidden /> {t("Copiar código Pix")}
        </Button>
      )}
      {podeCancelar && (
        <Button type="button" size="sm" variant="ghost" className="pointer-coarse:min-h-11" onClick={() => setConfirmando(true)}>
          {t("Cancelar cobrança")}
        </Button>
      )}
      <AlertDialog open={confirmando} onOpenChange={(aberto) => !cancelar.isPending && setConfirmando(aberto)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Cancelar esta cobrança?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("O link deixa de valer. Se o cliente já copiou o código Pix, ele ainda pode conseguir pagar: nesse caso a equipe recebe um aviso para conferir.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelar.isPending}>{t("Voltar")}</AlertDialogCancel>
            <Button type="button" variant="destructive" disabled={cancelar.isPending} onClick={() => cancelar.mutate()}>
              {cancelar.isPending ? t("Cancelando…") : t("Cancelar cobrança")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
