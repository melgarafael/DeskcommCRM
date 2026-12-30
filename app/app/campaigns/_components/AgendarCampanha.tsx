"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";

function formatarMinLocal(timestampMs: number): string {
  const data = new Date(timestampMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${data.getFullYear()}-${pad(data.getMonth() + 1)}-${pad(data.getDate())}` +
    `T${pad(data.getHours())}:${pad(data.getMinutes())}`
  );
}

export function AgendarCampanha({
  temNumero,
  enviando,
  bloqueado = false,
  onConfirmar,
  onCancelar,
}: {
  temNumero: boolean;
  enviando: boolean;
  bloqueado?: boolean;
  onConfirmar: (scheduledAtIso: string) => void;
  onCancelar: () => void;
}) {
  const t = useT();
  const [valor, setValor] = useState("");
  const [agoraMs, setAgoraMs] = useState(() => Date.now());

  const data = valor.trim() ? new Date(valor) : null;
  const dataInvalida = data !== null && Number.isNaN(data.getTime());
  const noPassado = data !== null && !dataInvalida && data.getTime() <= agoraMs;
  const podeConfirmar = data !== null && !dataInvalida && !noPassado && !enviando && !bloqueado;
  const minLocal = formatarMinLocal(agoraMs);

  function aoConfirmar() {
    const agoraAtual = Date.now();
    setAgoraMs(agoraAtual);
    if (!data || Number.isNaN(data.getTime()) || data.getTime() <= agoraAtual) return;
    onConfirmar(data.toISOString());
  }

  return (
    <Card className="space-y-3 border-border p-4">
      <div className="space-y-2">
        <Label htmlFor="campanha-agendar-em">{t("Data e hora de início")}</Label>
        <Input
          id="campanha-agendar-em"
          type="datetime-local"
          min={minLocal}
          value={valor}
          onChange={(e) => {
            setAgoraMs(Date.now());
            setValor(e.target.value);
          }}
        />
        <p className="text-xs text-muted-foreground">
          {temNumero
            ? t(
                "O horário escolhido usa o fuso do seu navegador. As janelas diárias de envio — a desta campanha (se configurada) e a do número (padrão 7h às 22h, em Conexões › Proteção de envio) — seguem o fuso da conexão e continuam valendo.",
              )
            : t(
                "O horário escolhido usa o fuso do seu navegador. A janela diária de envio desta campanha (se configurada) continua valendo.",
              )}
        </p>
        {noPassado && (
          <p role="alert" className="text-sm text-error-fg">
            {t("Escolha uma data e hora no futuro.")}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!podeConfirmar} onClick={aoConfirmar}>
          {t("Confirmar agendamento")}
        </Button>
        <Button variant="outline" onClick={onCancelar}>
          {t("Voltar")}
        </Button>
      </div>
    </Card>
  );
}
