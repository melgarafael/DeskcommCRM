"use client";
import Link from "next/link";
import { Warning } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import { AvisoFechavel } from "@/components/ui/AvisoFechavel";

/**
 * O SINAL PERSISTENTE DE "SEM SMTP" NO PAINEL DO ADMIN (#2755, item 3).
 *
 * ─── Por que aqui, e não numa tela ──────────────────────────────────────────
 *
 * A pergunta do item 3 é "onde quem administra VÊ que a instalação não manda
 * e-mail". A resposta só pode ser um lugar por onde TODAS as telas passam: quem
 * está em /admin/tenants não vai abrir /admin/email só para conferir. Esse
 * denominador comum é o `AdminShell`, irmão do `PlatformModeBanner`, que já é
 * a tarja persistente do topo em todas as larguras (ver a medição no
 * `PlatformModeBanner.tsx`).
 *
 * ─── Por que não é mais fixa no topo (#6157) ────────────────────────────────
 *
 * A versão original ficava presa abaixo da tarja de modo plataforma. Na
 * prática ela cobria o menu ao rolar e não podia ser dispensada. Desde o #6157
 * a faixa rola com o conteúdo e ganhou o X do `AvisoFechavel` — "persistente"
 * continua significando que ela não é toast: aparece em toda tela do admin e
 * só some quando o SMTP é configurado ou quando quem administra a fecha NA
 * SESSÃO do navegador.
 *
 * ─── Quem decide exibir é o LAYOUT, não este componente ─────────────────────
 *
 * Este componente só desenha; quem lê o estado e passa `semSmtp` é
 * `app/admin/(protected)/layout.tsx` — a leitura não se
 * repete em cada tela nem em cada componente. Onde isso aparece MEDIDO:
 * `layout.tsx` já roda no servidor para todo `/admin/*` e já consulta o banco
 * para os módulos ligados; a leitura de SMTP entra no MESMO `Promise.all`.
 */
export function AvisoSemSmtp() {
  const t = useT();
  return (
    <AvisoFechavel
      chave="admin-sem-smtp"
      versao="sem-smtp"
      role="status"
      rotulo={t("Aviso: sem SMTP na instalação")}
      className="w-full bg-bg"
      faixaClassName="border-b border-warning/35 bg-warning-bg px-4 py-2 text-sm text-warning-fg"
      conteudoClassName="flex-wrap gap-x-3 gap-y-1"
    >
      <span className="flex items-center gap-2">
        <Warning size={18} weight="fill" aria-hidden />
        <span className="font-semibold tracking-tight">{t("Sem SMTP configurado")}</span>
      </span>
      <span className="opacity-80">
        {t("Convites, recuperação de senha e avisos por e-mail não saem por SMTP até configurá-lo aqui.")}
      </span>
      <Link
        href="/admin/email"
        className="rounded-md px-2 py-1 font-medium underline underline-offset-2"
      >
        {t("Configurar em /admin/email")}
      </Link>
    </AvisoFechavel>
  );
}
