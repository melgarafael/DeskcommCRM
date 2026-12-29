"use client";
/**
 * Na confirmação de "Iniciar envio": a campanha sai agora ou espera o horário?
 * (#6145). Quem confirmava às 5h via "Enviando" e nada saía até as 7h, porque a
 * janela que segurava era a do número, e a tela não falava dela.
 *
 * O instante é o de quando a confirmação ABRIU: o componente monta com ela.
 */
import Link from "next/link";
import { useState } from "react";

import type { CampanhaDetalhada } from "@/hooks/campanhas/useCampanhas";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { preverEnvio } from "@/lib/campanhas/previsao-de-envio";

export function QuandoComecaOEnvio({ campanha }: { campanha: CampanhaDetalhada }) {
  const t = useT();
  const tag = useTagDeIdioma();
  const [agora] = useState(() => new Date());
  const previsao = preverEnvio({
    janelaInicioHora: campanha.janela_inicio_hora,
    janelaFimHora: campanha.janela_fim_hora,
    numeros: campanha.janelas_dos_numeros,
    agora,
  });

  if (previsao.tipo === "agora") {
    return (
      <p className="text-sm" data-testid="quando-comeca">
        {t("Pelos horários permitidos, o envio começa agora.")}
      </p>
    );
  }

  const frase =
    previsao.tipo === "espera"
      ? t("A campanha espera o horário permitido: pode sair a partir de {quando} (fuso {fuso}).")
          .replace(
            "{quando}",
            new Intl.DateTimeFormat(tag, {
              weekday: "short",
              day: "2-digit",
              month: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
              timeZone: previsao.fuso,
            }).format(previsao.aPartirDe),
          )
          .replace("{fuso}", previsao.fuso)
      : previsao.tipo === "nunca"
        ? t(
            "O horário da campanha e o horário de proteção do número não se encontram: do jeito que está, nenhuma mensagem sai. Ajuste um dos dois.",
          )
        : t(
            "Além do horário da campanha, o horário de proteção do número também vale, e não foi possível consultá-lo. Confira antes de confirmar.",
          );

  return (
    <p className="text-sm text-warning-fg" data-testid="quando-comeca">
      {frase}{" "}
      <Link href="/app/connections" className="underline">
        {t("Conexões › Proteção de envio")}
      </Link>
    </p>
  );
}
