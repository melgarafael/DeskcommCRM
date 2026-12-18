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
 */
export function AvisoSemOrganizacao({
  idioma,
  className,
}: {
  idioma: Idioma;
  className: string;
}) {
  return (
    <div className={className}>
      <p>
        {traduzir(
          "Você não tem nenhuma organização ativa. Configure sua organização ou aceite um convite.",
          idioma,
        )}
      </p>
      <Link className="text-primary underline underline-offset-4" href="/get-started">
        {traduzir("Configurar minha organização", idioma)}
      </Link>
    </div>
  );
}
