"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { connectGoogleCalendar } from "@/app/actions/integrations/connectGoogleCalendar";
import { disconnectGoogleCalendar } from "@/app/actions/integrations/disconnectGoogleCalendar";

const CONNECT_ERRORS: Record<string, string> = {
  auth_required: "Faça login para conectar.",
  no_active_org: "Nenhuma organização ativa.",
  forbidden: "Apenas admins podem conectar integrações.",
  not_configured: "Integração não configurada — configure as credenciais em .env.local.",
};

const DISCONNECT_ERRORS: Record<string, string> = {
  auth_required: "Faça login para desconectar.",
  no_active_org: "Nenhuma organização ativa.",
  forbidden: "Apenas admins podem desconectar.",
  not_connected: "Integração não está conectada.",
  db_error: "Falha de banco ao desconectar.",
};

export function ConnectButton({ disabled }: { disabled?: boolean }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      onClick={() =>
        startTransition(async () => {
          const res = await connectGoogleCalendar();
          // Server Action redireciona no sucesso — só volta resultado no erro.
          if (res && !res.ok) {
            toast.error(CONNECT_ERRORS[res.error] ?? `Erro: ${res.error}`);
          }
        })
      }
      disabled={disabled || pending}
    >
      {pending ? "Redirecionando…" : "Conectar com Google Calendar"}
    </Button>
  );
}

export function DisconnectButton() {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="outline"
      onClick={() =>
        startTransition(async () => {
          const res = await disconnectGoogleCalendar();
          if (res.ok) {
            toast.success("Google Calendar desconectado.");
          } else {
            toast.error(DISCONNECT_ERRORS[res.error] ?? `Erro: ${res.error}`);
          }
        })
      }
      disabled={pending}
    >
      {pending ? "Desconectando…" : "Desconectar"}
    </Button>
  );
}
