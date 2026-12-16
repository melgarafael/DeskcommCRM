"use client";

/**
 * A CONFIRMAÇÃO QUE FALTAVA ANTES DE RECONECTAR UM NÚMERO RESTRITO (#5892).
 *
 * O cartão de Conexões já dizia que o número estava restrito (`DefeitoDoNumero`,
 * do #5891), mas o botão «Reconectar» continuava a um clique — e o clique é o
 * que o operador dá quando a conexão oscila. Num número restrito isso é o pior
 * remédio: o WhatsApp desvincula os dispositivos conectados, e reiniciar não
 * desfaz a restrição. Numa instalação real foram 38 reconectações num mês.
 *
 * Este diálogo é a pausa que faltava. Ele NÃO bloqueia: quem precisa reconectar
 * agora — porque o aparelho caiu de vez, por exemplo — escolhe «Reconectar mesmo
 * assim» e a rota recebe `confirmar_restrito: true`. O padrão é «Esperar»,
 * porque esperar é o que de fato faz a restrição passar.
 *
 * O prazo (`ate`) só aparece quando existe: a sonda ainda não guarda
 * `timeEnforcementEnds`/`cycleEnd`, e inventar uma data seria pior que não
 * mostrar nenhuma.
 */
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";

export function DialogoDeNumeroRestrito({
  aberto,
  ate,
  ocupado = false,
  onEsperar,
  onConfirmar,
}: {
  aberto: boolean;
  /** Quando a restrição termina, em ISO 8601 — ou `null` quando não se sabe. */
  ate: string | null;
  ocupado?: boolean;
  onEsperar: () => void;
  onConfirmar: () => void;
}) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  if (!aberto) return null;

  return (
    <Dialog open onOpenChange={(o) => !o && onEsperar()}>
      <DialogContent className="sm:max-w-md" data-testid="dialogo-numero-restrito">
        <DialogHeader>
          <DialogTitle>{t("Reconectar não desfaz a restrição")}</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-2">
              <p>
                {t(
                  "O WhatsApp restringiu este número para contatos novos. Reconectar não tira a restrição: o número pode desconectar de novo, e o aparelho pode ser desvinculado.",
                )}
              </p>
              {ate && (
                <p>
                  {`${t("O prazo informado termina em")} ${new Date(ate).toLocaleString(tagDoIdioma)}.`}
                </p>
              )}
              <p>{t("O que faz a restrição passar é esperar: ela se desfaz sozinha no prazo.")}</p>
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" disabled={ocupado} onClick={onConfirmar}>
            {t("Reconectar mesmo assim")}
          </Button>
          {/* `autoFocus` para o foco nascer na saída segura mesmo com o botão
              primário à direita: teclado e leitor de tela não podem começar no
              caminho que o produto desaconselha. */}
          <Button autoFocus disabled={ocupado} onClick={onEsperar}>
            {t("Esperar")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
