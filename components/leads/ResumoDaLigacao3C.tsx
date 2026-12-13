"use client";

import { useT } from "@/hooks/i18n/useT";

/**
 * Resumo da ligação do 3C (fork) dentro de uma atividade.
 *
 * O resumo mora no `payload` da anotação (`source_module = 'tres_c_transcricao'`),
 * o que a cascata de LGPD redige; o `reason` só leva o título e o marcador da
 * chamada, por desenho. Quem lia só o `reason` (painel do Inbox, linha do tempo
 * do contato) mostrava o título e escondia o resumo: este componente é o ponto
 * único de leitura, usado pelas três telas.
 *
 * Texto do resumo, não frase do produto: sem t(). Só o rótulo do botão passa por t().
 *
 * Vale para todas as organizações desde 12/12 (o piloto por id saiu).
 */
export function resumoDaLigacao3C(payload: Record<string, unknown> | null | undefined): string | null {
  const r = payload?.resumo_da_ligacao;
  return typeof r === "string" && r.trim() !== "" ? r.trim() : null;
}

/** A transcrição completa, se um dia for guardada no payload. Hoje não é (só em memória). */
function transcricaoDaLigacao3C(payload: Record<string, unknown> | null | undefined): string | null {
  const v = payload?.transcricao_da_ligacao;
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

export function ResumoDaLigacao3C({ payload, className }: { payload: Record<string, unknown> | null | undefined; className?: string }) {
  const t = useT();
  const resumo = resumoDaLigacao3C(payload);
  if (!resumo) return null;
  const transcricao = transcricaoDaLigacao3C(payload);
  return (
    <div className={className}>
      <p
        className="mt-1 whitespace-pre-line rounded-md border border-border px-2 py-1 text-xs text-text"
        data-resumo-da-ligacao
      >
        {resumo}
      </p>
      {transcricao && (
        <details className="mt-1 text-xs" data-transcricao-da-ligacao>
          <summary className="cursor-pointer text-text-muted">{t("ver transcrição completa")}</summary>
          <p className="mt-1 whitespace-pre-line text-text">{transcricao}</p>
        </details>
      )}
    </div>
  );
}
