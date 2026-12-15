"use client";

import Link from "next/link";

import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { blocosVisiveis, rotuloDaVersao } from "@/lib/ajuda/hub";
import { destinosDaInterface } from "@/lib/navigation/interface";
import { BlocoDoPapel } from "./_papel";

export function AjudaConteudo() {
  const t = useT();
  const { user, activeOrg } = useAuth();
  // O mesmo contexto enriquecido pelo layout e a mesma régua do Sidebar.
  // Arrays vazios são intencionais: undefined desligaria esses filtros.
  const destinos = destinosDaInterface(
    activeOrg?.interface_settings,
    user.is_platform_admin && !user.support,
    activeOrg?.role ?? null,
    activeOrg?.modulos_ligados ?? [],
    activeOrg?.capacidades_ligadas ?? [],
  );
  // A leitura de Atualização aceita plataforma também em suporte; não é o
  // bypass de papel dos atalhos regulares (settings/atualizacao/page.tsx).
  const blocos = blocosVisiveis(user.is_platform_admin, destinos);

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Ajuda")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("O caminho para cada tarefa, e onde ir quando algo não sai como esperado.")}
        </p>
      </header>

      {/* O alcance do papel vem ANTES do índice: "posso" antes de "onde". */}
      <BlocoDoPapel papel={activeOrg?.role ?? null} destinos={destinos} />

      <div className="grid gap-6 md:grid-cols-2">
        {blocos.map((bloco) => (
          <section key={bloco.titulo} className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
              {t(bloco.titulo)}
            </h2>
            <ul className="flex flex-col divide-y rounded-lg border">
              {bloco.itens.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    data-testid={`ajuda-${item.href.replace(/\//g, "-")}`}
                    className="flex min-h-11 flex-col gap-0.5 p-3 hover:bg-muted/50"
                  >
                    <span className="text-sm font-medium">{t(item.texto)}</span>
                    <span className="text-xs text-muted-foreground">{t(item.detalhe)}</span>
                    {/* Só o rótulo, sem comparar com a instalação (#3863, doc
                        517): o artigo vem na mesma imagem que o exibe, então o
                        aviso de atraso aqui só apareceria falso. Ele é da F3. */}
                    <span className="text-[11px] text-muted-foreground">
                      {t("Vale a partir da versão {versao}").replace(
                        "{versao}",
                        rotuloDaVersao(item.desde),
                      )}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
