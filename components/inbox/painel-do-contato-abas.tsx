"use client";

/**
 * A CASCA DO PAINEL DO CONTATO — TOPO FIXO E QUATRO ABAS (#5472, itens 7 a 10).
 *
 * Este componente NÃO conhece o conteúdo de bloco nenhum: recebe os blocos já
 * montados (`conteudo`, o mesmo mapa `data-modulo` que o painel desenha desde o
 * #3008) e os distribui pelas abas que `lib/inbox/abas-do-contato.ts` declara.
 * A entrega é CASCA e ORDEM: nenhum JSX de bloco é copiado para cá, e nenhuma
 * lógica de bloco é reescrita.
 *
 * ─── Por que o painel inativo usa `lg:hidden`, e não `hidden` ───────────────
 *
 * No celular o painel do contato é a gaveta do `Sheet`, e a regra da casa é que
 * nada que já está na vista suma. Abas que ESCONDEM bloco no celular fariam
 * exatamente isso — quem atende de telefone perderia o bloco de um toque de
 * distância e não saberia que ele existe. Então: abaixo de `lg` os quatro
 * painéis ficam visíveis, empilhados na ordem do catálogo (a mesma de hoje, ver
 * o mapa), e a barra de abas só aparece no computador. `hidden` (atributo)
 * tiraria o bloco da árvore de acessibilidade nos DOIS tamanhos — é por isso
 * que a classe leva o prefixo de breakpoint.
 *
 * ─── Acessibilidade ────────────────────────────────────────────────────────
 *
 * A barra usa o `Tabs` do app (`components/ui/tabs`, o mesmo de `InboxFilters`)
 * — setas, Home e End vêm do Radix. Cada gatilho declara `aria-controls` para o
 * `id` do seu painel, e cada painel é `role="tabpanel"` com `aria-labelledby` do
 * gatilho: `id` e `aria-controls` são nossos (o Radix deixa sobrescrever), para
 * que o painel exista MESMO quando não é o ativo — é ele que o celular mostra.
 */

import { useId, useState, type ReactNode } from "react";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useT } from "@/hooks/i18n/useT";
import {
  ABAS_DO_CONTATO,
  LUGAR_DO_BLOCO,
  blocosDoTopo,
  type AbaDoContato,
} from "@/lib/inbox/abas-do-contato";
import type { IdModuloDaLateral, ModuloDaLateral } from "@/lib/inbox/modulos-da-lateral";
import { cn } from "@/lib/utils";

interface Props {
  /** A faixa que já existia no painel (personalizar módulos, recolher). */
  topo: ReactNode;
  /** A identidade do contato (avatar, nome, telefone) — também fixa. */
  identidade: ReactNode;
  /** Avisos que convivem com o conteúdo (ex.: leitura desatualizada). */
  aviso?: ReactNode;
  /** Ordem e visibilidade escolhidas pela pessoa (#3008). */
  modulos: readonly ModuloDaLateral[];
  /** O bloco já montado de cada módulo — o mesmo mapa do painel. */
  conteudo: Record<IdModuloDaLateral, ReactNode>;
  /** O que uma aba mostra acima dos seus blocos (o negócio em destaque). */
  destaques?: Partial<Record<AbaDoContato, ReactNode>>;
  /** Aba aberta no primeiro paint. */
  abaInicial?: AbaDoContato;
}

export function PainelDoContatoAbas({
  topo,
  identidade,
  aviso,
  modulos,
  conteudo,
  destaques,
  abaInicial = "resumo",
}: Props) {
  const t = useT();
  const [aba, setAba] = useState<AbaDoContato>(abaInicial);
  // `useId` evita colisão quando o painel monta duas vezes (painel xl + gaveta).
  const base = useId();
  const idDoGatilho = (a: AbaDoContato) => `${base}-aba-${a}`;
  const idDoPainel = (a: AbaDoContato) => `${base}-painel-${a}`;

  const visiveis = modulos.filter((modulo) => modulo.visivel);
  const noTopo = blocosDoTopo().filter((id) => visiveis.some((modulo) => modulo.id === id));

  return (
    <Tabs
      value={aba}
      onValueChange={(valor) => setAba(valor as AbaDoContato)}
      // `contents`: a raiz do Radix não entra na pilha do `<aside>`, então o
      // `gap-4` entre os blocos continua sendo o de antes.
      className="contents"
    >
      {/*
        O TOPO FIXO: o que não pode rolar para fora — personalizar, recolher, a
        identidade do contato, a carteira e a barra de abas. `sticky` no mesmo
        `top-0` da faixa que já existia; o `-mx-4 -mt-4` estica até a borda do
        painel, cancelando o `padding` do `<aside>`.
      */}
      <div
        data-testid="inbox-topo-do-contato"
        className="sticky top-0 z-10 -mx-4 -mt-4 flex shrink-0 flex-col gap-2 border-b border-border bg-background px-4 pt-1 pb-2"
      >
        {topo}
        {identidade}
        {noTopo.map((id) => (
          <div key={id} data-modulo={id} className="contents">
            {conteudo[id]}
          </div>
        ))}
        {/*
          A barra só no computador: no celular os quatro painéis ficam todos
          visíveis (abaixo), e uma barra que não esconde nada seria só ruído.
        */}
        <TabsList className="hidden w-full justify-start lg:flex" data-testid="inbox-abas-do-contato">
          {ABAS_DO_CONTATO.map((declarada) => (
            <TabsTrigger
              key={declarada.id}
              value={declarada.id}
              id={idDoGatilho(declarada.id)}
              // Sobrescreve o `aria-controls` do Radix (que apontaria para um
              // `TabsContent` inexistente): o painel é nosso, e existe sempre.
              aria-controls={idDoPainel(declarada.id)}
              data-aba-botao={declarada.id}
              className="flex-1 px-2 text-xs"
            >
              {t(declarada.rotulo)}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>

      {aviso}

      {ABAS_DO_CONTATO.map((declarada) => {
        const ativa = declarada.id === aba;
        return (
          <div
            key={declarada.id}
            id={idDoPainel(declarada.id)}
            role="tabpanel"
            data-aba={declarada.id}
            data-estado={ativa ? "ativa" : "inativa"}
            aria-labelledby={idDoGatilho(declarada.id)}
            className={cn("flex flex-col gap-4", !ativa && "lg:hidden")}
          >
            {destaques?.[declarada.id]}
            {visiveis
              // A ordem é a da PESSOA (`modulos`), não a do catálogo: quem subiu
              // um bloco no "Personalizar lateral" continua com ele em cima,
              // dentro da aba dele.
              .filter((modulo) => LUGAR_DO_BLOCO[modulo.id].aba === declarada.id && !LUGAR_DO_BLOCO[modulo.id].noTopo)
              .map((modulo) => (
                <div key={modulo.id} data-modulo={modulo.id} className="contents">
                  {conteudo[modulo.id]}
                </div>
              ))}
          </div>
        );
      })}
    </Tabs>
  );
}
