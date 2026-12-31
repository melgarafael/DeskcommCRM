"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";

export type HorasDeEnvio = { inicio: string; fim: string };

export function janelaIncompleta({ inicio, fim }: HorasDeEnvio) {
  return (inicio === "") !== (fim === "");
}

export function JanelaDeEnvio({
  prefixo,
  valor,
  onChange,
}: {
  prefixo: string;
  valor: HorasDeEnvio;
  onChange: (horas: HorasDeEnvio) => void;
}) {
  const t = useT();
  const incompleta = janelaIncompleta(valor);
  const ajuda = `${prefixo}-ajuda`;

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={`${prefixo}-inicio`}>{t("Enviar só a partir das (hora)")}</Label>
        <Input
          id={`${prefixo}-inicio`}
          type="number"
          min={0}
          max={23}
          value={valor.inicio}
          aria-describedby={ajuda}
          aria-invalid={incompleta && valor.inicio === ""}
          onChange={(e) => onChange({ ...valor, inicio: e.target.value })}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${prefixo}-fim`}>{t("Parar de enviar às (hora)")}</Label>
        <Input
          id={`${prefixo}-fim`}
          type="number"
          min={1}
          max={24}
          value={valor.fim}
          aria-describedby={ajuda}
          aria-invalid={incompleta && valor.fim === ""}
          onChange={(e) => onChange({ ...valor, fim: e.target.value })}
        />
      </div>
      <p id={ajuda} className="text-sm text-muted-foreground sm:col-span-2">
        {t("O horário de envio se repete todos os dias e não agenda o início da campanha.")}{" "}
        <span className={incompleta ? "font-medium text-error-fg" : undefined}>
          {t("Preencha as duas horas ou deixe ambas em branco.")}
        </span>
      </p>
    </>
  );
}
