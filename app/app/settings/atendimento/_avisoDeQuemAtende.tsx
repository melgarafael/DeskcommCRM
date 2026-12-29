"use client";
/**
 * O aviso de quem vai atender (#7065): a porta de `settings.aviso_de_quem_atende`.
 * A regra mora em `lib/atendimento/aviso-de-quem-atende.ts`; a gravação, em
 * `/api/v1/settings/aviso-de-quem-atende`.
 */
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

export function AvisoDeQuemAtende({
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
  const inicial = { ativo, texto: texto ?? t("Você será atendido por {{atendente}}.") };
  const [form, setForm] = useState(inicial);
  const [salvo, setSalvo] = useState(inicial);
  const [isPending, startTransition] = useTransition();
  const sujo = form.ativo !== salvo.ativo || form.texto !== salvo.texto;
  const semNome = !form.texto.includes("{{atendente}}");

  function salvar(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        await apiClient.patch("/api/v1/settings/aviso-de-quem-atende", form);
        setSalvo(form);
        toast.success(t("Aviso salvo."));
      } catch (err) {
        toast.error(err instanceof Error ? t(err.message) : t("Não consegui salvar."));
      }
    });
  }

  return (
    <form onSubmit={salvar} className="flex max-w-3xl flex-col gap-4" data-testid="form-aviso-de-quem-atende">
      <Card className="space-y-4 p-4">
        <div>
          <h2 className="text-sm font-semibold">{t("O cliente é avisado de quem vai atender?")}</h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Ligado, o cliente recebe esta frase quando alguém clica em Assumir ou recebe a conversa por transferência. Sai uma vez por atendente em cada atendimento. Não sai em grupos, nem quando o cliente não escreve há mais de 24 horas. Na transferência, também não sai fora do horário de envio do número.",
            )}
          </p>
          {!podeMudar && (
            <p className="text-xs text-muted-foreground">
              {t("Só um administrador da organização pode mudar esta opção.")}
            </p>
          )}
        </div>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            data-testid="aviso-de-quem-atende-ativo"
            checked={form.ativo}
            disabled={isPending || !podeMudar}
            onChange={(e) => setForm((f) => ({ ...f, ativo: e.target.checked }))}
            className="mt-1 h-4 w-4 shrink-0 accent-primary"
          />
          <span className="text-sm font-medium">{t("Avisar o cliente quem vai atender")}</span>
        </label>
        <div className="max-w-xl space-y-1">
          <Label htmlFor="aviso-de-quem-atende-texto">{t("Texto do aviso")}</Label>
          <Input
            id="aviso-de-quem-atende-texto"
            value={form.texto}
            maxLength={500}
            disabled={isPending || !podeMudar}
            aria-invalid={semNome}
            aria-describedby="aviso-de-quem-atende-ajuda"
            onChange={(e) => setForm((f) => ({ ...f, texto: e.target.value }))}
          />
          <p
            id="aviso-de-quem-atende-ajuda"
            className={semNome ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
          >
            {t("Escreva {{atendente}} onde o nome de quem atende deve aparecer.")}
          </p>
        </div>
      </Card>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending || !podeMudar || !sujo || semNome}>
          {isPending ? t("Salvando…") : t("Salvar aviso")}
        </Button>
        {sujo ? <span className="text-xs text-muted-foreground">{t("Há mudanças não salvas.")}</span> : null}
      </div>
    </form>
  );
}
