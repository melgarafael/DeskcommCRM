import { notFound } from "next/navigation";

import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { exigirProvaDeMfa, loadAuthUser, mfaEmDividaEstrita } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { pedidoDosRecados } from "@/lib/recados/busca";
import { recadosNoCabecalho } from "@/lib/recados/painel";
import { podeVerRecados } from "@/lib/recados/quem-ve";

import { BotaoAbrirRecados, RecadosClient } from "./_client";

/** Só quem vê a tela recebe o título: na página de não encontrada, "Recados" na aba confirmaria que ela existe. */
export async function generateMetadata() {
  const user = await loadAuthUser();
  return user && podeVerRecados(user) ? { title: "Recados" } : {};
}
export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await loadAuthUser();
  // Quem não vê recados (quem atende, o administrador de uma organização, uma
  // sessão de suporte, ou qualquer um com o canal dormente) recebe o 404 das
  // vizinhas só-do-dono — a tela não confirma nem que existe.
  if (!user || !podeVerRecados(user)) notFound();
  // As escritas desta tela usam a régua estrita; sem isto, quem entrou por
  // dispositivo confiável abriria a tela e levaria `mfa_required` a cada chave.
  await exigirProvaDeMfa(mfaEmDividaEstrita);

  const noCabecalho = await recadosNoCabecalho(user);

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 px-6 py-6">
      <CabecalhoDaSubTela idioma={user.idioma} titulo={traduzir("Recados", user.idioma)}>
        <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {traduzir(
              "Da equipe que mantém este sistema, para quem o administra. Quem atende não vê esta tela.",
              user.idioma,
            )}
          </p>
          <BotaoAbrirRecados />
        </div>
      </CabecalhoDaSubTela>
      <RecadosClient
        origem={pedidoDosRecados().url}
        // Com tudo desligado o cabeçalho não tem o ícone — nem a gaveta dele —,
        // e "Rever a apresentação" precisa de uma gaveta para abrir.
        gavetaPropria={!noCabecalho}
      />
    </div>
  );
}
