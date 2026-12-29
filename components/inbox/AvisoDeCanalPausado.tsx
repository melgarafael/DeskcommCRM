"use client";
import Link from "next/link";

import { useAuth } from "@/hooks/auth/AuthProvider";
import { useCanaisPausadosQueEscondem } from "@/hooks/inbox/useCanaisPausadosQueEscondem";
import { useT } from "@/hooks/i18n/useT";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { CHANNEL_PROVIDER_SOCIAL } from "@/lib/channels/capabilities";
import { nomeDoCanal } from "@/lib/channels/estado";
import { Warning } from "@/lib/ui/icons";

/** Quantos canais a faixa nomeia; o resto vira "+N", para ela não tomar a tela do celular. */
const NOMES_NA_FAIXA = 3;

/**
 * "Há conversas fora desta lista porque o canal está pausado" (#6216).
 *
 * O caminho para retomar só aparece para quem a rota de pausa aceita
 * (administrador). Para os demais, um botão levaria ao 403: a faixa diz a quem
 * pedir. O link leva a Conexões, e não retoma daqui, porque retomar religa
 * também o envio e a IA do canal.
 */
export function AvisoDeCanalPausado() {
  const t = useT();
  const { user, activeOrg } = useAuth();
  const canais = useCanaisPausadosQueEscondem(activeOrg?.orgId ?? null);
  if (!activeOrg || canais.length === 0) return null;

  const nomes = canais.slice(0, NOMES_NA_FAIXA).map((c) => nomeDoCanal(c, t)).join(", ");
  const resto = canais.length - NOMES_NA_FAIXA;
  const lista = resto > 0 ? `${nomes} +${resto}` : nomes;

  return (
    <div
      role="status"
      data-testid="aviso-de-canal-pausado"
      className="flex items-start gap-2.5 border-b border-warning bg-warning-bg px-3 py-2 text-xs text-warning-fg"
    >
      <Warning size={16} weight="duotone" className="mt-0.5 shrink-0" aria-hidden />
      <div className="min-w-0 break-words">
        <p className="font-medium">
          {/* Função no `replace`: nome de canal com "$&" sairia trocado. */}
          {canais.length === 1
            ? t("O canal {nome} está pausado.").replace("{nome}", () => lista)
            : t("Canais pausados: {nomes}.").replace("{nomes}", () => lista)}
        </p>
        <p className="mt-0.5 opacity-90">
          {t("Há conversas que não aparecem no Inbox por causa da pausa. Nada foi apagado: elas voltam quando o canal for retomado.")}
        </p>
        {podeAdministrarEmpresa(user, activeOrg) ? (
          <Link
            // Rede social tem aba própria em Conexões e não aparece na de números.
            href={
              canais.every((c) => c.provider === CHANNEL_PROVIDER_SOCIAL)
                ? "/app/connections?aba=sociais"
                : "/app/connections"
            }
            className="mt-0.5 inline-flex items-center font-medium underline underline-offset-2 max-md:min-h-11"
          >
            {t("Retomar em Conexões")}
          </Link>
        ) : (
          <p className="mt-0.5 opacity-90">{t("Peça a quem administra para retomar o canal em Conexões.")}</p>
        )}
      </div>
    </div>
  );
}
