import type { ReactNode } from "react";
import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { loadAuthUser } from "@/lib/auth/server";
import { AdminShell } from "@/components/admin/AdminShell";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { instalacaoSemSmtp } from "@/lib/email/estado";
import { RECURSOS_OPCIONAIS, enderecoDoRecursoNoAdmin } from "@/lib/recursos-opcionais/catalogo";
import { createAdminClient } from "@/lib/supabase/admin";

export default async function ProtectedAdminLayout({ children }: { children: ReactNode }) {
  const { user } = await requirePlatformAdmin();
  // A mesma resolução do app: preferência pessoal → organização ativa → padrão.
  // O provider também espera o catálogo no navegador antes de montar os filhos.
  const locale = (await loadAuthUser())?.idioma ?? null;
  // Duas leituras da INSTALAÇÃO, em paralelo, no layout: os
  // módulos ligados (entradas do menu) e a ausência de SMTP (o aviso
  // persistente — #2755, item 3). É AQUI, e não em cada tela, porque o layout
  // é o denominador comum de todo `/admin/*`: nenhum componente do painel
  // repete consulta, e tela nova nasce com o sinal. `instalacaoSemSmtp` só
  // afirma "sem SMTP" com o banco tendo RESPONDIDO — ver `lib/email/estado.ts`.
  const [modulos, semSmtp] = await Promise.all([
    modulosLigados(createAdminClient()),
    instalacaoSemSmtp(),
  ]);
  // O catálogo é constante; aqui ele só vira dado simples para atravessar para o
  // cliente (o módulo dele carrega leitores de estado que o navegador não usa).
  const recursosNaBusca = RECURSOS_OPCIONAIS.flatMap((r) => {
    const href = enderecoDoRecursoNoAdmin(r);
    return href ? [{ href, label: r.nome, description: r.oQueFaz }] : [];
  });
  return (
    <IdiomaProvider locale={locale}>
      <AdminShell
        userEmail={user.email ?? ""}
        modulosLigados={modulos}
        semSmtp={semSmtp}
        recursosNaBusca={recursosNaBusca}
      >
        {children}
      </AdminShell>
    </IdiomaProvider>
  );
}
