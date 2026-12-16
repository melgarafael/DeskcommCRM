"use client";

import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { copyToClipboard } from "@/lib/clipboard";

/** Copia o link que a empresa-cliente repassa para outras empresas. */
export function CopiarLinkDeIndicacao({ link }: { link: string }) {
  const t = useT();
  async function copiar() {
    if (await copyToClipboard(link)) toast.success(t("Link de indicação copiado."));
    else toast.error(t("Não consegui copiar — selecione e copie o link manualmente."), { description: link });
  }
  return (
    <Button size="sm" variant="outline" onClick={() => void copiar()}>
      {t("Copiar link de indicação")}
    </Button>
  );
}
