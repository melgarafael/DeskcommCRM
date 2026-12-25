"use client";

import Link from "next/link";
import { LinkPorPapel } from "@/components/auth/LinkPorPapel";
import { useT } from "@/hooks/i18n/useT";
import {
  AMIGO_AGENDA_PATH,
  FEEGOW_AGENDA_PATH,
  type AgendaExterna,
} from "@/lib/agenda/agenda-externa";

export function OrientacaoDaAgendaExterna({
  agenda,
  podeAbrirFeegow,
  noTopo = false,
}: {
  agenda: AgendaExterna;
  podeAbrirFeegow: boolean;
  noTopo?: boolean;
}) {
  const t = useT();

  if (agenda === "amigo") {
    return (
      <>
        {t("A agenda desta clínica está no Amigo: as consultas daqui espelham as de lá.")}{" "}
        <LinkPorPapel
          href={`${AMIGO_AGENDA_PATH}?aba=agenda`}
          className="underline"
          soPeloPapel
          semAcesso={t("Consulte a equipe responsável pela agenda da clínica.")}
        >
          {t("Marcar uma consulta no Amigo")}
        </LinkPorPapel>
      </>
    );
  }

  return (
    <>
      {noTopo
        ? t("Novas consultas são feitas no Feegow.")
        : t("Os horários desta clínica ficam no Feegow.")}{" "}
      {podeAbrirFeegow ? (
        <Link href={FEEGOW_AGENDA_PATH} className="underline">
          {t("Abrir agenda Feegow")}
        </Link>
      ) : (
        t("Consulte a equipe responsável pela agenda da clínica.")
      )}
    </>
  );
}
