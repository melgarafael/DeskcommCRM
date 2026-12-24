"use client";

import * as React from "react";
import { toast } from "sonner";

import { definirAprovacaoDasAnotacoes } from "@/app/actions/settings/definirAprovacaoDasAnotacoes";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { ERROS_DO_LIMITE } from "./_client";

const ID_DO_TITULO = "memoria-aprovacao-titulo";

/**
 * Se a anotação do agente espera aprovação. O administrador da empresa muda; os
 * outros veem o estado. `podeMudar` vem do servidor, com a regra que
 * `definirAprovacaoDasAnotacoes` cobra de novo.
 */
export function AprovacaoDasAnotacoes({
  ligada: ligadaNoServidor,
  podeMudar,
}: {
  ligada: boolean;
  podeMudar: boolean;
}) {
  const t = useT();
  const [ligada, setLigada] = React.useState(ligadaNoServidor);
  const [salvando, startTransition] = React.useTransition();

  function mudar(valor: boolean) {
    startTransition(async () => {
      const r = await definirAprovacaoDasAnotacoes(valor);
      if (r.ok) {
        setLigada(r.ligada);
        toast.success(t("Salvo"));
      } else {
        toast.error(
          r.erro === "sem_permissao"
            ? t("Só um administrador pode mudar esta opção.")
            : t(ERROS_DO_LIMITE[r.erro]),
        );
      }
    });
  }

  return (
    <Card data-testid="memoria-aprovacao">
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <CardTitle id={ID_DO_TITULO}>{t("Aprovar as anotações do agente antes de valerem")}</CardTitle>
          {podeMudar ? (
            <Switch
              checked={ligada}
              onCheckedChange={mudar}
              disabled={salvando}
              aria-labelledby={ID_DO_TITULO}
            />
          ) : (
            <Badge variant={ligada ? "success" : "neutral"}>{ligada ? t("Ligada") : t("Desligada")}</Badge>
          )}
        </div>
        <CardDescription>
          {t(
            "Ligada: a anotação nova de um agente espera em Aguardando aprovação até um gerente ou administrador decidir. Desligada: ela vale na hora, para todos os agentes, sem ninguém conferir.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-1 text-xs text-muted-foreground">
        <p>
          {t(
            "A troca vale para as próximas anotações. A que está pendente continua pendente até alguém decidir, e a que já vale continua valendo.",
          )}
        </p>
        <p>{t("Vale para toda a empresa. Só administradores podem mudar.")}</p>
      </CardContent>
    </Card>
  );
}
