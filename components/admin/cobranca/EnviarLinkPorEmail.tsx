"use client";

import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

/** Manda o link em aberto a quem administra a empresa. O servidor escolhe o link e o destinatário. */
export function EnviarLinkPorEmail({ orgId }: { orgId: string }) {
  const t = useT();
  const [enviando, setEnviando] = useState(false);
  async function enviar() {
    setEnviando(true);
    try {
      const r = await apiClient.post<{ data: { enviado_para: string } }>(
        `/api/v1/admin/tenants/${orgId}/assinatura/link-por-email`,
        {},
      );
      toast.success(t("Link enviado para {email}.").replace("{email}", () => r.data.enviado_para));
    } catch (err) {
      showApiError(err);
    } finally {
      setEnviando(false);
    }
  }
  return (
    <Button size="sm" variant="outline" disabled={enviando} onClick={() => void enviar()}>
      {enviando ? t("Enviando…") : t("Enviar link por e-mail")}
    </Button>
  );
}
