"use client";

import { useId, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CheckboxField } from "@/components/ui/checkbox";
import type { SituacaoDoItem } from "@/lib/trabalhadores/contratos";
import { CaretDown } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { AbrirFeito } from "./feito";
import { Lista, useFormato, useMotivo } from "./pecas";
import { SITUACAO_DO_ITEM, acaoConhecida, alvoConhecido } from "./rotulos";
import { Campos, CamposDoItem, Padrao, camposAlemDoNome, camposDoItem, nomeDoItem, soRetrato, useNomeDoCampo, useValorEmLinha } from "./ValorDeProposta";
import type { ItemNaTela } from "./vazios";

const FORA: readonly SituacaoDoItem[] = ["pulado", "recusado", "excluido"];

/** A mesma ação em vários itens do mesmo tipo. */
export const ehLote = (itens: ItemNaTela[]) =>
  itens.length > 1 && itens.every((i) => i.acao === itens[0]!.acao && i.alvo_tipo === itens[0]!.alvo_tipo);

/** São de cada um por natureza, ou já estão no quadro das mensagens: na linha só repetiriam. Ficam no antes e depois aberto. */
const SO_ABERTO = ["contato_id", "vaga", "numero_telefone", "numero_conectado"];
const camposDaLinha = (i: ItemNaTela) => camposAlemDoNome(i).filter((c) => !SO_ABERTO.includes(c));

/** O antes e o depois de um campo, para comparar. `null`: o item não cita o campo. */
const conteudo = (i: ItemNaTela, campo: string) =>
  camposDoItem(i).includes(campo) ? JSON.stringify([i.antes?.[campo] ?? null, soRetrato(i, campo), i.depois?.[campo] ?? null]) : null;

interface Comum {
  campo: string;
  conteudo: string;
  /** Um item com esse conteúdo, para mostrar. */
  modelo: ItemNaTela;
  emTodos: boolean;
  /** Ninguém pediu em nenhum deles. Pedido ou aviso em um só já deixa o campo à vista. */
  padrao: boolean;
}

const ehPadrao = (c: Comum) => c.padrao;

/** O que se repete em todos, ou em mais da metade. Quem foge disso mostra a diferença na própria linha. */
export function camposComuns(itens: ItemNaTela[]): Comum[] {
  if (itens.length < 2) return [];
  return [...new Set(itens.flatMap(camposDaLinha))].flatMap((campo) => {
    const grupos = new Map<string, ItemNaTela[]>();
    for (const i of itens) {
      const c = conteudo(i, campo);
      if (c !== null) grupos.set(c, [...(grupos.get(c) ?? []), i]);
    }
    const maior = [...grupos].find(([, g]) => g.length > itens.length / 2);
    if (!maior) return [];
    const [igual, grupo] = maior;
    const padrao = grupo.every((i) => i.padrao?.includes(campo));
    return [{ campo, conteudo: igual, modelo: grupo[0]!, emTodos: grupo.length === itens.length, padrao }];
  });
}

export function Lote({
  itens,
  escolhe,
  excluidos,
  aoIncluir,
  aoMarcarTodos,
}: {
  itens: ItemNaTela[];
  escolhe: boolean;
  excluidos: ReadonlySet<string>;
  aoIncluir: (id: string, sim: boolean) => void;
  aoMarcarTodos: (sim: boolean) => void;
}) {
  const { t, tag } = useFormato();
  const dentro = itens.filter((i) => !FORA.includes(i.situacao));
  const fora = itens.filter((i) => FORA.includes(i.situacao));
  const comuns = camposComuns(dentro);
  const modelo = dentro[0];
  const emTodos = comuns.filter((c) => c.emTodos);
  const naMaioria = comuns.filter((c) => !c.emTodos);
  const diferentes = (i: ItemNaTela) =>
    [...new Set([...camposDaLinha(i), ...naMaioria.map((c) => c.campo)])].filter(
      (campo) => comuns.find((c) => c.campo === campo)?.conteudo !== conteudo(i, campo),
    );
  const marcaveis = dentro.filter((i) => i.situacao === "pendente").length;
  const com = (texto: string, n: number) => texto.replace("{n}", n.toLocaleString(tag));
  // O nome pode faltar (contato pessoal, texto apagado): a posição ainda distingue um do outro.
  const nome = (i: ItemNaTela) =>
    nomeDoItem(i) ?? `${t(alvoConhecido(i.alvo_tipo))} (${(itens.indexOf(i) + 1).toLocaleString(tag)})`;

  return (
    <div className="space-y-4">
      {modelo && dentro.length > 1 ? (
        <Card className="space-y-4 p-4 sm:p-5">
          <div>
            <h3 className="text-sm font-semibold">
              {com(modelo.alvo_tipo === "negocio" ? t("Em todos os {n} negócios") : t("Em todos os {n} itens"), dentro.length)}
            </h3>
            <p className="text-sm text-text-muted">{t(acaoConhecida(modelo.acao))}</p>
          </div>
          <Comuns campos={emTodos.filter((c) => !ehPadrao(c))} />
          <Padrao campos={emTodos.filter(ehPadrao).length}>
            <div className="space-y-4">
              <Comuns campos={emTodos.filter(ehPadrao)} />
            </div>
          </Padrao>
          {naMaioria.length > 0 ? (
            <div className="space-y-4 border-t border-border pt-4">
              <h4 className="text-sm font-semibold">{t("Na maioria deles. Quem é diferente mostra na própria linha")}</h4>
              <Comuns campos={naMaioria} />
            </div>
          ) : null}
        </Card>
      ) : null}
      {fora.length > 0 && dentro.length > 0 ? (
        <a href="#ficaram-de-fora" className="block text-sm underline underline-offset-4">
          {fora.length === 1 ? t("1 ficou de fora. Ver o motivo") : com(t("{n} ficaram de fora. Ver os motivos"), fora.length)}
        </a>
      ) : null}
      {escolhe ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto text-sm tabular-nums max-sm:basis-full" aria-live="polite">
            {com(t("{a} de {n} marcados"), marcaveis).replace("{a}", (marcaveis - excluidos.size).toLocaleString(tag))}
          </p>
          <Button variant="outline" size="sm" onClick={() => aoMarcarTodos(true)}>
            {t("Marcar todos")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => aoMarcarTodos(false)}>
            {t("Desmarcar todos")}
          </Button>
          {/* No celular a decisão fica depois da lista inteira. */}
          <Button asChild variant="outline" size="sm" className="lg:hidden">
            <a href="#decisao">{t("Ir para a decisão")}</a>
          </Button>
        </div>
      ) : null}
      {dentro.length > 0 ? (
        <Lista rotulo={t("O que muda em cada um")}>
          {dentro.map((i) => (
            <Linha
              key={i.id}
              item={i}
              nome={nome(i)}
              campos={diferentes(i)}
              comecaAberta={dentro.length === 1}
              marcada={escolhe && i.situacao === "pendente" ? !excluidos.has(i.id) : null}
              aoMarcar={(sim) => aoIncluir(i.id, sim)}
            />
          ))}
        </Lista>
      ) : null}
      {fora.length > 0 ? (
        <section id="ficaram-de-fora" aria-label={t("Ficaram de fora")} className="scroll-mt-20 space-y-2">
          <h3 className="text-sm font-semibold">{t("Ficaram de fora")}</h3>
          <Lista>
            {fora.map((i) => (
              <Linha key={i.id} item={i} nome={nome(i)} campos={[]} marcada={null} />
            ))}
          </Lista>
        </section>
      ) : null}
    </div>
  );
}

/** O que muda, com antes e depois; o que só dá o contexto, em texto. Aqui não há o que abrir: o que não cabe em uma linha vai inteiro. */
function Comuns({ campos }: { campos: Comum[] }) {
  const emLinha = useValorEmLinha();
  const emTexto = ({ campo, modelo }: Comum) => soRetrato(modelo, campo) && emLinha(modelo.antes?.[campo], campo) !== null;
  return (
    <>
      {campos.map((c) => (emTexto(c) ? null : <Campos key={c.campo} item={c.modelo} campos={[c.campo]} />))}
      <div>
        {campos.map((c) => (emTexto(c) ? <Resumo key={c.campo} item={c.modelo} campos={[c.campo]} /> : null))}
      </div>
    </>
  );
}

/** Os campos em texto corrido. O que não cabe na linha é dito, para ninguém aprovar sem saber que existe. */
function Resumo({ item: i, campos }: { item: ItemNaTela; campos: string[] }) {
  const { t } = useFormato();
  const emLinha = useValorEmLinha();
  const nomeDoCampo = useNomeDoCampo();
  const texto = (campo: string) => {
    const rotulo = nomeDoCampo(campo);
    if (!camposDoItem(i).includes(campo)) return `${rotulo}: ${t("não faz parte desta mudança")}`;
    const antes = emLinha(i.antes?.[campo], campo);
    if (soRetrato(i, campo)) return `${rotulo}, ${t("como estava")}: ${antes ?? t("abra para ver")}`;
    const depois = emLinha(i.depois?.[campo], campo);
    if (depois === null) return `${rotulo}: ${t("abra para ver")}`;
    const mudou = i.antes !== null && Object.hasOwn(i.antes, campo) && JSON.stringify(i.antes[campo]) !== JSON.stringify(i.depois?.[campo]);
    if (!mudou) return `${rotulo}: ${depois}`;
    return antes === null
      ? `${rotulo}: ${depois} (${t("abra para ver o de antes")})`
      : `${rotulo}: ${t("de {a} para {b}").replace("{a}", () => antes).replace("{b}", () => depois)}`;
  };
  return (
    <span className="block text-xs text-text-muted [overflow-wrap:anywhere]">
      {campos.map((c) => (
        <span key={c} className="block">
          {texto(c)}
        </span>
      ))}
    </span>
  );
}

/** O que houve com o item, em uma frase só: o motivo, ou a dúvida que o sistema ainda tenta tirar. */
export function Explicacao({ item: i }: { item: ItemNaTela }) {
  const { t } = useFormato();
  const motivo = useMotivo();
  if (i.situacao === "incerto" && i.motivo !== "nao_da_para_saber") {
    return (
      <p className="text-sm text-warning-fg">
        {i.aplicado_em
          ? t("O sistema não conseguiu confirmar se esta mudança foi desfeita. Confira antes de repetir.")
          : t("O sistema não conseguiu confirmar se esta mudança entrou. Confira antes de repetir.")}
      </p>
    );
  }
  return i.motivo ? <p className="text-xs text-text-muted">{motivo(i.motivo)}</p> : null;
}

function Linha({
  item: i,
  nome,
  campos,
  comecaAberta = false,
  marcada,
  aoMarcar,
}: {
  item: ItemNaTela;
  nome: string;
  /** Só o que difere dos outros. */
  campos: string[];
  comecaAberta?: boolean;
  /** `null`: não se escolhe. */
  marcada: boolean | null;
  aoMarcar?: (sim: boolean) => void;
}) {
  const { t } = useFormato();
  const id = useId();
  const [aberta, setAberta] = useState(comecaAberta);
  const diferencas = campos.length > 0 && !aberta ? <Resumo item={i} campos={campos} /> : null;
  return (
    <li className="px-4 py-2 sm:px-5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 md:py-2">
          {marcada === null ? (
            <>
              <p className="text-sm [overflow-wrap:anywhere] max-md:pt-2">{nome}</p>
              {diferencas}
            </>
          ) : (
            <CheckboxField
              label={nome}
              labelClassName="[overflow-wrap:anywhere]"
              description={diferencas}
              checked={marcada}
              onChange={(e) => aoMarcar?.(e.target.checked)}
            />
          )}
          <Explicacao item={i} />
          {i.situacao !== "pendente" ? (
            <Badge
              className="mt-1"
              variant={i.situacao === "aplicado" ? "success" : i.situacao === "incerto" ? "warning" : "neutral"}
            >
              {t(SITUACAO_DO_ITEM[i.situacao])}
            </Badge>
          ) : null}
          <div>
            <AbrirFeito item={i} />
          </div>
        </div>
        {camposDoItem(i).length > 0 ? (
          <Button
            variant="ghost"
            size="icon"
            aria-expanded={aberta}
            aria-controls={id}
            onClick={() => setAberta(!aberta)}
            aria-label={(i.acao === "criar" ? t("Ver tudo de {nome}") : t("Antes e depois de {nome}")).replace("{nome}", () => nome)}
          >
            <CaretDown aria-hidden className={cn("transition-transform", aberta && "rotate-180")} />
          </Button>
        ) : null}
      </div>
      {aberta ? (
        <div id={id} className="space-y-3 pt-2 pb-3">
          <CamposDoItem item={i} />
        </div>
      ) : null}
    </li>
  );
}
