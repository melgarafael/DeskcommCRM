"use client";
import { Info } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";

export function DBAOnlyNotice() {
  const t = useT();
  return (
    <div
      role="note"
      className="flex gap-3 rounded-lg border border-blue-200 bg-blue-50 p-4 text-blue-900"
    >
      <Info size={20} className="mt-0.5 shrink-0 text-blue-600" aria-hidden />
      <div className="space-y-1">
        <p className="text-sm font-semibold">{t("Gestão de administradores da plataforma")}</p>
        <p className="text-sm leading-relaxed text-blue-800">
          {t(
            "Esta página é somente para consulta. Por segurança, incluir, alterar ou remover um administrador da plataforma é uma operação feita fora do painel, pelo responsável técnico da instalação.",
          )}
        </p>
      </div>
    </div>
  );
}
