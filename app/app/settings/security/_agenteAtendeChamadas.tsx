"use client";

/**
 * "Agente de voz atende ligações do WhatsApp" — desligada por padrão. A chave
 * salva no clique; o caminho do WaCalls que a lê mora em
 * `lib/wacalls/atendimento-por-agente.ts`.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { definirAgenteAtendeChamadas } from "@/app/actions/settings/definirAgenteAtendeChamadas";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";

const ERRO: Record<string, string> = {
  unauthenticated: "Sua sessão expirou. Entre de novo.",
  forbidden_tenant: "Você não está em nenhuma organização ativa.",
  forbidden_role: "Só um administrador da organização pode mudar esta opção.",
  mfa_required: "Confirme o segundo fator para salvar esta mudança.",
};

export function AgenteAtendeChamadas({ ligado }: { ligado: boolean }) {
  const t = useT();
  const router = useRouter();
  const [valor, setValor] = useState(ligado);
  const [isPending, startTransition] = useTransition();

  function mudar(novo: boolean) {
    setValor(novo);
    startTransition(async () => {
      const r = await definirAgenteAtendeChamadas(novo);
      if (r.ok) {
        toast.success(t("Opção salva."));
        router.refresh();
        return;
      }
      setValor(!novo);
      toast.error(t(ERRO[r.error] ?? "Não consegui salvar agora."));
    });
  }

  return (
    <Card className="p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor="agent_answers_calls">{t("Agente de voz atende ligações do WhatsApp")}</Label>
          <p className="max-w-2xl text-xs text-muted-foreground">
            {t(
              "Quando alguém liga por voz para o WhatsApp dos seus números, o agente de voz ativo atende a ligação sem passar por um atendente. Vem desligado: a chamada toca no painel como antes. Vale só para ligações recebidas; o agente não disca.",
            )}
          </p>
        </div>
        <Switch
          id="agent_answers_calls"
          checked={valor}
          disabled={isPending}
          onCheckedChange={mudar}
        />
      </div>
    </Card>
  );
}
