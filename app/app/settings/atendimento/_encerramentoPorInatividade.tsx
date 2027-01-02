"use client";
/**
 * Encerrar por inatividade: a porta de `settings.encerramento_por_inatividade`.
 * A regra mora em `lib/atendimento/encerramento-por-inatividade.ts`; a gravação,
 * em `/api/v1/settings/encerramento-por-inatividade`.
 */
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { MINUTOS_MAXIMOS, MINUTOS_MINIMOS } from "@/lib/atendimento/encerramento-por-inatividade";

export function EncerramentoPorInatividade({
  ativo,
  minutos,
  podeMudar,
}: {
  ativo: boolean;
  minutos: number;
  /** Espelha o `admin` que a rota cobra. Cortesia, não autorização. */
  podeMudar: boolean;
}) {
  const t = useT();
  const inicial = { ativo, minutos: String(minutos) };
  const [form, setForm] = useState(inicial);
  const [salvo, setSalvo] = useState(inicial);
  const [isPending, startTransition] = useTransition();
  const valor = Number(form.minutos);
  const invalido = !Number.isInteger(valor) || valor < MINUTOS_MINIMOS || valor > MINUTOS_MAXIMOS;
  const sujo = form.ativo !== salvo.ativo || form.minutos !== salvo.minutos;
  const travado = isPending || !podeMudar;

  function salvar(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        await apiClient.patch("/api/v1/settings/encerramento-por-inatividade", {
          ativo: form.ativo,
          minutos: valor,
        });
        setSalvo(form);
        toast.success(t("Opção salva."));
      } catch (err) {
        toast.error(err instanceof Error ? t(err.message) : t("Não consegui salvar agora."));
      }
    });
  }

  return (
    <Card className="p-6" data-testid="encerramento-por-inatividade">
      <form onSubmit={salvar} className="flex flex-col gap-4" noValidate>
        <div className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <Label htmlFor="encerramento_por_inatividade">{t("Encerrar por inatividade")}</Label>
            <p className="max-w-2xl text-xs text-muted-foreground">
              {t(
                "Ligada, o atendimento é encerrado quando o cliente não responde à última mensagem dentro do prazo. Vale para conversas sem atendente responsável, com mensagens a partir de quando a opção foi ligada. Se o cliente voltar a escrever, a conversa reabre.",
              )}
            </p>
            <p className="max-w-2xl text-xs text-muted-foreground">
              {t(
                "Não encerra grupos, conversas que esperam uma pessoa, nem as que têm follow-up em andamento, retorno ou mensagem agendada, caso, proposta ou tarefa em aberto.",
              )}
            </p>
            {!podeMudar && (
              <p className="text-xs text-muted-foreground">
                {t("Só um administrador da organização pode mudar esta opção.")}
              </p>
            )}
          </div>
          <Switch
            id="encerramento_por_inatividade"
            checked={form.ativo}
            disabled={travado}
            onCheckedChange={(novo) => setForm((f) => ({ ...f, ativo: novo }))}
          />
        </div>
        <div className="flex max-w-2xl flex-col gap-1">
          <Label htmlFor="inatividade_minutos">{t("Minutos sem resposta do cliente")}</Label>
          <Input
            id="inatividade_minutos"
            aria-describedby="inatividade_minutos_ajuda"
            aria-invalid={invalido}
            type="number"
            inputMode="numeric"
            min={MINUTOS_MINIMOS}
            max={MINUTOS_MAXIMOS}
            step={1}
            className="w-28"
            value={form.minutos}
            disabled={travado}
            onChange={(e) => setForm((f) => ({ ...f, minutos: e.target.value }))}
          />
          <p id="inatividade_minutos_ajuda" className="text-xs text-muted-foreground">
            {t("Informe um número inteiro de 5 a 10080 minutos.")}{" "}
            {t(
              "A verificação roda a cada 5 minutos. Se você usa follow-up por silêncio, escolha um prazo maior que o dele: conversa encerrada não entra no follow-up.",
            )}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" disabled={travado || !sujo || invalido}>
            {isPending ? t("Salvando…") : t("Salvar encerramento por inatividade")}
          </Button>
          {sujo ? <span className="text-xs text-muted-foreground">{t("Há mudanças não salvas.")}</span> : null}
        </div>
      </form>
    </Card>
  );
}
