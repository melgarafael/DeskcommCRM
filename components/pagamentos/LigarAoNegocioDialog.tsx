"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { AoPagar } from "@/lib/pagamentos/vocabulario";

import type { Preparo } from "./CobrarDialog";
import type { CobrancaDaTela } from "./situacao";

/** A cobrança nasceu sem negócio: a pessoa escolhe entre os abertos do contato. */
export function LigarAoNegocioDialog({ cobranca, onClose }: { cobranca: CobrancaDaTela; onClose: () => void }) {
  const t = useT();
  const consultas = useQueryClient();
  const paga = cobranca.status === "paga";
  const [escolhido, setEscolhido] = useState("");
  const [aoPagar, setAoPagar] = useState<AoPagar>("so_registrar");
  const preparo = useQuery({
    queryKey: ["cobrancas", "preparo", cobranca.conversation_id],
    gcTime: 0,
    retry: false,
    queryFn: async () => (await apiClient.get<{ data: Preparo }>(`/api/v1/conversations/${cobranca.conversation_id}/cobrancas`)).data,
  });
  const ligar = useMutation({
    mutationFn: () => apiClient.patch(`/api/v1/pagamentos/cobrancas/${cobranca.id}`, { lead_id: escolhido, ...(paga ? {} : { ao_pagar: aoPagar }) }),
    onSuccess: () => {
      toast.success(t("Cobrança ligada ao negócio."));
      onClose();
    },
    onError: showApiError,
    onSettled: () => void consultas.invalidateQueries({ queryKey: ["cobrancas"] }),
  });
  const negocios = preparo.data?.negocios ?? [];
  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !ligar.isPending && onClose()}>
      <DialogContent data-testid="ligar-ao-negocio">
        <DialogHeader>
          <DialogTitle>{t("Ligar a um negócio")}</DialogTitle>
          <DialogDescription>
            {paga ? t("O valor pago passa a contar no negócio escolhido. Ele continua aberto.") : t("O pagamento passa a aparecer na história do negócio escolhido.")}
          </DialogDescription>
        </DialogHeader>
        {preparo.isPending ? (
          <Skeleton className="h-10 w-full" />
        ) : preparo.isError ? (
          <p role="alert" className="text-sm text-error-fg">{t("Não consegui ler os negócios deste contato.")}</p>
        ) : negocios.length === 0 ? (
          <p className="text-sm">{t("Este contato não tem negócio aberto.")}</p>
        ) : (
          <>
            <Field label={t("Negócio")}>
              <NativeSelect id={`ligar-${cobranca.id}`} value={escolhido} onChange={(e) => setEscolhido(e.target.value)}>
                <option value="">{t("Escolha o negócio")}</option>
                {negocios.map((n) => (
                  <option key={n.id} value={n.id}>{n.titulo || t("Negócio sem título")}</option>
                ))}
              </NativeSelect>
            </Field>
            {!paga && (
              <Field label={t("Quando pagar")}>
                <NativeSelect id={`ligar-ao-pagar-${cobranca.id}`} value={aoPagar} onChange={(e) => setAoPagar(e.target.value as AoPagar)}>
                  <option value="so_registrar">{t("Só registrar o pagamento")}</option>
                  <option value="ganhar_negocio">{t("Fechar o negócio como ganho")}</option>
                </NativeSelect>
              </Field>
            )}
          </>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={ligar.isPending} onClick={onClose}>{t("Voltar")}</Button>
          <Button type="button" disabled={escolhido === "" || ligar.isPending} onClick={() => ligar.mutate()}>{ligar.isPending ? t("Salvando…") : t("Ligar ao negócio")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
