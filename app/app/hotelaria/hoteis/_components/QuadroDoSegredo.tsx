"use client";

import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { copyToClipboard } from "@/lib/clipboard";
import { comOCabecalho } from "@/lib/hotelaria/cabecalho";

/** O segredo do webhook, exibido UMA vez (criação e giro). Não é guardado em lugar nenhum da tela. */
export function QuadroDoSegredo({ segredo }: { segredo: string }) {
  const t = useT();
  async function copiar() {
    if (await copyToClipboard(segredo)) toast.success(t("Copiado."));
    else toast.error(t("Não consegui copiar. Selecione o texto e copie à mão."));
  }
  return (
    <div className="space-y-2 rounded-md border border-warning-border bg-warning-bg p-4" role="alert">
      <p className="font-medium">{t("Guarde agora — ele não aparece de novo")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="break-all rounded-md bg-surface px-2 py-1 text-sm">{segredo}</code>
        <Button type="button" variant="outline" size="sm" onClick={() => void copiar()}>
          {t("Copiar")}
        </Button>
      </div>
      <p className="text-sm text-text-muted">
        {comOCabecalho(t("Cole no sistema do hotel (ou no n8n/Make) no cabeçalho {cabecalho}. Se perder, gere um novo na aba Conexão."))}
      </p>
    </div>
  );
}
