"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

export function AssistenteDaEmpresaForm({
  habilitado,
  organizacao,
}: {
  habilitado: boolean;
  organizacao: string;
}) {
  const t = useT();
  const router = useRouter();
  const [ligado, setLigado] = useState(habilitado);
  const [salvando, setSalvando] = useState(false);
  async function gravar(enabled: boolean) {
    setSalvando(true);
    try {
      const resultado = await apiClient.patch<{ data: { enabled: boolean } }>(
        "/api/v1/settings/assistente-do-crm",
        {
          enabled,
          organizacao_da_aba: organizacao,
        },
      );
      setLigado(resultado.data.enabled);
      router.refresh();
      toast.success(t("Configuração salva."));
    } catch (erro) {
      showApiError(erro);
    } finally {
      setSalvando(false);
    }
  }
  return (
    <Card className="space-y-2 p-4">
      <label className="flex items-center justify-between gap-4">
        <span className="text-sm font-medium">{t("Usar o assistente do CRM nesta empresa")}</span>
        <Switch checked={ligado} disabled={salvando} onCheckedChange={gravar} />
      </label>
      <p className="text-sm text-muted-foreground">
        {t("Habilita a IA nos editores de follow-up e automação.")}
      </p>
    </Card>
  );
}
