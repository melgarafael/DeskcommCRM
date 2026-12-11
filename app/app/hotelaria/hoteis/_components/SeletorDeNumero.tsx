"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { channelLabel, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { useT } from "@/hooks/i18n/useT";

const NENHUM = "__nenhum__";

/** O número de WhatsApp que atende o hotel (as conexões da empresa). */
export function SeletorDeNumero({ valor, onChange }: { valor: string | null; onChange: (id: string | null) => void }) {
  const t = useT();
  const { data, isLoading, isError } = useChannelSessions();
  const numeros = data ?? [];
  return (
    <div className="space-y-1">
      <Select value={valor ?? NENHUM} onValueChange={(v) => onChange(v === NENHUM ? null : v)} disabled={isLoading}>
        <SelectTrigger aria-label={t("Número de WhatsApp do hotel")}>
          <SelectValue placeholder={isLoading ? t("Carregando…") : t("Escolha o número")} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NENHUM}>{t("Nenhum por enquanto")}</SelectItem>
          {numeros.map((n) => (
            <SelectItem key={n.id} value={n.id}>
              {channelLabel(n, t)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {isError && <p className="text-xs text-warning-fg">{t("Não consegui carregar os números agora.")}</p>}
    </div>
  );
}
