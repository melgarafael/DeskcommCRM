"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CheckboxField, RadioField } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { paradaDaProposta, useAplicar, useDecidir, useReverter } from "@/hooks/trabalhadores/acoes";
import { useProposta } from "@/hooks/trabalhadores/consultas";
import type { ClasseDeEfeito, Decisao } from "@/lib/trabalhadores/contratos";
import type {
  CampoDeProposta,
  DiferencaDaProposta,
  EfeitoDaProposta,
  PropostaDetalhe,
} from "@/lib/trabalhadores/respostas";
import { CaretDown } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { AbrirFeito } from "./feito";
import { custo, dataHora } from "./formatos";
import { Explicacao, Lote, ehLote } from "./LoteDaProposta";
import { MensagensDaSequencia } from "./MensagensDaSequencia";
import {
  Aviso,
  CascaDeDetalhe,
  Consulta,
  Dados,
  Lista,
  Secao,
  apagado,
  useFormato,
  useMotivo,
} from "./pecas";
import { Placar } from "./Ensaio";
import { PedirTeste, TestarNasConversas, usePodeTestar } from "./PedirTeste";
import {
  DECISAO,
  EFEITO,
  OPERACAO,
  ORIGEM_DA_PROPOSTA,
  SITUACAO_DO_ENSAIO,
  SITUACAO_DO_ITEM,
  situacaoNaTela,
  acaoConhecida,
  alvoConhecido,
  consequenciaConhecida,
} from "./rotulos";
import { CamposDoItem, Essencial, Lado, NomesDaProposta, camposAlemDoNome, nomeDoItem, useNomeDoCampo } from "./ValorDeProposta";
import { completarItem, type ItemNaTela } from "./vazios";

export function PropostaNaTela({ id }: { id: string }) {
  const { t } = useFormato();
  const consulta = useProposta(id);
  return (
    <CascaDeDetalhe voltar="/app/trabalhadores/aprovacoes" rotuloDeVoltar={t("Aprovações")}>
      <Consulta consulta={consulta}>{(p) => <Corpo atual={p} />}</Consulta>
    </CascaDeDetalhe>
  );
}

/** O que ainda pode entrar. Item que o servidor já deixou de fora aparece com o motivo, sem escolha. */
const pendentes = (p: PropostaDetalhe) => p.itens.filter((i) => i.situacao === "pendente");

/** O nome de cada etapa que a própria proposta cria: outro item a cita pela identificação, que ainda não é um id. */
const etapasDaProposta = (p: PropostaDetalhe): Record<string, string> =>
  Object.fromEntries(
    p.itens
      .flatMap((i) => [i.depois, ...(Array.isArray(i.depois?.etapas) ? i.depois.etapas : [])])
      .flatMap((e) =>
        e && typeof e === "object" && !Array.isArray(e) && typeof e.chave === "string" && typeof e.name === "string"
          ? [[e.chave, e.name]]
          : [],
      ),
  );

/** Tarefa com o texto apagado não recebe mais nada escrito, e sugestão não tem tarefa. */
const aceitaAjuste = (p: PropostaDetalhe) => p.tarefa_id !== null && !apagado(p.tarefa_titulo);

/** Sugestão que muda um agente sem dizer qual: a pessoa escolhe um só, e os outros vão como excluídos. */
const pedeUmAgente = (p: PropostaDetalhe) =>
  p.tarefa_id === null && p.operacao === "agente.alterar" && pendentes(p).length > 1;
const comecaFora = (p: PropostaDetalhe): ReadonlySet<string> =>
  new Set(pedeUmAgente(p) ? pendentes(p).map((i) => i.id) : []);

/**
 * A pessoa decide sobre o que LEU. A primeira versão que chegou fica presa na tela; se a consulta
 * periódica trouxer outra impressão, a decisão trava até a pessoa abrir a versão nova.
 */
function Corpo({ atual }: { atual: PropostaDetalhe }) {
  const { t, tag, fuso } = useFormato();
  const [vista, setVista] = useState(atual);
  const [excluidos, setExcluidos] = useState(() => comecaFora(atual));
  const [abertos, setAbertos] = useState<ReadonlySet<string>>(new Set());
  const mudou = atual.impressao !== vista.impressao;
  // Mesma impressão: só o andamento (situação, itens aplicados) acompanha o servidor.
  const lida = mudou ? vista : atual;
  const p = { ...lida, itens: lida.itens.map(completarItem) };
  const decidindo = p.situacao === "em_revisao";
  const umSo = pedeUmAgente(p);
  const escolhe = decidindo && p.posso_decidir && pendentes(p).length > 1;
  // Vários itens novos abrem resumidos; um só, ou mudança no que já existe, aparece inteiro.
  const novos = p.itens.filter((i) => i.acao === "criar" && camposAlemDoNome(i).length > 0).map((i) => i.id);
  const resumidos = novos.length > 1 ? novos : [];
  const todosAbertos = resumidos.every((id) => abertos.has(id));
  // Na proposta refeita, quem a pessoa já tinha tirado chega de fora.
  const jaFora = decidindo ? p.itens.filter((i) => i.situacao === "excluido").length : 0;
  const incluir = (id: string, sim: boolean) =>
    setExcluidos((antes) => {
      if (umSo) return new Set(pendentes(p).filter((x) => x.id !== id).map((x) => x.id));
      const nova = new Set(antes);
      if (sim) nova.delete(id);
      else nova.add(id);
      return nova;
    });
  return (
    <NomesDaProposta.Provider value={{ ...etapasDaProposta(p), ...p.nomes }}>
      <header className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="min-w-0 flex-1 basis-60 text-xl font-semibold [overflow-wrap:anywhere]">
            {p.titulo ?? t(OPERACAO[p.operacao])}
          </h1>
          <Badge variant={situacaoNaTela(p).tom}>{t(situacaoNaTela(p).rotulo)}</Badge>
        </div>
        <p className="text-sm text-text-muted">
          {[
            t(OPERACAO[p.operacao]),
            p.trabalhador?.nome ?? (p.tarefa_id === null && p.origem ? t(ORIGEM_DA_PROPOSTA[p.origem]) : null),
            dataHora(p.criada_em, tag, fuso),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {p.justificativa ? (
          <p className="max-w-3xl text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{p.justificativa}</p>
        ) : null}
      </header>

      {mudou ? (
        <div role="alert">
          <Aviso
            tom="atencao"
            titulo={t("A proposta mudou depois que você abriu.")}
            acao={
              <Button
                onClick={() => {
                  setVista(atual);
                  setExcluidos(comecaFora(atual));
                }}
              >
                {t("Ver a versão atual")}
              </Button>
            }
          >
            {t("O que está nesta tela é a versão anterior. Abra a atual antes de decidir.")}
          </Aviso>
        </div>
      ) : null}
      {p.substituida_por ? (
        <Aviso
          titulo={t("Esta proposta foi trocada por outra.")}
          acao={
            <Button asChild variant="outline">
              <Link href={`/app/trabalhadores/propostas/${p.substituida_por}`}>{t("Ver a nova")}</Link>
            </Button>
          }
        />
      ) : null}

      {p.teste_que_volta && decidindo ? (
        <Aviso titulo={p.teste_que_volta.momento === "esperando" ? t("O trabalhador espera o teste desta proposta.") : t("O trabalhador está lendo o resultado do teste.")}>
          {t("Você já pode decidir. Se ele preparar outra proposta no lugar desta, esta tela avisa.")}
        </Aviso>
      ) : null}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <Secao titulo={t("O que muda")}>
            {umSo && decidindo && p.posso_decidir ? (
              <p className="text-sm">{t("Escolha um agente para receber esta melhoria. Os outros continuam como estão.")}</p>
            ) : null}
            {jaFora > 0 ? (
              <p className="text-sm">
                {jaFora === 1
                  ? t("1 que você tinha deixado de fora continua de fora.")
                  : t("{n} que você tinha deixado de fora continuam de fora.").replace("{n}", jaFora.toLocaleString(tag))}
              </p>
            ) : null}
            {p.sequencia ? (
              <MensagensDaSequencia sequencia={p.sequencia} itens={p.itens.filter((i) => !excluidos.has(i.id))} decidindo={decidindo} />
            ) : null}
            {!umSo && ehLote(p.itens) ? (
              <Lote
                itens={p.itens}
                escolhe={escolhe}
                excluidos={excluidos}
                aoIncluir={incluir}
                aoMarcarTodos={(sim) => setExcluidos(new Set(sim ? [] : pendentes(p).map((i) => i.id)))}
              />
            ) : (
              <>
                {resumidos.length > 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 flex-1 basis-60 text-sm text-text-muted">
                      {decidindo
                        ? t("Os itens novos começam resumidos. A aprovação vale para tudo o que eles trazem, também o que está fechado.")
                        : t("Os itens novos começam resumidos.")}
                    </p>
                    <Button variant="outline" size="sm" onClick={() => setAbertos(new Set(todosAbertos ? [] : resumidos))}>
                      {todosAbertos ? t("Fechar todos") : t("Abrir todos")}
                    </Button>
                  </div>
                ) : null}
                <Lista>
                  {p.itens.map((i) => (
                    <Item
                      key={i.id}
                      item={i}
                      escolha={!escolhe || i.situacao !== "pendente" ? null : umSo ? "um" : "varios"}
                      incluido={!excluidos.has(i.id)}
                      aoIncluir={(sim) => incluir(i.id, sim)}
                      aberto={resumidos.includes(i.id) ? abertos.has(i.id) : null}
                      aoAbrir={(sim) =>
                        setAbertos((antes) => new Set(sim ? [...antes, i.id] : [...antes].filter((id) => id !== i.id)))
                      }
                    />
                  ))}
                </Lista>
              </>
            )}
          </Secao>
        </div>
        <aside className="min-w-0 space-y-6">
          <Secao titulo={t("Consequências")}>
            <Card className="space-y-4 p-5">
              {escolhe && pendentes(p).every((i) => excluidos.has(i.id)) && !umSo ? (
                <p className="text-sm">{t("Nenhum item marcado: nada vai mudar.")}</p>
              ) : (
                <Consequencias efeitos={umSo ? p.efeitos : efeitosDosMarcados(p, excluidos)} />
              )}
              <Dados
                itens={[
                  [t("Custo para preparar"), custo(p.custo_microdolares, t, tag)],
                  [t("Vale até"), p.valida_ate ? dataHora(p.valida_ate, tag, fuso) : t("Sem prazo")],
                  [t("Dá para desfazer"), p.reversivel ? t("Sim") : t("Não")],
                ]}
              />
              {p.tarefa_id ? (
                <Link
                  href={`/app/trabalhadores/tarefas/${p.tarefa_id}`}
                  className="block text-sm underline underline-offset-4"
                >
                  {t("Ver a tarefa que preparou isto")}
                </Link>
              ) : null}
            </Card>
          </Secao>
          <Teste proposta={p} />
          <div id="decisao" className="scroll-mt-20">
            <Decidir proposta={p} mudou={mudou} excluidos={excluidos} />
          </div>
          {p.decisoes.length > 0 ? (
            <Secao titulo={t("Histórico")}>
              <ul className="space-y-3 text-sm">
                {p.decisoes.map((d, i) => (
                  <li key={i}>
                    <p>
                      <span className="font-medium">
                        {d.por_mandato ? t("Aprovada pela regra da tarefa") : (d.autor?.nome ?? t("Pessoa que saiu da empresa"))}
                      </span>
                      {d.por_mandato ? null : ` · ${t(DECISAO[d.decisao])}`}
                    </p>
                    <p className="text-xs text-text-muted">
                      {dataHora(d.em, tag, fuso)}
                      {d.itens_excluidos > 0
                        ? ` · ${t("{n} deixados de fora").replace("{n}", d.itens_excluidos.toLocaleString(tag))}`
                        : null}
                    </p>
                    {d.comentario ? <p className="[overflow-wrap:anywhere]">{d.comentario}</p> : null}
                  </li>
                ))}
              </ul>
            </Secao>
          ) : null}
        </aside>
      </div>
    </NomesDaProposta.Provider>
  );
}

/** As consequências só do que entra. O total da proposta conta todos os itens, inclusive os que a pessoa desmarcou. */
function efeitosDosMarcados(p: Pick<PropostaDetalhe, "efeitos" | "itens">, excluidos: ReadonlySet<string>): EfeitoDaProposta[] {
  const fica = (i: PropostaDetalhe["itens"][number]) => i.situacao !== "excluido" && !excluidos.has(i.id);
  if (p.itens.every(fica)) return p.efeitos;
  const chave = (e: EfeitoDaProposta) => JSON.stringify([e.classe, e.descricao, e.origem_id ?? e.origem ?? null]);
  const deItem = new Set(p.itens.flatMap((i) => i.efeitos).map(chave));
  const total = new Map<string, EfeitoDaProposta>();
  // Na ordem do servidor. O que nenhum item declara vale para a proposta inteira e continua.
  for (const e of p.efeitos) total.set(chave(e), deItem.has(chave(e)) ? { ...e, quantidade: 0 } : e);
  const entram = p.itens.filter(fica).flatMap((i) => i.efeitos);
  for (const e of entram) {
    const { quantidade: soma } = total.get(chave(e)) ?? { quantidade: 0 };
    total.set(chave(e), { ...e, quantidade: soma === null || e.quantidade === null ? null : soma + e.quantidade });
  }
  const vivas = new Set(entram.map(chave));
  return [...total].filter(([c]) => !deItem.has(c) || vivas.has(c)).map(([, e]) => e);
}

const PEDE_ATENCAO: readonly ClasseDeEfeito[] = ["fala_com_cliente", "saida_futura", "sistema_externo", "desconhecido"];

function Consequencias({ efeitos }: { efeitos: EfeitoDaProposta[] }) {
  const { t, tag } = useFormato();
  if (efeitos.length === 0) {
    return <p className="text-sm">{t("Não fala com clientes nem dispara outras ações.")}</p>;
  }
  return (
    <ul className="space-y-3 text-sm">
      {efeitos.map((e, i) => (
        <li key={i} className="space-y-1">
          <Badge variant={PEDE_ATENCAO.includes(e.classe) ? "warning" : "neutral"}>{t(EFEITO[e.classe])}</Badge>
          <p className="[overflow-wrap:anywhere]">
            {t(consequenciaConhecida(e.descricao))}
            {e.origem ? ` (${e.origem})` : null}
          </p>
          <p className="text-xs text-text-muted">
            {e.quantidade === null
              ? t("Não dá para contar antes quantos serão.")
              : t("Quantidade: {n}").replace("{n}", e.quantidade.toLocaleString(tag))}
          </p>
        </li>
      ))}
    </ul>
  );
}

function Item({
  item: i,
  escolha,
  incluido,
  aoIncluir,
  aberto,
  aoAbrir,
}: {
  item: ItemNaTela;
  /** `um` = só um dos itens entra; `varios` = cada um entra ou fica de fora; `null` = não se escolhe. */
  escolha: "um" | "varios" | null;
  incluido: boolean;
  aoIncluir: (sim: boolean) => void;
  /** `null`: aparece inteiro, sem o que abrir. */
  aberto: boolean | null;
  aoAbrir: (sim: boolean) => void;
}) {
  const { t } = useFormato();
  const motivo = useMotivo();
  const id = useId();
  const acao = t(acaoConhecida(i.acao));
  const oQueE = `${acao} · ${t(alvoConhecido(i.alvo_tipo))}`;
  const doItem = nomeDoItem(i);
  const nome = doItem ?? oQueE;
  // O nome que veio da própria proposta não diz que tipo de coisa é.
  const legenda = i.alvo_rotulo && i.acao !== "criar" ? acao : doItem ? oQueE : null;
  const descricao =
    aberto === false ? (
      <>
        {legenda ? <span className="block">{legenda}</span> : null}
        <Essencial item={i} />
      </>
    ) : (
      (legenda ?? undefined)
    );
  return (
    <li className="space-y-3 px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        {escolha === "um" ? (
          <RadioField name="agente" label={nome} description={descricao} checked={incluido} onChange={() => aoIncluir(true)} />
        ) : escolha === "varios" ? (
          <CheckboxField
            label={nome}
            labelClassName="font-medium [overflow-wrap:anywhere]"
            description={descricao}
            checked={incluido}
            onChange={(e) => aoIncluir(e.target.checked)}
          />
        ) : (
          <div>
            <p className="font-medium [overflow-wrap:anywhere]">{nome}</p>
            {descricao ? <p className="text-xs text-text-muted">{descricao}</p> : null}
          </div>
        )}
        {i.situacao !== "pendente" ? (
          <Badge variant={i.situacao === "aplicado" ? "success" : i.situacao === "incerto" ? "warning" : "neutral"}>
            {t(SITUACAO_DO_ITEM[i.situacao])}
          </Badge>
        ) : null}
      </div>
      <Explicacao item={i} />
      {i.segura ? (
        <Aviso
          tom="atencao"
          titulo={motivo(i.segura.motivo)}
          acao={
            <Button asChild variant="outline">
              <Link href={`/app/trabalhadores/ensaios/${i.segura.ensaio_id}`}>{t("Abrir o teste")}</Link>
            </Button>
          }
        >
          {i.segura.motivo === "ensaio_caso_protegido_em_teste"
            ? t("Espere ele terminar para aprovar esta melhoria neste agente.")
            : t("Para esta melhoria entrar neste agente, um administrador precisa abrir o teste e liberar a pergunta, com o motivo.")}
        </Aviso>
      ) : null}
      {aberto === null ? (
        <AbrirFeito item={i} />
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            onClick={() => aoAbrir(!aberto)}
            variant="outline"
            size="sm"
            aria-expanded={aberto}
            aria-controls={id}
            aria-label={t("Ver tudo de {nome}").replace("{nome}", () => nome)}
          >
            {t("Ver tudo")}
            <CaretDown aria-hidden className={cn("transition-transform", aberto && "rotate-180")} />
          </Button>
          {/* No celular as consequências ficam depois da lista: aqui cada item já diz as dele. */}
          {[...new Set(i.efeitos.map((e) => e.classe))].map((c) => (
            <Badge key={c} variant={PEDE_ATENCAO.includes(c) ? "warning" : "neutral"}>
              {t(EFEITO[c])}
            </Badge>
          ))}
          <AbrirFeito item={i} />
        </div>
      )}
      {aberto !== false && camposAlemDoNome(i).length > 0 ? (
        <div id={id} className={incluido || !escolha ? "space-y-3" : "space-y-3 opacity-55"}>
          <CamposDoItem item={i} />
        </div>
      ) : null}
    </li>
  );
}

/** Impressão ou id: serve para o servidor comparar, não para uma pessoa ler. */
const ehCodigo = (v: CampoDeProposta) => typeof v === "string" && /^[0-9a-f-]{32,}$/i.test(v);

/** O que mudou entre a aprovação e a aplicação. Nada foi aplicado depois disso. */
function Parou({
  titulo,
  diferencas,
  nova,
  aceitaAjuste,
}: {
  titulo: string;
  diferencas: DiferencaDaProposta[];
  nova: string | null;
  aceitaAjuste: boolean;
}) {
  const { t, tag } = useFormato();
  const motivo = useMotivo();
  const nomeDoCampo = useNomeDoCampo();
  const quanto = (v: CampoDeProposta) => (typeof v === "number" ? v.toLocaleString(tag) : t("não dá para contar"));
  return (
    <div role="alert">
      <Aviso
        tom="atencao"
        titulo={titulo}
        acao={
          nova ? (
            <Button asChild>
              <Link href={`/app/trabalhadores/propostas/${nova}`}>{t("Ver a proposta atualizada")}</Link>
            </Button>
          ) : null
        }
      >
        {diferencas.length > 0 ? (
          <ul className="space-y-3">
            {diferencas.map((d, i) => (
              <li key={i} className="space-y-1">
                {d.onde === "efeitos" ? (
                  <>
                    <p className="text-text">{t(consequenciaConhecida(d.codigo))}</p>
                    <p>
                      {t("Antes: {a}. Agora: {b}.")
                        .replace("{a}", d.antes === null ? t("não acontecia") : quanto(d.antes))
                        .replace("{b}", quanto(d.depois))}
                    </p>
                  </>
                ) : ["itens", "base", "conteudo"].includes(d.onde) ? (
                  <>
                    <p className="text-text">{t("Mudou: {campo}").replace("{campo}", nomeDoCampo(d.codigo))}</p>
                    {ehCodigo(d.antes) || ehCodigo(d.depois) || (d.antes === null && d.depois === null) ? null : (
                      <div className="grid gap-2 sm:grid-cols-2">
                        <Lado rotulo={t("Antes")} campo={d.codigo} valor={d.antes} />
                        <Lado rotulo={t("Agora")} campo={d.codigo} valor={d.depois} />
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-text">{motivo(d.codigo)}</p>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {nova ? null : (
          <p>
            {aceitaAjuste
              ? t("Não foi possível preparar outra proposta sozinho. Peça uma nova na tarefa.")
              : t("Não foi possível preparar outra proposta sozinho. Crie uma tarefa nova.")}
          </p>
        )}
      </Aviso>
    </div>
  );
}

function Teste({ proposta: p }: { proposta: PropostaDetalhe }) {
  const { t, tag } = useFormato();
  const pode = usePodeTestar();
  const testavel = (p.operacao === "agente.alterar" || p.operacao === "agente.reverter") && p.situacao === "em_revisao" && p.tarefa_id !== null;
  if (!testavel && !p.ensaio_id) return null;
  const quantas = (n: number, uma: string, varias: string) => (n === 1 ? uma : varias).replace("{n}", n.toLocaleString(tag));
  const ultimo = p.ultimo_teste;
  const comoSoltar = t(
    "Esta mudança só pode ser aprovada depois que uma pessoa testar esta proposta e a pergunta não piorar, ou que um administrador liberar a pergunta, com o motivo.",
  );
  return (
    <Secao titulo={t("Teste")}>
      <Card className="space-y-4 p-5 text-sm">
        {p.em_teste ? (
          <Aviso
            tom="atencao"
            titulo={t("Há um teste em andamento com uma pergunta que não pode piorar.")}
            acao={
              <Button asChild variant="outline">
                <Link href={`/app/trabalhadores/ensaios/${p.em_teste}`}>{t("Acompanhar o teste")}</Link>
              </Button>
            }
          >
            {t("Espere ele terminar para aprovar. Se ele parar no meio, em até uma hora você pode pedir outro.")}
          </Aviso>
        ) : null}
        {p.piorou ? (
          <Aviso
            tom="atencao"
            titulo={quantas(p.piorou.perguntas, t("Uma pergunta que não pode piorar piorou no teste."), t("{n} perguntas que não podem piorar pioraram no teste."))}
            acao={
              <Button asChild variant="outline">
                <Link href={`/app/trabalhadores/ensaios/${p.piorou.ensaio_id}`}>{t("Ver o que piorou")}</Link>
              </Button>
            }
          >
            {comoSoltar}
          </Aviso>
        ) : null}
        {p.sem_resposta ? (
          <Aviso
            tom="atencao"
            titulo={quantas(p.sem_resposta.perguntas, t("Uma pergunta que não pode piorar ficou sem comparação no teste."), t("{n} perguntas que não podem piorar ficaram sem comparação no teste."))}
            acao={
              <Button asChild variant="outline">
                <Link href={`/app/trabalhadores/ensaios/${p.sem_resposta.ensaio_id}`}>{t("Ver o que faltou")}</Link>
              </Button>
            }
          >
            {p.piorou ? null : comoSoltar}
          </Aviso>
        ) : null}
        {p.ja_piorou ? (
          <p>
            {quantas(p.ja_piorou.perguntas, t("Uma pergunta que não pode piorar já piorou em outro teste deste agente."), t("{n} perguntas que não podem piorar já pioraram em outros testes deste agente."))}{" "}
            <Link href={`/app/trabalhadores/ensaios/${p.ja_piorou.ensaio_id}`} className="underline underline-offset-4">
              {t("Ver esse teste")}
            </Link>
          </p>
        ) : null}
        {ultimo ? (
          <div className="space-y-1">
            <p className="font-medium">{`${t("Último teste desta proposta")}: ${t(SITUACAO_DO_ENSAIO[ultimo.situacao])}`}</p>
            {ultimo.placar ? <Placar placar={ultimo.placar} /> : null}
            {ultimo.por_pessoa ? null : (
              <p className="text-text-muted">{t("Quem pediu foi um trabalhador: o resultado informa, mas não libera pergunta que não pode piorar.")}</p>
            )}
          </div>
        ) : null}
        {p.ensaio_id ? (
          <Button asChild variant="outline" className="w-full">
            <Link href={`/app/trabalhadores/ensaios/${p.ensaio_id}`}>{t("Ver o teste lado a lado")}</Link>
          </Button>
        ) : (
          <p className="font-medium">{t("Esta mudança ainda não foi testada.")}</p>
        )}
        {testavel ? (
          <>
            <TestarNasConversas propostaId={p.id} conversas={p.conversas_do_achado ?? []} />
            {pode ? (
              <>
                <p className="text-text-muted">
                  {t("O teste compara as respostas de hoje com as novas. Gasta crédito de IA e não fala com ninguém.")}{" "}
                  {t("Ele mostra o que acontece nas perguntas usadas, e não garante todas as conversas.")}
                </p>
                <PedirTeste propostaId={p.id} jaTestada={p.ensaio_id !== null} />
              </>
            ) : (
              <p className="text-text-muted">{t("Um administrador pode testar antes de aprovar.")}</p>
            )}
          </>
        ) : null}
      </Card>
    </Secao>
  );
}

function Decidir({
  proposta: p,
  mudou,
  excluidos,
}: {
  proposta: PropostaDetalhe;
  mudou: boolean;
  excluidos: ReadonlySet<string>;
}) {
  const { t, tag } = useFormato();
  const decidir = useDecidir(p.id);
  const aplicar = useAplicar(p.id);
  const reverter = useReverter(p.id);
  const [comentario, setComentario] = useState("");
  const [desfazendo, setDesfazendo] = useState(false);
  const [agora] = useState(() => Date.now());
  const ocupada = decidir.isPending || aplicar.isPending || reverter.isPending;
  const vencida = p.valida_ate !== null && new Date(p.valida_ate).getTime() < agora;
  const desconhecido = p.efeitos.some((e) => e.classe === "desconhecido");
  const total = pendentes(p).length;
  const incluidos = total - excluidos.size;
  const parada = paradaDaProposta(aplicar.error);

  function mandar(decisao: Decisao) {
    decidir.mutate(
      {
        impressao: p.impressao,
        decisao,
        excluidos: decisao === "aprovar" ? [...excluidos] : [],
        ...(comentario.trim() ? { comentario: comentario.trim() } : {}),
      },
      {
        onSuccess: (r) => {
          setComentario("");
          // A sugestão já entra na própria decisão; só proposta de tarefa tem o segundo passo.
          if (r.situacao === "aprovada") aplicar.mutate();
          else if (r.situacao === "aplicada") toast.success(t("Mudança aplicada."));
          else toast.success(t("Decisão registrada."));
        },
      },
    );
  }

  if (parada) {
    return <Parou titulo={t(aplicar.error?.message ?? "")} diferencas={parada.diferencas} nova={parada.nova_proposta_id} aceitaAjuste={aceitaAjuste(p)} />;
  }

  if (p.situacao === "em_revisao") {
    if (!p.posso_decidir) {
      return (
        <Aviso titulo={t("Só um administrador pode decidir sobre esta mudança.")}>
          {t("Peça a quem administra a empresa para abrir esta página.")}
        </Aviso>
      );
    }
    if (vencida) {
      return (
        <Aviso
          tom="atencao"
          titulo={t("O prazo para decidir acabou.")}
          acao={
            aceitaAjuste(p) ? (
              <Button asChild variant="outline">
                <Link href={`/app/trabalhadores/tarefas/${p.tarefa_id}`}>{t("Pedir uma nova na tarefa")}</Link>
              </Button>
            ) : null
          }
        />
      );
    }
    return (
      <Secao titulo={t("Sua decisão")}>
        <Card className="space-y-4 p-5">
          {desconhecido ? (
            <Aviso tom="atencao" titulo={t("Não sabemos tudo o que esta mudança provoca, então ela não pode ser aplicada.")}>
              {aceitaAjuste(p) ? t("Peça um ajuste ou rejeite.") : t("Rejeite para tirar da lista.")}
            </Aviso>
          ) : null}
          <Field
            label={t("Comentário")}
            description={aceitaAjuste(p) ? t("Para pedir ajuste, escreva o que mudar.") : undefined}
          >
            <Textarea rows={2} maxLength={2000} value={comentario} onChange={(e) => setComentario(e.target.value)} />
          </Field>
          <div className="flex flex-col gap-2">
            <Button
              disabled={ocupada || mudou || desconhecido || incluidos === 0}
              onClick={() => mandar("aprovar")}
            >
              {excluidos.size > 0 && !pedeUmAgente(p)
                ? t("Aprovar e aplicar {a} de {b}")
                    .replace("{a}", incluidos.toLocaleString(tag))
                    .replace("{b}", total.toLocaleString(tag))
                : t("Aprovar e aplicar")}
            </Button>
            {aceitaAjuste(p) ? (
              <Button
                variant="outline"
                disabled={ocupada || mudou || !comentario.trim()}
                onClick={() => mandar("pedir_ajuste")}
              >
                {t("Pedir ajuste")}
              </Button>
            ) : null}
            <Button variant="ghost" disabled={ocupada || mudou} onClick={() => mandar("rejeitar")}>
              {t("Rejeitar")}
            </Button>
          </div>
          {incluidos === 0 ? <p className="text-xs text-text-muted">{pedeUmAgente(p) ? t("Escolha um agente para aprovar.") : t("Marque pelo menos uma mudança para aprovar.")}</p> : null}
        </Card>
      </Secao>
    );
  }

  if (p.situacao === "aprovada" && p.posso_decidir) {
    return (
      <Aviso
        titulo={t("Aprovada. Falta aplicar.")}
        acao={
          <Button disabled={ocupada} onClick={() => aplicar.mutate()}>
            {t("Aplicar agora")}
          </Button>
        }
      />
    );
  }

  const aplicada = p.situacao === "aplicada" || p.situacao === "aplicada_em_parte";
  if (!aplicada || !p.itens.some((i) => i.situacao === "aplicado") || !p.reversivel || !p.posso_decidir) return null;
  return (
    <>
      <Button variant="outline" className="w-full" disabled={ocupada} onClick={() => setDesfazendo(true)}>
        {t("Desfazer")}
      </Button>
      <AlertDialog open={desfazendo} onOpenChange={setDesfazendo}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("Desfazer “{nome}”?").replace("{nome}", p.titulo ?? t(OPERACAO[p.operacao]))}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "O que foi aplicado volta a ser como era antes. O que alguém mudou depois continua aplicado, para não apagar a mudança mais nova.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Voltar")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => reverter.mutate()}>{t("Desfazer a mudança")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
