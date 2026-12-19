"use client";

/**
 * A FICHA DO CLIENTE EM DESPLEGABLES (fork, dez/2026) — substitui as quatro abas.
 *
 * Mesma regra da casca anterior: este componente NÃO conhece o conteúdo de bloco
 * nenhum. Recebe os blocos já montados (`conteudo`, o mesmo mapa `data-modulo`)
 * e decide só ONDE cada um aparece: em qual desplegable (`SECAO_DO_BLOCO`) e se a
 * vista atual o mostra. A ordem dentro de cada desplegable é a da pessoa
 * ("Personalizar lateral"), e um bloco desligado lá continua desligado.
 *
 * Cada desplegable abre e fecha por conta própria (um `Accordion` por seção; o
 * componente da casa é de um-item-aberto, e aqui se quer independência).
 * Na vista simples, o que fica de fora não some: um botão leva à vista completa.
 */

import { useState, type ReactNode } from "react";

import { Accordion, AccordionItem } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import type { IdModuloDaLateral, ModuloDaLateral } from "@/lib/inbox/modulos-da-lateral";
import { SECAO_DO_BLOCO, TITULO_DA_SECAO } from "@/lib/inbox/secoes-da-ficha";
import { SECOES_DA_FICHA, type SecaoDaFicha } from "@/lib/inbox/vista";

import { useVista } from "./vista-context";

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
  /** O negócio em destaque (etapa alterável), logo acima dos desplegables. */
  destaque?: ReactNode;
}

export function PainelDoContatoDesplegables({ topo, identidade, aviso, modulos, conteudo, destaque }: Props) {
  const t = useT();
  const { vista, setVista, secoes } = useVista();
  const [abertas, setAbertas] = useState<ReadonlySet<SecaoDaFicha>>(() => new Set<SecaoDaFicha>(["negocio"]));

  const visiveis = modulos.filter((m) => m.visivel);
  const noTopo = visiveis.filter((m) => SECAO_DO_BLOCO[m.id] === "topo");
  const blocosDa = (secao: SecaoDaFicha) => visiveis.filter((m) => SECAO_DO_BLOCO[m.id] === secao);

  const comBloco = SECOES_DA_FICHA.filter((s) => blocosDa(s).length > 0);
  const mostradas = comBloco.filter((s) => secoes.includes(s));
  const escondidas = comBloco.length - mostradas.length;

  function alternar(secao: SecaoDaFicha, aberta: boolean) {
    setAbertas((atual) => {
      const novo = new Set(atual);
      if (aberta) novo.add(secao);
      else novo.delete(secao);
      return novo;
    });
  }

  return (
    <>
      <div
        data-testid="inbox-topo-do-contato"
        className="sticky top-0 z-10 -mx-4 -mt-4 flex shrink-0 flex-col gap-2 border-b border-border bg-background px-4 pt-1 pb-2"
      >
        {topo}
        {identidade}
      </div>

      {/* A tarjeta de etapa vem ANTES da carteira (auditoría de diseño, M3): o
          dado mais usado por quem vende fica no topo, e a carteira — que quase
          sempre diz "sem vendedor" — desce um degrau.

          Os dois rolam com a ficha, e não ficam presos no topo: preso, o cartão
          de etapa (~180 px) somado à carteira (~95 px) tomava 60% da altura da
          ficha a 1366x768 e deixava ~270 px para os desplegables. */}
      {destaque}
      {noTopo.map((m) => (
        <div key={m.id} data-modulo={m.id} className="contents">
          {conteudo[m.id]}
        </div>
      ))}

      {aviso}

      <div className="flex flex-col gap-2" data-testid="inbox-desplegables-do-contato" data-vista={vista}>
        {mostradas.map((secao) => (
          <Accordion
            key={secao}
            value={abertas.has(secao) ? secao : null}
            onValueChange={(v) => alternar(secao, v === secao)}
          >
            <AccordionItem
              value={secao}
              summary={<span className="text-base font-semibold">{t(TITULO_DA_SECAO[secao])}</span>}
              contentClassName="gap-4"
              mantenerMontado
            >
              <div data-secao={secao} className="flex flex-col gap-4">
                {blocosDa(secao).map((m) => (
                  <div key={m.id} data-modulo={m.id} className="contents">
                    {conteudo[m.id]}
                  </div>
                ))}
              </div>
            </AccordionItem>
          </Accordion>
        ))}
      </div>

      {vista === "simples" && escondidas > 0 && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 w-full"
          data-testid="inbox-ver-toda-a-ficha"
          onClick={() => setVista("completa")}
        >
          {t("Ver toda a ficha")} ({escondidas})
        </Button>
      )}
    </>
  );
}
