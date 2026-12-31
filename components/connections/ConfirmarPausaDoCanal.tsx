"use client";

/**
 * A CONFIRMAÇÃO ANTES DE PAUSAR UM CANAL (#6217).
 *
 * Pausar um canal esconde as conversas dele da caixa de entrada, para o envio
 * e desliga IA, follow-ups e automações do canal. O que chega durante a pausa
 * continua sendo gravado, só fora da tela (lib/channels/desativado.ts). Antes
 * disto o botão agia no primeiro clique, lado a lado com «Reconectar», e um
 * toque acidental no celular fazia o operador achar que o histórico tinha
 * sumido. Este diálogo diz o que muda, avisa que nada é apagado e só deixa a
 * pausa acontecer em «Sim, pausar» — «Cancelar» é o caminho padrão.
 *
 * Vive num componente só para que Conexões e Redes sociais digam exatamente a
 * mesma coisa, sem duas redações que envelhecem em ritmos diferentes.
 */
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useT } from "@/hooks/i18n/useT";

export function ConfirmarPausaDoCanal({
  aberto,
  nomeDoCanal,
  ocupado = false,
  onCancelar,
  onConfirmar,
}: {
  aberto: boolean;
  nomeDoCanal: string;
  ocupado?: boolean;
  onCancelar: () => void;
  onConfirmar: () => void;
}) {
  const t = useT();

  return (
    <AlertDialog open={aberto} onOpenChange={(open) => !open && onCancelar()}>
      <AlertDialogContent data-testid="dialogo-pausar-canal">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("Pausar o canal {nome}?").replace("{nome}", nomeDoCanal)}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>{t("Ao pausar, o sistema vai:")}</p>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  {t(
                    "tirar as conversas deste canal da caixa de entrada, que deixam de aparecer na tela;",
                  )}
                </li>
                <li>
                  {t(
                    "parar o envio de mensagens por este canal; as que chegarem continuam sendo guardadas, fora da tela;",
                  )}
                </li>
                <li>{t("parar a IA, os follow-ups e as automações deste canal.")}</li>
              </ul>
              <p>
                {t(
                  "Nada é apagado: as mensagens, inclusive as que chegarem durante a pausa, voltam a aparecer quando o canal for retomado.",
                )}
              </p>
              <p>{t("Você realmente quer pausar este canal?")}</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {/* «Cancelar» primeiro e com foco padrão: o caminho seguro não é o
              que o operador encontra por engano ao confirmar um toque. */}
          <AlertDialogCancel disabled={ocupado}>{t("Cancelar")}</AlertDialogCancel>
          <Button onClick={onConfirmar} disabled={ocupado}>
            {t("Sim, pausar")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
