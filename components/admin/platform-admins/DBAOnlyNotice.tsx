"use client";
import { Aviso } from "@/components/ui/aviso";
import { useT } from "@/hooks/i18n/useT";

export function DBAOnlyNotice() {
  const t = useT();
  return (
    <Aviso titulo={t("Esta tela é só de consulta")}>
      {t(
        "Por segurança, incluir, alterar ou remover um administrador da plataforma é feito fora do painel, por quem cuida do servidor.",
      )}
    </Aviso>
  );
}
