import Link from "next/link";

import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

/**
 * O estado de quem entrou em `/app` SEM organização: o provisionamento de
 * `/auth/confirm` não rodou (tipicamente o template de e-mail padrão do
 * Supabase, `?error=template_padrao`) e a pessoa entrou pela senha.
 *
 * As duas saídas que a frase antiga oferecia — "aceite um convite" e "contate o
 * admin" — não existem para quem INSTALOU o sistema: não há convite e o admin é
 * ele. O link é a única porta para fora desse estado. Nasceu na Caixa de
 * entrada; os hubs (Configurações, CRM, IA, Análise) ficavam em branco, só com
 * o título, porque `role=null` não devolve seção nenhuma (#6449).
 *
 * ─── O administrador da instalação não passa por `/get-started` (#6513) ─────
 *
 * Na instalação vazia o super-admin (`is_platform_admin = true`, sem
 * `organizations` selecionada) cai neste mesmo aviso. Para ele o link não é
 * saída: `/get-started` cria OUTRA organização em vez de escolher a que já
 * existe, e a frase que manda "configure sua organização ou aceite um convite"
 * não corresponde ao que ele pode fazer. O seletor "Selecionar org" do topo
 * (`TenantSwitcher`) é a porta certa — ele é renderizado para platform admin
 * mesmo com uma única organização. Quem recebe `podeEscolherOrg` lê o caminho
 * do seletor; o restante da frase antiga e o link continuam para o usuário
 * comum, que de fato precisa da recuperação do primeiro acesso.
 */
export function AvisoSemOrganizacao({
  idioma,
  className,
  podeEscolherOrg = false,
}: {
  idioma: Idioma;
  className: string;
  /** `user.is_platform_admin && !user.support` no servidor: pode trocar de org pelo seletor do topo. */
  podeEscolherOrg?: boolean;
}) {
  return (
    <div className={className}>
      {podeEscolherOrg ? (
        <p>
          {traduzir(
            "Você não tem nenhuma organização ativa. Escolha a organização no seletor do topo.",
            idioma,
          )}
        </p>
      ) : (
        <>
          <p>
            {traduzir(
              "Você não tem nenhuma organização ativa. Configure sua organização ou aceite um convite.",
              idioma,
            )}
          </p>
          <Link className="text-primary underline underline-offset-4" href="/get-started">
            {traduzir("Configurar minha organização", idioma)}
          </Link>
        </>
      )}
    </div>
  );
}
