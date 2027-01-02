"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { updateVideochamada } from "@/app/actions/settings/updateVideochamada";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputAction } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LinhaDeAjuste } from "@/components/ui/linha-de-ajuste";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";

const FALHAS: Record<string, string> = {
  endereco_invalido: "Digite um endereço que comece com https://.",
  write_failed: "Não deu para salvar. Tente de novo em instantes.",
};

/**
 * O servidor de videochamada, ligado e desligado aqui mesmo. Desligar mantém o
 * endereço: serve para tirar o botão da frente da equipe enquanto o serviço de
 * fora está com problema.
 */
export function LinhaDaVideochamada({
  ligada: ligadaInicial,
  endereco: enderecoInicial,
  semResposta,
}: {
  ligada: boolean;
  endereco: string | null;
  semResposta: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [ligada, setLigada] = useState(ligadaInicial);
  const [endereco, setEndereco] = useState(enderecoInicial ?? "");
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, iniciar] = useTransition();
  const mudou = endereco.trim() !== (enderecoInicial ?? "");

  function salvar(proximaLigada: boolean) {
    const anterior = ligada;
    setErro(null);
    setLigada(proximaLigada);
    iniciar(async () => {
      const r = await updateVideochamada({ ligada: proximaLigada, endereco });
      if (!r.ok) {
        setLigada(anterior);
        setErro(
          t(
            ehRecusaDeEscrita(r.error)
              ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]
              : (FALHAS[r.error] ?? FALHAS.write_failed!),
          ),
        );
        return;
      }
      toast.success(proximaLigada ? t("Videochamada ligada.") : t("Videochamada desligada."));
      router.refresh();
    });
  }

  return (
    <LinhaDeAjuste
      id="videochamada_jitsi"
      data-recurso="videochamada_jitsi"
      rotulo={t("Videochamada (Jitsi Meet)")}
      htmlFor="videochamada"
      estado={ligada && semResposta ? <Badge variant="warning">{t("Sem resposta")}</Badge> : null}
      descricao={t(
        "O botão Vídeo da conversa abre uma sala, e o contato entra pelo link, sem instalar nada.",
      )}
      controle={
        <Switch
          id="videochamada"
          checked={ligada}
          onCheckedChange={salvar}
          disabled={pendente || (!ligada && endereco.trim() === "")}
          aria-label={t("Videochamada (Jitsi Meet)")}
        />
      }
    >
      <div className="max-w-xl space-y-2 pt-2">
        {ligada && semResposta ? (
          <p className="text-sm text-warning-fg">
            {t(
              "O servidor não abriu uma sala agora. Desligue até ele voltar, ou troque o endereço.",
            )}
          </p>
        ) : null}
        <InputAction
          label={t("Endereço do servidor")}
          description={t(
            "O meet.jit.si é público e pede conta de quem abre a sala. Um servidor próprio não depende disso.",
          )}
          error={erro ?? undefined}
          action={
            <Button
              type="button"
              variant="outline"
              onClick={() => salvar(ligada)}
              disabled={pendente || !mudou}
            >
              {pendente ? t("Salvando…") : t("Salvar")}
            </Button>
          }
        >
          <Input
            id="videochamada-endereco"
            value={endereco}
            onChange={(e) => setEndereco(e.target.value)}
            inputMode="url"
            spellCheck={false}
            placeholder="https://meet.jit.si"
            disabled={pendente}
          />
        </InputAction>
      </div>
    </LinhaDeAjuste>
  );
}
