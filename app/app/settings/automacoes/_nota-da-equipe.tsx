"use client";

/**
 * O interruptor POR EMPRESA da nota nas conversas da equipe (#5348).
 *
 * Salva no clique, como o de `ai_decide`. Nasce DESLIGADO: a leitura gasta IA e
 * manda a conversa da equipe para o provedor; cada empresa escolhe ligar. O
 * teto diário aparece aqui porque é a outra metade da mesma decisão de custo.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { definirNotaDaEquipeDaEmpresa } from "@/app/actions/settings/definirNotaDaEquipeDaEmpresa";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

const ERRO: Record<string, string> = {
  unauthenticated: "Sua sessão expirou. Entre de novo.",
  forbidden_tenant: "Você não está em nenhuma organização ativa.",
  forbidden_role: "Só um gerente ou administrador da organização pode mudar esta configuração.",
  mfa_required: "Confirme o segundo fator para salvar esta mudança.",
};

export function InterruptorNotaDaEquipe({
  ligado,
  idioma,
  teto,
}: {
  ligado: boolean;
  idioma: Idioma;
  teto: number;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const router = useRouter();
  const [valor, setValor] = useState(ligado);
  const [isPending, startTransition] = useTransition();

  function mudar(novo: boolean) {
    setValor(novo);
    startTransition(async () => {
      const r = await definirNotaDaEquipeDaEmpresa(novo);
      if (r.ok) {
        toast.success(t("Configuração salva."));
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
          <Label htmlFor="nota_da_equipe_empresa">{t("Dar nota às conversas da equipe")}</Label>
          <p className="max-w-2xl text-xs text-muted-foreground">
            {t(
              "Lê as conversas que a sua equipe conduz sem o agente e anota compromissos, objeções e a chance de compra do negócio.",
            )}
          </p>
          <p className="max-w-2xl text-xs text-muted-foreground">
            {t(
              "Cada leitura gasta IA e manda a conversa da equipe para o provedor. Desligada, a rotina agendada não lê nada. Ligada, a empresa lê até {teto} conversas por dia.",
            ).replace("{teto}", String(teto))}
          </p>
        </div>
        <Switch
          id="nota_da_equipe_empresa"
          checked={valor}
          disabled={isPending}
          onCheckedChange={mudar}
        />
      </div>
    </Card>
  );
}
