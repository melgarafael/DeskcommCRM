"use client";
/**
 * A mensagem de encerramento (#7087): a porta de `settings.mensagem_de_encerramento`.
 * A regra mora em `lib/atendimento/mensagem-de-encerramento.ts`; a gravação, em
 * `/api/v1/settings/mensagem-de-encerramento`.
 */
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

export function MensagemDeEncerramento({
  ativo,
  texto,
  podeMudar,
}: {
  ativo: boolean;
  texto: string | null;
  /** Espelha o `admin` que a rota cobra. Cortesia, não autorização. */
  podeMudar: boolean;
}) {
  const t = useT();
  // Sem texto gravado, a frase de exemplo já vem no idioma de quem configura.
  const inicial = { ativo, texto: texto ?? t("Seu atendimento foi finalizado.") };
  const [form, setForm] = useState(inicial);
  const [salvo, setSalvo] = useState(inicial);
  const [isPending, startTransition] = useTransition();
  const sujo = form.ativo !== salvo.ativo || form.texto !== salvo.texto;
  const travado = isPending || !podeMudar;

  function salvar(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        await apiClient.patch("/api/v1/settings/mensagem-de-encerramento", form);
        setSalvo(form);
        toast.success(t("Opção salva."));
      } catch (err) {
        toast.error(err instanceof Error ? t(err.message) : t("Não consegui salvar agora."));
      }
    });
  }

  return (
    <Card className="p-6" data-testid="mensagem-de-encerramento">
      <form onSubmit={salvar} className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <Label htmlFor="mensagem_de_encerramento">{t("Avisar o cliente ao encerrar")}</Label>
            <p className="max-w-2xl text-xs text-muted-foreground">
              {t(
                "Ligada, o cliente recebe esta mensagem quando o atendimento é encerrado, antes da pesquisa de satisfação. Só sai se ele escreveu nas últimas 24 horas. Não sai em grupos, para contato bloqueado ou pessoal, nem fora do horário de envio do número.",
              )}
            </p>
            {!podeMudar && (
              <p className="text-xs text-muted-foreground">
                {t("Só um administrador da organização pode mudar esta opção.")}
              </p>
            )}
          </div>
          <Switch
            id="mensagem_de_encerramento"
            checked={form.ativo}
            disabled={travado}
            onCheckedChange={(novo) => setForm((f) => ({ ...f, ativo: novo }))}
          />
        </div>
        <div className="flex max-w-2xl flex-col gap-1">
          <Label htmlFor="mensagem_de_encerramento_texto">{t("Mensagem ao encerrar")}</Label>
          <Textarea
            id="mensagem_de_encerramento_texto"
            maxLength={500}
            value={form.texto}
            disabled={travado}
            onChange={(e) => setForm((f) => ({ ...f, texto: e.target.value }))}
          />
        </div>
        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" disabled={travado || !sujo || form.texto.trim() === ""}>
            {isPending ? t("Salvando…") : t("Salvar mensagem de encerramento")}
          </Button>
          {sujo ? <span className="text-xs text-muted-foreground">{t("Há mudanças não salvas.")}</span> : null}
        </div>
      </form>
    </Card>
  );
}
