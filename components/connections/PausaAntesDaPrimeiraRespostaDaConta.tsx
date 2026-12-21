"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";

import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

/**
 * Opção POR CONEXÃO de não pausar a IA antes da primeira resposta do contato
 * (#6779). Nasce desligada (ausente no metadata da conexão) e só o booleano
 * `true` liga. Vale para a prospecção externa nas redes sociais, onde a
 * primeira fala sai pelo celular antes de o contato responder.
 */
export function PausaAntesDaPrimeiraRespostaDaConta({ channelId }: { channelId: string }) {
  const t = useT();
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState(false);
  const query = useQuery({
    queryKey: ["channel-pausa-antes-da-primeira-resposta", channelId],
    queryFn: async () =>
      (
        await apiClient.get<{ data: { ligado: boolean } }>(
          `/api/v1/channel-sessions/${channelId}/pausa-antes-da-primeira-resposta`,
        )
      ).data,
  });

  const ligado = query.data?.ligado === true;

  async function alternar(novo: boolean) {
    setSalvando(true);
    setErro(false);
    try {
      await apiClient.patch(`/api/v1/channel-sessions/${channelId}/pausa-antes-da-primeira-resposta`, {
        ligado: novo,
      });
      toast.success(t("Configuração salva."));
      await query.refetch();
    } catch {
      setErro(true);
    } finally {
      setSalvando(false);
    }
  }

  const inputId = `nao-pausar-antes-da-primeira-resposta-${channelId}`;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-start gap-2">
        <input
          id={inputId}
          type="checkbox"
          className="mt-0.5 h-4 w-4"
          checked={ligado}
          disabled={salvando || query.isLoading || query.isError}
          onChange={(e) => void alternar(e.target.checked)}
        />
        {/* Rótulo e ajuda na mesma coluna: a ajuda começa onde o texto do
            rótulo começa, qualquer que seja a largura da caixinha. */}
        <div className="flex flex-col gap-1">
          <Label htmlFor={inputId} className="text-sm font-normal leading-snug">
            {t("Não pausar a IA antes da primeira resposta do contato (prospecção externa)")}
          </Label>
          {/* O alcance em uma frase, como na opção da prospecção (#5179): a caixa
              vale para TODA conversa começada pela equipe nesta conta, não só a do
              agente externo, e só até a primeira resposta do contato. */}
          <p className="text-xs text-muted-foreground">
            {t(
              "Vale para toda conversa que a sua equipe começar nesta conta, até o contato responder pela primeira vez. Depois disso, cada mensagem enviada fora do CRM pausa a IA como sempre.",
            )}
          </p>
        </div>
      </div>
      {(erro || query.isError) && (
        <p role="alert" className="text-xs text-destructive">
          {t("Não foi possível mudar o estado do canal.")}
        </p>
      )}
    </div>
  );
}
