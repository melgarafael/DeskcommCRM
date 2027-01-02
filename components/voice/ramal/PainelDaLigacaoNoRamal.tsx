"use client";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { FotoDeQuemEsta, useQuemEsta } from "@/components/voice/ramal/QuemEsta";
import { Teclado } from "@/components/voice/ramal/Teclado";
import type { Telefone } from "@/components/voice/ramal/TelefoneContext";
import { useT } from "@/hooks/i18n/useT";
import type { LigacaoDoRamal } from "@/hooks/voice/useTelefoneDoRamal";
import { Microphone, MicrophoneSlash, PhoneX } from "@/lib/ui/icons";
import { usePecaDoRodape, type PecaDoRodape } from "@/lib/ui/rodape-ocupado";

const PAINEL_DO_RAMAL: PecaDoRodape = {
  dono: "components/voice/ramal/PainelDaLigacaoNoRamal.tsx",
  distancia: 16,
  altura: 64,
};

/** Ligação em curso pelo ramal: fica no canto, e a pessoa continua usando o CRM. */
export function PainelDaLigacaoNoRamal({ telefone, ligacao }: { telefone: Telefone; ligacao: LigacaoDoRamal }) {
  const t = useT();
  const nome = useQuemEsta(ligacao.contatoId, ligacao.numero);
  const ancora = usePecaDoRodape(PAINEL_DO_RAMAL);
  const [teclado, setTeclado] = useState(false);
  const [segundos, setSegundos] = useState(0);
  const { desde } = ligacao;
  useEffect(() => {
    if (!desde) return;
    const id = setInterval(() => setSegundos(Math.floor((Date.now() - desde) / 1000)), 1000);
    return () => clearInterval(id);
  }, [desde]);
  const emCurso = ligacao.estado === "em_curso";

  return (
    <div
      role="region"
      aria-label={t("Chamada em andamento")}
      data-testid="ramal-em-ligacao"
      ref={ancora}
      style={{ bottom: PAINEL_DO_RAMAL.distancia }}
      className="ds-surge fixed right-4 z-50 flex w-[min(320px,calc(100%-2rem))] flex-col gap-3 rounded-xl border border-border bg-popover p-3 shadow-2xl"
    >
      <div className="flex items-center gap-3">
        <FotoDeQuemEsta contatoId={ligacao.contatoId} nome={nome} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{nome}</p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {emCurso ? `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, "0")}` : t("Chamando…")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            size="icon"
            variant="ghost"
            className="rounded-full"
            disabled={!emCurso}
            aria-pressed={teclado}
            aria-label={t("Teclado")}
            onClick={() => setTeclado((v) => !v)}
          >
            <span aria-hidden className="text-base font-semibold">
              #
            </span>
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="rounded-full"
            disabled={!emCurso}
            aria-pressed={ligacao.mudo}
            aria-label={ligacao.mudo ? t("Reativar microfone") : t("Silenciar microfone")}
            onClick={telefone.alternarMudo}
          >
            {ligacao.mudo ? (
              <MicrophoneSlash size={16} weight="bold" aria-hidden />
            ) : (
              <Microphone size={16} weight="bold" aria-hidden />
            )}
          </Button>
          <Button
            size="icon"
            variant="destructive"
            className="rounded-full"
            aria-label={t("Encerrar chamada")}
            onClick={telefone.desligar}
          >
            <PhoneX size={16} weight="bold" aria-hidden />
          </Button>
        </div>
      </div>
      {teclado && emCurso ? <Teclado aoTeclar={telefone.teclar} /> : null}
    </div>
  );
}
