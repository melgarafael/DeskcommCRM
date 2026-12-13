"use client";

/**
 * O formulário do gatilho "Alguns dias antes ou depois da chegada ou da saída"
 * (Hotelaria, T5) — o MESMO na gaveta (`RuleEditor`) e no canvas
 * (`PainelDaCaixa`), para as duas telas não divergirem na frase nem na faixa.
 */
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import {
  DIAS_DA_ESTADIA_MAX,
  DIAS_DA_ESTADIA_MIN,
  type AncoraDaEstadia,
  type EstadiaNaTela,
} from "@/lib/hotelaria/gatilhos";

export function CamposDaEstadia({
  valor,
  onChange,
  idDoCampo,
}: {
  valor: EstadiaNaTela;
  onChange: (proximo: EstadiaNaTela) => void;
  idDoCampo: string;
}) {
  const t = useT();
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {t(
          "O aviso sai no dia da chegada ou da saída mais N dias, uma vez por reserva, às 9h no fuso do hotel. Use N negativo para antes: -1 é a véspera da chegada. Reserva cancelada não recebe aviso.",
        )}
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1 basis-52 space-y-1">
          <Label>{t("Contar a partir da")}</Label>
          <Select value={valor.ancora} onValueChange={(v) => onChange({ ...valor, ancora: v as AncoraDaEstadia })}>
            <SelectTrigger aria-label={t("Contar a partir da")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="chegada">{t("Chegada")}</SelectItem>
              <SelectItem value="saida">{t("Saída")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="w-40 space-y-1">
          <Label htmlFor={idDoCampo}>{t("Dias (de -30 a 30)")}</Label>
          <Input
            id={idDoCampo}
            type="number"
            inputMode="numeric"
            min={DIAS_DA_ESTADIA_MIN}
            max={DIAS_DA_ESTADIA_MAX}
            value={valor.dias}
            onChange={(e) => onChange({ ...valor, dias: e.target.value })}
          />
        </div>
      </div>
    </div>
  );
}
