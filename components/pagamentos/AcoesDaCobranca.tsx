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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ROLE_RANK } from "@/lib/auth/types";
import { copyToClipboard } from "@/lib/clipboard";
import { MOTIVOS_DE_BAIXA, type MotivoDeBaixa } from "@/lib/pagamentos/vocabulario";
import { Copy } from "@/lib/ui/icons";
import { randomId } from "@/lib/random-id";

import { CobrarDialog } from "./CobrarDialog";
import { LigarAoNegocioDialog } from "./LigarAoNegocioDialog";
import { ROTULO_DA_BAIXA, type CobrancaDaTela } from "./situacao";

/** O que dá para fazer com uma cobrança: os mesmos botões no cartão e na lista. */
export function AcoesDaCobranca({ cobranca }: { cobranca: CobrancaDaTela }) {
  const t = useT();
  const consultas = useQueryClient();
  const org = useActiveOrg();
  const [confirmando, setConfirmando] = useState(false);
  const [dandoBaixa, setDandoBaixa] = useState(false);
  const [revisando, setRevisando] = useState(false);
  const [ligando, setLigando] = useState(false);
  const sugerida = cobranca.status === "sugerida";
  const [motivo, setMotivo] = useState<MotivoDeBaixa>(cobranca.confirmacao_manual ? "conferido_na_conta" : "recebido_por_fora");
  const papel = org === null ? 0 : ROLE_RANK[org.role];
  const podeCancelar = cobranca.cancelavel && papel >= ROLE_RANK.agent;
  const podeReenviar = cobranca.reenviavel && papel >= ROLE_RANK.agent;
  const podeDarBaixa = cobranca.aceita_baixa && papel >= ROLE_RANK.manager;
  const podeLigar = cobranca.aceita_negocio && cobranca.conversation_id !== null && papel >= ROLE_RANK.agent;
  const rotuloDaBaixa = cobranca.status === "a_conferir" ? t("Dar como paga") : t("Marcar como paga");

  const cancelar = useMutation({
    mutationFn: () => apiClient.post(`/api/v1/pagamentos/cobrancas/${cobranca.id}/cancelar`, {}),
    onSuccess: () => toast.success(sugerida ? t("Sugestão descartada.") : t("Cobrança cancelada.")),
    onError: showApiError,
    // Também no erro: "já foi pago" muda o que a tela tem de mostrar.
    onSettled: () => {
      setConfirmando(false);
      void consultas.invalidateQueries({ queryKey: ["cobrancas"] });
    },
  });

  const reenviar = useMutation({
    mutationFn: () => apiClient.post(`/api/v1/pagamentos/cobrancas/${cobranca.id}/reenviar`, {}, { idempotencyKey: randomId() }),
    onSuccess: () => toast.success(t("Cobrança enviada de novo.")),
    onError: showApiError,
    onSettled: () => void consultas.invalidateQueries({ queryKey: ["cobrancas"] }),
  });
  const baixa = useMutation({
    mutationFn: () => apiClient.post(`/api/v1/pagamentos/cobrancas/${cobranca.id}/baixa`, { motivo }),
    onSuccess: () => toast.success(t("Cobrança marcada como paga.")),
    onError: showApiError,
    onSettled: () => {
      setDandoBaixa(false);
      void consultas.invalidateQueries({ queryKey: ["cobrancas"] });
    },
  });

  async function copiar(texto: string) {
    if (await copyToClipboard(texto)) toast.success(t("Copiado."));
    else toast.error(t("Não consegui copiar. Selecione o texto e copie à mão."));
  }

  const { link_url: link, pix_copia_e_cola: codigo } = cobranca;
  if (!link && !codigo && !podeCancelar && !podeReenviar && !podeDarBaixa && !podeLigar) return null;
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
      {podeReenviar && (
        <Button type="button" size="sm" variant="outline" className="pointer-coarse:min-h-11" disabled={reenviar.isPending} onClick={() => reenviar.mutate()}>
          {reenviar.isPending ? t("Enviando…") : t("Enviar de novo")}
        </Button>
      )}
      {podeDarBaixa && (
        <Button type="button" size="sm" variant="ghost" className="pointer-coarse:min-h-11" onClick={() => setDandoBaixa(true)}>
          {rotuloDaBaixa}
        </Button>
      )}
      {podeLigar && (
        <Button type="button" size="sm" variant="ghost" className="pointer-coarse:min-h-11" onClick={() => setLigando(true)}>
          {t("Ligar a um negócio")}
        </Button>
      )}
      {ligando && <LigarAoNegocioDialog cobranca={cobranca} onClose={() => setLigando(false)} />}
      {sugerida && podeCancelar && cobranca.conversation_id && (
        <Button type="button" size="sm" className="pointer-coarse:min-h-11" disabled={cancelar.isPending} onClick={() => setRevisando(true)}>
          {t("Revisar e cobrar")}
        </Button>
      )}
      {podeCancelar && (
        // Descartar não pergunta: nada foi enviado ao cliente.
        <Button type="button" size="sm" variant="ghost" className="pointer-coarse:min-h-11" disabled={cancelar.isPending} onClick={() => (sugerida ? cancelar.mutate() : setConfirmando(true))}>
          {sugerida ? t("Descartar") : t("Cancelar cobrança")}
        </Button>
      )}
      {revisando && cobranca.conversation_id && (
        <CobrarDialog
          conversationId={cobranca.conversation_id}
          sugestao={cobranca}
          onClose={() => {
            setRevisando(false);
            void consultas.invalidateQueries({ queryKey: ["cobrancas"] });
          }}
        />
      )}
      <AlertDialog open={confirmando} onOpenChange={(aberto) => !cancelar.isPending && setConfirmando(aberto)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Cancelar esta cobrança?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {cobranca.confirmacao_manual
                ? t("Ela sai da lista das abertas, mas o código Pix que o cliente recebeu continua funcionando. Avise que ele não deve mais pagar.")
                : t("O link deixa de valer. Se o cliente já copiou o código Pix, ele ainda pode conseguir pagar: nesse caso a equipe recebe um aviso para conferir.")}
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
      <Dialog open={dandoBaixa} onOpenChange={(aberto) => !baixa.isPending && setDandoBaixa(aberto)}>
        <DialogContent data-testid="baixa-dialog">
          <DialogHeader>
            <DialogTitle>{rotuloDaBaixa}</DialogTitle>
            <DialogDescription>
              {cobranca.status === "a_conferir"
                ? t("O dinheiro que chegou passa a valer como pagamento desta cobrança.")
                : cobranca.confirmacao_manual
                  ? t("Confira antes no extrato da empresa se o dinheiro caiu.")
                  : t("Use quando o cliente pagou de outro jeito. O link desta cobrança deixa de valer.")}{" "}
              {cobranca.ao_pagar === "ganhar_negocio" && cobranca.lead_id !== null ? t("O negócio é marcado como ganho.") : ""}
            </DialogDescription>
          </DialogHeader>
          <Field label={t("Por quê")}>
            <NativeSelect id={`baixa-${cobranca.id}`} value={motivo} onChange={(e) => setMotivo(e.target.value as MotivoDeBaixa)}>
              {MOTIVOS_DE_BAIXA.map((m) => (
                <option key={m} value={m}>{t(ROTULO_DA_BAIXA[m])}</option>
              ))}
            </NativeSelect>
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={baixa.isPending} onClick={() => setDandoBaixa(false)}>{t("Voltar")}</Button>
            <Button type="button" disabled={baixa.isPending} onClick={() => baixa.mutate()}>{baixa.isPending ? t("Salvando…") : rotuloDaBaixa}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
