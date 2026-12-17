import { redirect } from "next/navigation";

import { exigirProvaDeMfa, requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { loadOnboardingState } from "@/app/actions/onboarding/_shared";
import { Stepper } from "./_components/Stepper";
import { OutrasOrganizacoes } from "./_components/OutrasOrganizacoes";
import { SkipToEnd } from "./_components/SkipToEnd";
import { SimboloDoProduto } from "@/components/branding/MarcaDoProduto";
import { marcaEhADoProduto } from "@/lib/branding";
import { marcaDaInstalacao } from "@/lib/branding/instalacao";
import { ICONE_DESENHADO, iconeDaAba } from "@/lib/branding/icone";
import { marcaDaSaida } from "@/lib/branding/saida";
import { baseDoStorage } from "@/lib/branding/logo";
import { passosVisiveis } from "@/lib/onboarding/passos";
import { env } from "@/lib/env";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

export default async function OnboardingLayout({ children }: { children: React.ReactNode }) {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  // Acompanhamento observa a organização incompleta no shell com saída explícita.
  if (user.support) redirect("/app/inbox");
  // Sem organização o onboarding não tem o que mostrar — mas mandar para
  // `/login` fechava o círculo: quem entrasse de novo voltaria para cá. A saída
  // é a tela que CRIA a organização que falta.
  if (!activeOrg) redirect("/get-started");

  const { state, onboardedAt } = await loadOnboardingState(activeOrg.orgId);
  if (onboardedAt) redirect("/app/inbox");
  // A mesma regra de sessão do layout de `/app`: quem tem fator prova antes do
  // wizard. Depois dos redirects, para só quem vai VER o wizard pagar a leitura.
  await exigirProvaDeMfa();

  // Os passos que ESTA instalação oferece, com o que já foi resolvido. O
  // indicador não decide mais nada sozinho — ele desenha o que recebe.
  const passos = passosVisiveis({ lojaLigada: env.NUVEMSHOP_ENABLED }).map((p) => ({
    segmento: p.segmento,
    rotulo: p.rotulo,
    cumprido: p.cumprido(state),
  }));

  const isDev = process.env.NODE_ENV !== "production";
  // Ícone pequeno de REFORÇO, nunca o logotipo completo: o nome já é escrito
  // como legenda ao lado (`marca.name`), então usar o logo inteiro aqui duplica
  // a marca em dois formatos ao mesmo tempo. `iconeDaAba` é a mesma resolução
  // de `app/icon.tsx` — arquivo subido em Marca › ícone da aba, com fallback
  // para o ladrilho desenhado quando não há upload.
  //
  // Sem ícone subido e sem marca própria, o `/icon` desenharia o símbolo do
  // produto num PNG sempre claro. Aí vale o SVG inline, que acompanha o tema:
  // a marca padrão não muda de cara. A condição é a MESMA de `app/icon.tsx`
  // (`marcaDaSaida(null)`, banco acima do `.env`). Nenhuma das duas lança.
  const linhaDaMarca = await marcaDaInstalacao();
  const iconeUrl = iconeDaAba(linhaDaMarca?.favicon_path, baseDoStorage());
  const marcaDoIcone = await marcaDaSaida(null);
  const simboloDoProduto =
    iconeUrl === ICONE_DESENHADO &&
    marcaEhADoProduto({ name: marcaDoIcone.nome, logoUrl: marcaDoIcone.logoUrl });

  return (
    <IdiomaProvider locale={user.idioma}>
      {/* Um fundo só em toda a página: os cartões dos passos é que levantam. */}
      <div className="flex min-h-screen flex-col bg-bg">
        <header className="border-b border-border">
          <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              {/* O nome está escrito logo abaixo — o símbolo é reforço, não legenda. */}
              {simboloDoProduto ? (
                <SimboloDoProduto
                  nome={marcaDoIcone.nome}
                  decorativo
                  className="h-9 w-9 shrink-0"
                />
              ) : (
                // <img> em vez de next/image de propósito, mesmo motivo de
                // `components/shell/Sidebar.tsx`: a URL vem de quem hospeda (banco),
                // fora da allowlist de domínios fechada no build da imagem pré-buildada.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={iconeUrl}
                  alt=""
                  aria-hidden
                  decoding="async"
                  className="h-9 w-9 shrink-0 rounded-md object-contain"
                />
              )}
              <div className="min-w-0">
                <p className="truncate text-xs tracking-wider text-text-muted uppercase">
                  {marcaDoIcone.nome}
                </p>
                <h1 className="truncate text-lg font-semibold tracking-tight">{activeOrg.name}</h1>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {/*
                A SAÍDA, para quem tem outra organização. Ver o cabeçalho de
                `OutrasOrganizacoes`: sem ela, trocar de organização pelo seletor
                do topo levava a um wizard sem porta de volta — o layout de `/app`
                sai da árvore e leva o `TenantSwitcher` junto.
              */}
              <OutrasOrganizacoes
                outras={user.organizations
                  .filter((o) => o.organization_id !== activeOrg.orgId)
                  .map((o) => ({ id: o.organization_id, nome: o.organization_name }))}
              />
              {isDev ? <SkipToEnd /> : null}
            </div>
          </div>
        </header>
        {/*
          Duas colunas a partir de `lg`: o indicador de etapas vertical e fixo
          à esquerda, o passo à direita. Abaixo de `lg` o indicador vira
          "Etapa N de M" com a barra de progresso e vem antes do conteúdo (é a
          ordem do DOM, então a ordem de tab e a de leitura não mudam).
        */}
        <div className="mx-auto grid w-full max-w-5xl flex-1 grid-cols-1 content-start gap-x-12 gap-y-6 px-4 py-8 sm:px-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:py-12">
          <aside className="lg:sticky lg:top-8 lg:self-start">
            <Stepper passos={passos} />
          </aside>
          <main className="max-w-2xl min-w-0">{children}</main>
        </div>
      </div>
    </IdiomaProvider>
  );
}
