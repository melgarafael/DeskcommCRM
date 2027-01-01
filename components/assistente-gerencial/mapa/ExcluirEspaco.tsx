"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { SessaoDoEditor } from "../ChatDoEditor";

export function ExcluirEspaco({
  id,
  versao,
  sessao,
}: {
  id: string;
  versao: string;
  sessao: SessaoDoEditor;
}) {
  const [ocupado, aguardar] = useState(false);
  const router = useRouter();
  const t = useT();
  async function excluir() {
    if (ocupado || !window.confirm(t("Excluir este espaço e suas conversas para toda a equipe?")))
      return;
    aguardar(true);
    try {
      await apiClient.delete("/api/v1/assistente-gerencial/espacos/" + id, undefined, {
        headers: {
          "X-Editor-Org": sessao.organizacao,
          "X-Editor-User": sessao.usuario,
          "X-Draft-Version": versao,
        },
      });
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("Não foi possível excluir o espaço."));
      aguardar(false);
    }
  }
  return (
    <Button variant="ghost" size="sm" disabled={ocupado} onClick={() => void excluir()}>
      {t("Excluir")}
    </Button>
  );
}
