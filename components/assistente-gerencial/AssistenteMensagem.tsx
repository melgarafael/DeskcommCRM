"use client";
import { useT } from "@/hooks/i18n/useT";
import type { ReactNode } from "react";
import { markdownParaTextoSimples } from "@/lib/system/changelog";
import { Robot } from "@/lib/ui/icons";

/** Apresentação compartilhada; cada assistente mantém seu próprio histórico e suas ações. */
export function AssistenteMensagem({
  role,
  content,
  acoes,
  rodape,
  emJanela = false,
}: {
  role: "user" | "assistant";
  content: string;
  acoes?: ReactNode;
  rodape?: ReactNode;
  emJanela?: boolean;
}) {
  const t = useT();
  const doUsuario = role === "user";
  return (
    <div className={`flex ${doUsuario ? "justify-end" : "justify-start"}`}>
      <div
        className={`min-w-0 ${doUsuario ? `max-w-[88%] rounded-xl rounded-tr-none px-3 py-2 ${emJanela ? "border border-border bg-card shadow-xs" : "bg-surface-elevated"}` : "w-full"}`}
        aria-label={doUsuario ? t("Sua mensagem") : undefined}
      >
        {!doUsuario && (
          <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-text-muted">
            <Robot size={16} aria-hidden />
            <span>{t("Assistente")}</span>
            {acoes}
          </div>
        )}
        <p className="text-left text-sm leading-relaxed break-words whitespace-pre-wrap text-text">
          {doUsuario ? content : markdownParaTextoSimples(content)}
        </p>
        {rodape}
      </div>
    </div>
  );
}
