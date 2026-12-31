"use client";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { definirAvisoDeLogin } from "@/app/actions/settings/definirAvisoDeLogin";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useAvisoDeCaso } from "@/hooks/ai/useAvisoDeCaso";
import { useT } from "@/hooks/i18n/useT";

export function AvisoDeLogin({ ligada }: { ligada: boolean }) {
  const t = useT();
  const [valor, setValor] = useState(ligada);
  const [pendente, startTransition] = useTransition();
  const { data: estado } = useAvisoDeCaso();
  const principalDesligado =
    estado !== undefined && !(estado.config?.ligado && estado.config.channel_session_id);
  return (
    <Card className="p-4">
      <div className="flex items-start gap-3">
        <Switch
          id="avisar_login_no_whatsapp"
          checked={valor}
          disabled={pendente}
          onCheckedChange={(novo) =>
            startTransition(async () => {
              const r = await definirAvisoDeLogin(novo);
              if (!r.ok) {
                toast.error(t(r.error ?? "Não foi possível salvar."));
                return;
              }
              setValor(novo);
              toast.success(t("Opção salva."));
            })
          }
        />
        <div className="space-y-1">
          <Label htmlFor="avisar_login_no_whatsapp" className="text-sm font-medium">
            {t("Avisar também sobre a segurança do login")}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              "Manda uma mensagem quando o login de alguém da equipe é trancado ou quando há muitas senhas erradas em contas diferentes. A mensagem leva o nome da pessoa e vai para o mesmo número dos avisos acima, por uma conexão que aceite texto livre.",
            )}
          </p>
          {valor && principalDesligado ? (
            <p className="text-xs text-muted-foreground">
              {t(
                "Nenhum aviso de login sai enquanto \"Receber avisos no WhatsApp\" estiver desligado. Ligue essa opção acima e salve.",
              )}
            </p>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
