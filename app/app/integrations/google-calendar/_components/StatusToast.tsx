"use client";

import { useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

const ERROR_MESSAGES: Record<string, string> = {
  not_configured: "Integração não configurada — configure as credenciais em .env.local.",
  invalid_state: "Sessão de autorização expirou. Tente novamente.",
  missing_code: "Resposta do Google incompleta — code ausente.",
  user_denied: "Autorização cancelada.",
  missing_refresh_token: "O Google não retornou permissão de acesso contínuo. Tente novamente.",
  token_exchange_failed: "Não foi possível trocar o code pelo access token.",
  invalid_token_response: "Resposta inesperada do Google.",
  network_error: "Falha de rede ao contatar o Google.",
  encrypt_failed: "Falha ao criptografar o token.",
  db_upsert_failed: "Falha ao gravar a integração no banco.",
};

export function StatusToast() {
  const params = useSearchParams();
  const router = useRouter();
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;
    const ok = params.get("ok");
    const error = params.get("error");
    if (!ok && !error) return;
    handled.current = true;

    if (ok) {
      toast.success("Google Calendar conectado com sucesso.");
    } else if (error) {
      toast.error(ERROR_MESSAGES[error] ?? `Erro: ${error}`);
    }

    // Strip the query params so reload doesn't replay the toast.
    router.replace("/app/integrations/google-calendar");
  }, [params, router]);

  return null;
}
