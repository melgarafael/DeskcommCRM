"use client";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { tocarCampainha } from "@/components/voice/campainha";
import { FotoDeQuemEsta, useQuemEsta } from "@/components/voice/ramal/QuemEsta";
import { useT } from "@/hooks/i18n/useT";
import type { LigacaoDoRamal } from "@/hooks/voice/useTelefoneDoRamal";
import { Phone, PhoneX } from "@/lib/ui/icons";

/** Ligação chegando no ramal desta pessoa. Só ela vê. */
export function AvisoDeLigacaoNoRamal({
  ligacao,
  atender,
  recusar,
}: {
  ligacao: LigacaoDoRamal;
  atender: () => void;
  recusar: () => void;
}) {
  const t = useT();
  const nome = useQuemEsta(ligacao.contatoId, ligacao.numero);
  useEffect(() => tocarCampainha(), []);
  return (
    <div
      role="alertdialog"
      aria-label={t("Ligação no seu ramal")}
      data-de="cima"
      data-testid="ramal-chamando"
      className="ds-surge fixed inset-x-0 top-[max(1rem,env(safe-area-inset-top))] z-50 mx-auto flex w-[min(420px,calc(100%-2rem))] items-center gap-4 rounded-xl border border-border bg-popover p-4 shadow-2xl"
    >
      <FotoDeQuemEsta contatoId={ligacao.contatoId} nome={nome} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{nome}</p>
        <p className="text-xs text-muted-foreground">{t("Ligação no seu ramal")}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          size="icon"
          variant="destructive"
          className="rounded-full"
          onClick={recusar}
          aria-label={t("Recusar chamada")}
        >
          <PhoneX size={18} weight="bold" aria-hidden />
        </Button>
        <Button
          size="icon"
          className="rounded-full bg-success text-white hover:brightness-95"
          onClick={atender}
          aria-label={t("Atender chamada")}
        >
          <Phone size={18} weight="bold" aria-hidden />
        </Button>
      </div>
    </div>
  );
}
