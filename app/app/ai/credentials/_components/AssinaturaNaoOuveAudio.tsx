"use client";

import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";

/**
 * O que a assinatura do ChatGPT NÃO cobre (#6324): a escada de transcrição não
 * tem degrau para ela, então quem só conecta a conta fica sem notas de voz. Um
 * componente só para o painel de login e para o cartão do recurso desligado.
 */
export function AssinaturaNaoOuveAudio() {
  const t = useT();
  return (
    <p className="text-sm" data-testid="assinatura-nao-ouve-audio">
      {t(
        "A assinatura cobre a conversa, mas não ouve áudio. Para o agente ouvir as notas de voz do cliente, cadastre também uma chave de API da OpenAI ou do ElevenLabs. No caso do ElevenLabs, escolha-o depois em Provedores de IA › Ver e ouvir › Configuração avançada › Ouvir o áudio do cliente.",
      )}{" "}
      <Link href="/app/ai/providers" className="underline underline-offset-4">
        {t("Provedores de IA")}
      </Link>
    </p>
  );
}
