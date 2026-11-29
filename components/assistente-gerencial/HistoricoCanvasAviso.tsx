"use client";
import { useT } from "@/hooks/i18n/useT";
import { Button } from "@/components/ui/button";
import { AssistenteEstado } from "./AssistenteEstado";

export function HistoricoCanvasAviso({
  erro,
  onTentarNovamente,
}: {
  erro: string | null;
  onTentarNovamente: () => void;
}) {
  const t = useT();
  if (!erro) return null;
  return (
    <div className="space-y-2 rounded-md border border-error bg-surface p-3">
      <AssistenteEstado tipo="erro">{erro}</AssistenteEstado>
      <Button type="button" size="sm" variant="outline" onClick={onTentarNovamente}>
        {t("Tentar novamente")}
      </Button>
    </div>
  );
}
