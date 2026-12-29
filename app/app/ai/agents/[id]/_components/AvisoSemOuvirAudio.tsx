"use client";
/**
 * O aviso de que o agente não vai ouvir as notas de voz do cliente (#7022).
 *
 * Quem decide é a escada de transcrição, no servidor
 * (`agenteFicaSemOuvirAudio`); aqui é só a apresentação. É aviso, não
 * validação: não entra em `validation` nem trava salvar ou publicar.
 */
import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";
import { Info } from "@/lib/ui/icons";

export function AvisoSemOuvirAudio({ mostrar }: { mostrar: boolean }) {
  const t = useT();
  if (!mostrar) return null;
  return (
    <div
      data-testid="aviso-sem-ouvir-audio"
      role="status"
      className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-xs"
    >
      <Info className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <div className="space-y-1">
        <p className="font-medium text-amber-700 dark:text-amber-400">
          {t("Este agente não vai ouvir os áudios do cliente")}
        </p>
        <p className="text-muted-foreground">
          {t(
            "Esta empresa não tem uma chave que transforme as notas de voz em texto. Cadastre uma chave de API da OpenAI ou do ElevenLabs. No caso do ElevenLabs, escolha-o também em Provedores de IA › Ver e ouvir › Configuração avançada › Ouvir o áudio do cliente.",
          )}
        </p>
        <p className="flex flex-wrap gap-x-4 gap-y-1">
          <Link
            href="/app/ai/credentials"
            className="font-medium text-foreground underline underline-offset-4"
          >
            {t("Cadastrar uma chave")}
          </Link>
          <Link
            href="/app/ai/providers"
            className="font-medium text-foreground underline underline-offset-4"
          >
            {t("Provedores de IA")}
          </Link>
        </p>
      </div>
    </div>
  );
}
