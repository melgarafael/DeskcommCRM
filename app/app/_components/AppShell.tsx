"use client";
import { useEffect, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Sidebar } from "@/components/shell/Sidebar";
import { TopBar } from "@/components/shell/TopBar";
import { BarraInferior } from "@/components/shell/BarraInferior";
import { BarraDeProgressoNavegacao } from "@/components/shell/BarraDeProgressoNavegacao";
import { useSinalDePresenca } from "@/hooks/atendimento/useSinalDePresenca";
import { useInboundMessageAlerts } from "@/hooks/notifications/useInboundMessageAlerts";
import { useInboundCallAlerts } from "@/hooks/calls/useInboundCallAlerts";
import { useCrmAlerts } from "@/hooks/notifications/useCrmAlerts";
import { useNotifyOpenFromServiceWorker } from "@/lib/notifications/notify_open";
import { ensureNotifyServiceWorker } from "@/lib/notifications/service_worker";
import { estiloDaReserva, useOcupacaoDoRodape } from "@/lib/ui/rodape-ocupado";
import { CLASSE_DA_SECAO, classeDaSecao } from "@/lib/navigation/classes-estaveis";

interface AppShellProps {
  sidebarCollapsed: boolean;
  /**
   * A pessoa pode atender (agent+)? Vem do papel resolvido no layout, e não de
   * uma consulta desta casca.
   *
   * Só quem atende emite o sinal de presença: o roster que a tela Equipe mostra
   * é agent+, e a rota do sinal exige o mesmo papel. `viewer` batendo colheria
   * 403 a cada minuto em nome de ninguém.
   */
  podeAtender: boolean;
  children: ReactNode;
}

export function AppShell({ sidebarCollapsed, podeAtender, children }: AppShellProps) {
  useInboundMessageAlerts();
  useInboundCallAlerts();
  useCrmAlerts();
  useNotifyOpenFromServiceWorker();
  // O SW em todo /app, e não só depois da permissão de avisos: é ele que
  // responde a página neutra quando a navegação cai sem rede (ADR-0006, D4),
  // e é aqui que a versão nova dele substitui a antiga depois de um deploy.
  // Sem contexto seguro (http://IP) a função devolve null e nada acontece.
  useEffect(() => {
    void ensureNotifyServiceWorker();
  }, []);
  // O SINAL DE PRESENÇA (issue #996) sai daqui porque presença é "esta aba
  // está aberta" — não "a pessoa está na tela Equipe". Quem atende passa o dia
  // no Inbox e na Agenda; um emissor amarrado à tela de gestão diria que só o
  // gerente está presente.
  useSinalDePresenca(podeAtender);
  // O que as peças fixas do rodapé declararam ocupar agora (issue #1305). Sem
  // chamada nenhuma é ZERO, e aí o `<main>` fica exatamente como sempre foi —
  // o `p-6` inteiro é rodapé. Com o painel de chamada na tela, é ele que
  // decide a faixa que o conteúdo perde, e ninguém mais mede isso por fora.
  const ocupacaoDoRodape = useOcupacaoDoRodape();
  /**
   * A SEÇÃO DO CONTEÚDO (#4705). O menu já dizia em que grupo a pessoa está
   * (`nav-grupo-<id>`), e o conteúdo não dizia nada: com CSS personalizado era
   * impossível pintar a tela de CRM sem pintar todas. A classe vem do pathname
   * pelo MESMO registro de navegação do menu (`classeDaSecao`) — uma regra só,
   * nada por tela. Rota fora do registro fica só com `tela-secao`.
   */
  const caminho = usePathname();
  const secao = classeDaSecao(caminho ?? "");
  // A TELA DE TV (#6429) abre em tela cheia, para ficar numa TV: sem menu
  // lateral, sem barra do topo e sem barra de abas do celular. Os portões de
  // sessão/MFA continuam sendo os do layout de `/app`, acima desta casca.
  if (caminho === "/app/tv" || (caminho ?? "").startsWith("/app/tv/")) {
    return (
      <div data-casca="raiz" data-tela-cheia="true" className="min-h-dvh w-full bg-background">
        <BarraDeProgressoNavegacao />
        {children}
      </div>
    );
  }
  return (
    /*
      `min-h-dvh`, e não `min-h-screen`: `100vh` no celular é a janela com a
      barra de endereço RECOLHIDA, um valor que o navegador nunca corrige.
      Enquanto a barra está visível — que é o estado em que a página abre — a
      casca mede mais que a janela, e o fundo da tela fica sempre um pouco
      além do alcance, com a página nascendo rolável sem ter conteúdo para
      rolar. `dvh` é a altura dinâmica, que acompanha a barra aparecendo e
      sumindo. Princípio 2 de `docs/design-system/screen-flow/07-responsive-strategy.md`,
      escrito em abril de 2026 e aplicado em 6 lugares de 33 até aqui.

      Menos `--faixas-de-cima` (publicada por `FaixasDeCima`): as faixas do
      topo ficam ACIMA da casca, e sem o desconto o documento media a tela
      mais a faixa — rolável justo quando o WhatsApp está desconectado.
    */
    <div data-casca="raiz" className="flex min-h-[calc(100dvh-var(--faixas-de-cima,0px))] w-full overflow-x-clip bg-background">
      <BarraDeProgressoNavegacao />
      <div className="hidden md:block">
        <Sidebar collapsed={sidebarCollapsed} />
      </div>
      {/*
        `min-w-0` é o que permite a coluna de conteúdo ENCOLHER. Um flex item
        nasce com `min-width: auto`, ou seja, nunca fica menor que o conteúdo —
        então qualquer bloco largo (uma fila de abas, uma tabela) empurrava a
        PÁGINA INTEIRA para o lado em vez de rolar dentro da própria caixa, e o
        conteúdo sumia sem nada indicando que existia.

        Medido em 390x844 no detalhe do agente, que tem seis abas: a página
        estourava 476px na horizontal; com esta classe, 212px — o que sobra é o
        cabeçalho, presente também em telas que não têm abas (a lista de agentes
        estoura 236px). Isolado ancestral por ancestral: é este o que decide.
      */}
      {/*
        Sem `md:ml-*`: a barra voltou a ocupar lugar na linha (ver o comentário
        em `Sidebar.tsx`), então o que sobra para esta coluna é exatamente o que
        ela não usou. A margem existia para compensar uma barra `fixed`, e era a
        SEGUNDA medida da mesma coisa — a que discordava e deixava a barra por
        cima da lista.
      */}
      <div
        data-casca="conteudo"
        className="flex min-h-[calc(100dvh-var(--faixas-de-cima,0px))] min-w-0 flex-1 flex-col"
      >
        <TopBar />
        {/*
          O RODAPÉ DESCONTA O QUE AS PEÇAS FIXAS OCUPAM (issue #1305).

          `estiloDaReserva` devolve `undefined` quando não há peça registrada —
          nenhum estilo, e aí quem responde pela faixa de baixo é a classe
          `pb-area-segura` —, e um `padding-bottom` que consome
          `--rodape-ocupado` quando há. O que ele descontou está também no
          atributo `data-rodape-ocupado`: é por ali que o gate mede esta faixa
          sem depender de o jsdom computar `var()` (ele não computa), e é o que
          aparece no inspetor quando alguém pergunta quanto o rodapé perdeu.

          `p-4 sm:p-6`: 24px de margem em cada lado de uma tela de 360px come
          13% da largura útil. O `AdminShell` já usava este par — aqui a casca
          do tenant passa a usar o mesmo.

          `pb-area-segura` é o piso da faixa de baixo quando NÃO há peça fixa:
          `max(var(--space-6), env(safe-area-inset-bottom))`. Sem ela, no iOS em
          tela cheia o fim do conteúdo ficava atrás do indicador de home — e com
          peça fixa quem cobre isso é o terceiro termo do `max()` do contrato.
        */}
        <main
          className={[CLASSE_DA_SECAO, secao, "flex-1 overflow-auto p-4 pb-area-segura sm:p-6"]
            .filter(Boolean)
            .join(" ")}
          style={estiloDaReserva(ocupacaoDoRodape)}
          data-rodape-ocupado={ocupacaoDoRodape}
        >
          {children}
        </main>
      </div>
      {/*
        A BARRA DE ABAS DO CELULAR, irmã do `<main>` e não filha dele.

        Ela é `fixed`, então o lugar na árvore não decide onde ela desenha — mas
        decide duas coisas que importam. Dentro do `<main>`, que tem
        `overflow-auto`, ela entraria no contexto de rolagem do conteúdo; e o
        `<main>` é justamente quem DESCONTA a faixa que ela ocupa, pelo contrato
        de `rodape-ocupado`. Peça que mora dentro de quem a desconta é a receita
        do laço.

        Ela própria se esconde acima de `md` — o mesmo corte em que a barra
        lateral aparece, logo acima.
      */}
      <BarraInferior />
    </div>
  );
}
