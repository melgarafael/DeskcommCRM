"use client";

import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { copyToClipboard } from "@/lib/clipboard";
import { linkDeCadastroDoPlano } from "@/lib/cobranca/link-do-cadastro";

/**
 * Copia o link absoluto de cadastro já com o plano escolhido
 * (`/signup?plano=ID`), o mesmo que os botões do site de vendas apontam.
 */
export function CopiarLinkDeCadastroDePlano({ planoId }: { planoId: string }) {
  const t = useT();
  async function copiar() {
    const link = linkDeCadastroDoPlano(window.location.origin, planoId);
    if (await copyToClipboard(link)) toast.success(t("Link de cadastro copiado."));
    else toast.error(t("Não consegui copiar — selecione e copie o link manualmente."), { description: link });
  }
  return (
    <Button size="sm" variant="outline" onClick={() => void copiar()}>
      {t("Copiar link de cadastro")}
    </Button>
  );
}
