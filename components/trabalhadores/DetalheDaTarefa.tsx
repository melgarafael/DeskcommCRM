"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useComentar, useMudarTarefa, useVirarRotina } from "@/hooks/trabalhadores/acoes";
import { useEquipe, useTarefaAoVivo } from "@/hooks/trabalhadores/consultas";
import type {
  ComentarioDaTarefa,
  ConversaDoAssistente,
  EntregaDaTarefa,
  EventoDaTarefa,
  Gatilho,
  TarefaDetalhe,
} from "@/lib/trabalhadores/respostas";

import { Contribuicao } from "./Contribuicao";
import { contagemDoEvento, custo, dataHora, duracao, numero, periodo } from "./formatos";
import { CamposDoGatilho, gatilhoInicial, gatilhoPronto } from "./CamposDoGatilho";
import { useContaDoTrabalhador } from "./contas";
import {
  Aviso,
  AvisoDeTextoApagado,
  CascaDeDetalhe,
  Consulta,
  Dados,
  Detalhes,
  Lista,
  Secao,
  SeloDaTarefa,
  useFormato,
  useMotivo,
  apagado,
  useTitulo,
} from "./pecas";
import {
  AUTONOMIA,
  ENTREGA,
  EVENTO,
  MODO,
  OPERACAO,
  ORIGEM,
  PRIORIDADE,
  PROGRAMA,
  SITUACAO_DO_ACHADO,
  TIPO_DE_TAREFA,
  situacaoNaTela,
  VINCULO,
  FALTA_PARA_COMECAR,
  esperaConhecida,
  oQueFazer,
} from "./rotulos";
import { ConfirmarCancelamento, LinhasDeTarefa } from "./Tarefas";

export function DetalheDaTarefa({ id }: { id: string }) {
  const { t } = useFormato();
  const { tarefa, eventos } = useTarefaAoVivo(id);
  return (
    <CascaDeDetalhe voltar="/app/trabalhadores/tarefas" rotuloDeVoltar={t("Tarefas")}>
      <Consulta consulta={tarefa}>
        {(x) => (
          <>
            <Cabecalho tarefa={x} />
            {apagado(x.pedido) ? <AvisoDeTextoApagado /> : null}
            <OQueFaltaDeVoce tarefa={x} />
            {x.tipo === "contribuir" && !apagado(x.pedido) ? <Contribuicao tarefa={x} /> : null}
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
              <div className="min-w-0 space-y-6">
                {x.resumo_final ? (
                  <Secao titulo={t("Resumo")}>
                    <Card className="p-5 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{x.resumo_final}</Card>
                  </Secao>
                ) : null}
                <Entregas entregas={x.entregas} />
                <Propostas tarefa={x} />
                <Secao titulo={t("Passo a passo")}>
                  <Consulta
                    consulta={eventos}
                    estaVazio={(e) => e.eventos.length === 0}
                    vazio={
                      <p className="text-sm text-text-muted">
                        {x.tipo === "contribuir"
                          ? t("Nada aconteceu ainda. O resultado que você trouxer aparece aqui.")
                          : t("Nada aconteceu ainda. Cada passo aparece aqui quando a tarefa começar.")}
                      </p>
                    }
                  >
                    {(e) => <LinhaDoTempo eventos={e.eventos} />}
                  </Consulta>
                </Secao>
                <Conversa tarefa={x} />
              </div>
              <aside className="min-w-0 space-y-6">
                <Pedido tarefa={x} />
                <Ligadas tarefa={x} />
                {x.tipo === "contribuir" ? null : <Consumo tarefa={x} />}
              </aside>
            </div>
          </>
        )}
      </Consulta>
    </CascaDeDetalhe>
  );
}

function Cabecalho({ tarefa: x }: { tarefa: TarefaDetalhe }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  const mudar = useMudarTarefa();
  const [cancelando, setCancelando] = useState(false);
  const [virando, setVirando] = useState(false);
  const pode = (a: TarefaDetalhe["acoes_permitidas"][number]) => x.acoes_permitidas.includes(a);
  return (
    <header className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="min-w-0 flex-1 basis-60 text-xl font-semibold [overflow-wrap:anywhere]">{titulo(x.titulo)}</h1>
        <div className="flex flex-wrap gap-2">
          {pode("pausar") && x.tipo !== "contribuir" && (
            <Button variant="outline" disabled={mudar.isPending} onClick={() => mudar.mutate({ id: x.id, acao: "pausar" })}>
              {t("Pausar")}
            </Button>
          )}
          {pode("retomar") && (
            <Button disabled={mudar.isPending} onClick={() => mudar.mutate({ id: x.id, acao: "retomar" })}>
              {x.situacao === "falhou" ? t("Tentar de novo") : t("Retomar")}
            </Button>
          )}
          {x.tipo !== "contribuir" && !apagado(x.pedido) ? (
            <Button variant="outline" onClick={() => setVirando(true)}>
              {t("Virar rotina")}
            </Button>
          ) : null}
          {pode("cancelar") && (
            <Button variant="outline" disabled={mudar.isPending} onClick={() => setCancelando(true)}>
              {t("Cancelar tarefa")}
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm text-text-muted" aria-live="polite">
        <SeloDaTarefa tarefa={x} />
        <span>
          {[
            x.trabalhador?.nome ?? (x.tipo === "contribuir" ? null : t("A equipe decide quem faz")),
            t(ORIGEM[x.origem]),
            x.autor?.nome,
            dataHora(x.criada_em, tag, fuso),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      {pode("atribuir") && x.tipo !== "contribuir" ? <Atribuir tarefa={x} /> : null}
      <ConfirmarCancelamento
        aberto={cancelando}
        aoMudar={setCancelando}
        titulo={titulo(x.titulo)}
        aoConfirmar={() => mudar.mutate({ id: x.id, acao: "cancelar" })}
      />
      {virando ? <VirarRotina tarefa={x} aoFechar={() => setVirando(false)} /> : null}
    </header>
  );
}

function Atribuir({ tarefa }: { tarefa: TarefaDetalhe }) {
  const { t } = useFormato();
  const equipe = useEquipe();
  const conta = useContaDoTrabalhador();
  const mudar = useMudarTarefa();
  const outros = (equipe.data ?? []).filter((e) => e.ativo && !e.arquivado_em);
  if (outros.length === 0) return null;
  return (
    <div className="flex max-w-xs items-center gap-2">
      <NativeSelect
        aria-label={t("Passar para outro trabalhador")}
        value={tarefa.trabalhador?.id ?? ""}
        disabled={mudar.isPending}
        onChange={(e) => {
          if (e.target.value) mudar.mutate({ id: tarefa.id, acao: "atribuir", trabalhador_id: e.target.value });
        }}
      >
        <option value="">{t("A equipe decide")}</option>
        {outros.map((e) => (
          <option key={e.id} value={e.id} disabled={conta.deOutraPessoa(e)}>
            {conta.rotulo(e)}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

function OQueFaltaDeVoce({ tarefa: x }: { tarefa: TarefaDetalhe }) {
  const { t, tag, fuso } = useFormato();
  const motivo = useMotivo();
  const titulo = useTitulo();
  // Com o texto apagado, o servidor não aceita mais resposta: a pergunta fica só na conversa.
  const perguntas = apagado(x.pedido) ? [] : x.comentarios.filter((c) => c.tipo === "pergunta" && c.aberta);
  const semConfirmacao = x.propostas.filter((p) => p.sem_confirmacao);
  const travadas = x.dependencias.filter((d) => d.situacao !== "concluida");
  // Configurar trabalhadores é página de administrador: para os outros, o caminho é pedir.
  const administra = useAuth().activeOrg?.role === "admin";
  const naConfiguracao = x.falta
    ? x.falta === "programa_parado" || x.falta === "sem_conta"
    : x.motivo === "limite_do_dia" || x.motivo === "limite_do_mes";
  const causa = x.motivo === "erro_do_programa" ? x.execucoes.at(-1)?.causa : null;
  const falha = causa?.codigo ?? x.motivo;
  // Só quando a frase não basta para resolver. Nos outros motivos, ela já diz o que fazer.
  const comCodigo = x.motivo === "erro_do_programa" || x.motivo === "sem_entrega";
  const oQueHouve = (
    <>
      <p>{`${motivo(falha)} ${t(oQueFazer(falha))}`}</p>
      {comCodigo ? (
        <p className="mt-2 text-xs [overflow-wrap:anywhere]">
          {t("Código para o suporte: {codigo}").replace("{codigo}", [falha, causa?.numero].filter((p) => p != null).join("-"))}
        </p>
      ) : null}
    </>
  );
  return (
    <>
      {perguntas.map((p) => (
        <Pergunta key={p.id} tarefa={x} pergunta={p} />
      ))}
      {semConfirmacao.length > 0 ? (
        <Aviso tom="atencao" titulo={t("Mudança sem confirmação")}>
          <p>{t("O sistema não conseguiu confirmar se ela entrou ou se foi desfeita. Abra a proposta e confira antes de repetir.")}</p>
          <ul>
            {semConfirmacao.map((p) => (
              <li key={p.id}>
                <Link className="underline underline-offset-4" href={`/app/trabalhadores/propostas/${p.id}`}>
                  {p.titulo ?? t(OPERACAO[p.operacao])}
                </Link>
              </li>
            ))}
          </ul>
        </Aviso>
      ) : null}
      {x.situacao === "na_fila" && (x.falta || x.motivo) && x.tipo !== "contribuir" ? (
        <Aviso
          titulo={x.falta_ate ? t("Esperando a conta.") : t("Ainda não começou.")}
          acao={
            x.falta === "trabalhador_pausado" ? (
              <Button asChild variant="outline">
                <Link href="/app/trabalhadores/equipe">{t("Ver o que fazer")}</Link>
              </Button>
            ) : naConfiguracao && administra ? (
              <Button asChild variant="outline">
                <Link href="/app/settings/trabalhadores">{x.falta ? t("Ver o que fazer") : t("Ver os limites")}</Link>
              </Button>
            ) : null
          }
        >
          {x.falta_ate
            ? t("O limite de uso da conta foi atingido. A tarefa espera até {data} e continua sozinha.").replace("{data}", dataHora(x.falta_ate, tag, fuso))
            : x.falta ? `${t(FALTA_PARA_COMECAR[x.falta])}.` : x.motivo === "conta_de_outra_pessoa" ? <EsperaPelaConta tarefa={x} /> : t(esperaConhecida(x.motivo))}
          {naConfiguracao && !administra ? <p>{t("Só um administrador muda isso. Peça a quem administra a empresa.")}</p> : null}
        </Aviso>
      ) : null}
      {x.teste ? (
        <Aviso
          titulo={x.teste.momento === "esperando" ? t("Esperando o teste terminar.") : t("O teste terminou, e o trabalhador voltou.")}
          acao={
            <Button asChild variant="outline">
              <Link href={`/app/trabalhadores/ensaios/${x.teste.ensaio_id}`}>{x.teste.momento === "esperando" ? t("Acompanhar o teste") : t("Ver o teste")}</Link>
            </Button>
          }
        >
          {x.teste.momento === "esperando"
            ? t("O trabalhador pediu um teste e continua sozinho quando o resultado sair.")
            : x.teste.situacao === "concluido"
              ? t("Ele vai ler o resultado e dizer o que fazer com a mudança.")
              : t("O teste parou antes de comparar as respostas. Ele não diz se a mudança é boa, e o trabalhador vai contar o que faltou.")}
        </Aviso>
      ) : null}
      {x.situacao === "pausada" && x.motivo ? (
        <Aviso tom="atencao" titulo={t("A tarefa foi pausada pelo sistema.")}>
          {`${motivo(x.motivo)} ${t("Toque em “Retomar” quando quiser continuar.")}`}
        </Aviso>
      ) : null}
      {x.situacao === "falhou" && !apagado(x.pedido) ? (
        <Aviso tom="erro" titulo={t("A tarefa não foi concluída.")}>
          {oQueHouve}
        </Aviso>
      ) : null}
      {x.situacao === "cancelada" && x.motivo && !apagado(x.pedido) ? (
        <Aviso titulo={t("A tarefa foi cancelada.")}>{`${motivo(x.motivo)} ${t(oQueFazer(x.motivo))}`}</Aviso>
      ) : null}
      {x.situacao === "bloqueada" ? (
        <Aviso tom="atencao" titulo={t("Bloqueada: espera outra tarefa terminar.")}>
          {x.motivo ? oQueHouve : null}
          <ul>
            {travadas.map((d) => (
              <li key={d.id}>
                <Link className="underline underline-offset-4" href={`/app/trabalhadores/tarefas/${d.id}`}>
                  {titulo(d.titulo)}
                </Link>
              </li>
            ))}
          </ul>
        </Aviso>
      ) : null}
    </>
  );
}

/** Quem pode pedir é uma pessoa só: a tela diz o nome dela. */
function EsperaPelaConta({ tarefa }: { tarefa: TarefaDetalhe }) {
  const { t } = useFormato();
  const conta = useContaDoTrabalhador();
  const quem = (useEquipe().data ?? []).find((e) => e.id === tarefa.trabalhador?.id);
  if (!quem || !conta.deOutraPessoa(quem)) return <>{t(esperaConhecida("conta_de_outra_pessoa"))}</>;
  return <>{`${conta.porQueNao(quem)} ${t("Ela começa quando você passar a tarefa para outro trabalhador.")}`}</>;
}

function Pergunta({ tarefa, pergunta }: { tarefa: TarefaDetalhe; pergunta: ComentarioDaTarefa }) {
  const { t } = useFormato();
  const titulo = useTitulo();
  const comentar = useComentar(tarefa.id);
  const [texto, setTexto] = useState("");
  return (
    <Aviso tom="atencao" titulo={t("O trabalhador perguntou e está esperando você")}>
      <p className="whitespace-pre-wrap text-text [overflow-wrap:anywhere]">
        {titulo(pergunta.texto)}
      </p>
      <form
        className="mt-3 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!texto.trim()) return;
          comentar.mutate(
            { tipo: "resposta", texto: texto.trim(), responde_a: pergunta.id },
            { onSuccess: () => setTexto("") },
          );
        }}
      >
        <Field label={t("Sua resposta")}>
          <Textarea rows={2} maxLength={4000} value={texto} onChange={(e) => setTexto(e.target.value)} />
        </Field>
        <Button type="submit" disabled={comentar.isPending || !texto.trim()}>
          {t("Responder e continuar")}
        </Button>
      </form>
    </Aviso>
  );
}

const DESTINO: Record<Exclude<EntregaDaTarefa["tipo"], "texto" | "contribuicao">, string> = {
  analise: "/app/trabalhadores/analises/",
  proposta: "/app/trabalhadores/propostas/",
  ensaio: "/app/trabalhadores/ensaios/",
  avaliacao: "/app/trabalhadores/resultados?tarefa=",
};

export function enderecoDaEntrega(e: Pick<EntregaDaTarefa, "tipo" | "ref_id" | "tarefa_id">): string {
  if (e.tipo === "texto" || e.tipo === "contribuicao" || !e.ref_id) return `/app/trabalhadores/tarefas/${e.tarefa_id}`;
  return `${DESTINO[e.tipo]}${e.tipo === "avaliacao" ? e.tarefa_id : e.ref_id}`;
}

function Entregas({ entregas }: { entregas: EntregaDaTarefa[] }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  if (entregas.length === 0) return null;
  return (
    <Secao titulo={t("Entregas")}>
      <Lista>
        {entregas.map((e) => (
          <li key={e.id} className="space-y-2 px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium [overflow-wrap:anywhere]">{titulo(e.titulo)}</p>
              <Badge variant="neutral">{t(ENTREGA[e.tipo])}</Badge>
            </div>
            {e.resumo ? <p className="text-sm text-text-muted [overflow-wrap:anywhere]">{e.resumo}</p> : null}
            {e.texto ? (
              <Detalhes titulo={t("Ler o texto")}>
                <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{e.texto}</p>
              </Detalhes>
            ) : null}
            <div className="flex flex-wrap items-center gap-3">
              {e.ref_id ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={enderecoDaEntrega(e)}>{t("Abrir")}</Link>
                </Button>
              ) : null}
              <span className="text-xs text-text-muted">{dataHora(e.criada_em, tag, fuso)}</span>
            </div>
          </li>
        ))}
      </Lista>
    </Secao>
  );
}

function Propostas({ tarefa }: { tarefa: TarefaDetalhe }) {
  const { t } = useFormato();
  if (tarefa.propostas.length === 0) return null;
  return (
    <Secao titulo={t("Propostas")}>
      <Lista>
        {tarefa.propostas.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <Link href={`/app/trabalhadores/propostas/${p.id}`} className="min-w-0 flex-1 font-medium hover:underline">
              {p.titulo ?? t(OPERACAO[p.operacao])}
            </Link>
            <Badge variant={situacaoNaTela(p).tom}>{t(situacaoNaTela(p).rotulo)}</Badge>
          </li>
        ))}
      </Lista>
    </Secao>
  );
}

/** Passos com número que ainda podem virar uma linha: conversas recebidas somam, e o total de lidas é sempre o último. */
function juntarContagem(antes: EventoDaTarefa, e: EventoDaTarefa): EventoDaTarefa["dados"] | null {
  if (e.tipo === "lote_lido") return e.dados;
  const [a, b] = [antes.dados.conversas, e.dados.conversas];
  if (e.tipo === "lote_entregue" && typeof a === "number" && typeof b === "number") return { ...e.dados, conversas: a + b };
  return contagemDoEvento(antes, String, "pt-BR") || contagemDoEvento(e, String, "pt-BR") ? null : antes.dados;
}

/** Passos iguais em sequência viram uma linha só: "Consultou o sistema (12 vezes)". */
export function agruparEventos(eventos: EventoDaTarefa[]): (EventoDaTarefa & { vezes: number })[] {
  const saida: (EventoDaTarefa & { vezes: number })[] = [];
  for (const e of eventos) {
    const ultimo = saida.at(-1);
    const dados = ultimo && ultimo.tipo === e.tipo ? juntarContagem(ultimo, e) : null;
    if (
      ultimo &&
      ultimo.tipo === e.tipo &&
      ultimo.ator === e.ator &&
      ultimo.ator_nome === e.ator_nome &&
      ultimo.execucao_id === e.execucao_id &&
      ultimo.dados.motivo === e.dados.motivo &&
      dados
    ) {
      ultimo.dados = dados;
      ultimo.vezes += 1;
      ultimo.em = e.em;
      ultimo.seq = e.seq;
    } else saida.push({ ...e, vezes: 1 });
  }
  return saida;
}

function LinhaDoTempo({ eventos }: { eventos: EventoDaTarefa[] }) {
  const { t, tag, fuso } = useFormato();
  const motivo = useMotivo();
  return (
    <Card className="p-5">
      <ol className="space-y-4">
        {agruparEventos(eventos).map((e) => (
          <li key={e.seq} className="grid gap-x-4 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
            <time dateTime={e.em} className="text-xs text-text-muted sm:pt-0.5">
              {dataHora(e.em, tag, fuso)}
            </time>
            <div>
              <p>
                {/* O item fecha como recusado, mas a mudança pode estar valendo. */}
                {t(EVENTO[e.tipo === "item_recusado" && e.dados.motivo === "nao_da_para_saber" ? "item_incerto" : e.tipo])}
                {e.vezes > 1 ? (
                  <span className="text-text-muted"> {t("({n} vezes)").replace("{n}", e.vezes.toLocaleString(tag))}</span>
                ) : null}
              </p>
              {contagemDoEvento(e, t, tag) ? <p className="text-xs text-text-muted">{contagemDoEvento(e, t, tag)}</p> : null}
              {typeof e.dados.motivo === "string" ? (
                <p className="text-xs text-text-muted">{motivo(e.dados.motivo)}</p>
              ) : null}
              <p className="text-xs text-text-muted">{e.ator === "servidor" ? t("Sistema") : e.ator_nome}</p>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Conversa({ tarefa }: { tarefa: TarefaDetalhe }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  const comentar = useComentar(tarefa.id);
  const [texto, setTexto] = useState("");
  const [tipo, setTipo] = useState<"comentario" | "pedido_de_ajuste">("comentario");
  function enviar(e: FormEvent) {
    e.preventDefault();
    if (!texto.trim()) return;
    comentar.mutate({ tipo, texto: texto.trim() }, { onSuccess: () => setTexto("") });
  }
  return (
    <Secao titulo={t("Comentários")}>
      <Card className="space-y-5 p-5">
        {tarefa.comentarios.length === 0 ? (
          <p className="text-sm text-text-muted">{t("Nenhum comentário ainda.")}</p>
        ) : (
          <ul className="space-y-4">
            {tarefa.comentarios.map((c) => (
              <li key={c.id} className="space-y-1 text-sm">
                <p className="text-xs text-text-muted">
                  <span className="font-medium text-text">
                    {c.autor?.nome ?? c.trabalhador?.nome ?? t("Pessoa que saiu da empresa")}
                  </span>
                  {c.tipo === "pergunta" ? ` · ${t("Pergunta")}` : null}
                  {c.tipo === "resposta" ? ` · ${t("Resposta")}` : null}
                  {c.tipo === "pedido_de_ajuste" ? ` · ${t("Pedido de ajuste")}` : null}
                  {` · ${dataHora(c.criado_em, tag, fuso)}`}
                </p>
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {titulo(c.texto)}
                </p>
              </li>
            ))}
          </ul>
        )}
        {apagado(tarefa.pedido) ? null : (
          <form onSubmit={enviar} className="space-y-3 border-t border-border pt-4">
            <Field label={t("Escrever")}>
              <Textarea rows={3} maxLength={4000} value={texto} onChange={(e) => setTexto(e.target.value)} />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              {tarefa.tipo === "contribuir" ? null : (
                <NativeSelect
                  className="w-auto"
                  aria-label={t("O que fazer com o texto")}
                  value={tipo}
                  onChange={(e) => setTipo(e.target.value as typeof tipo)}
                >
                  <option value="comentario">{t("Só comentar")}</option>
                  <option value="pedido_de_ajuste">{t("Pedir ajuste: a equipe volta ao trabalho")}</option>
                </NativeSelect>
              )}
              <Button type="submit" disabled={comentar.isPending || !texto.trim()}>
                {t("Enviar")}
              </Button>
            </div>
          </form>
        )}
      </Card>
    </Secao>
  );
}

function Pedido({ tarefa: x }: { tarefa: TarefaDetalhe }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  const itens: [string, string][] = [
    [t("O que pode fazer"), t(TIPO_DE_TAREFA[x.tipo])],
    [t("Prioridade"), t(PRIORIDADE[x.prioridade])],
  ];
  if (x.tipo !== "contribuir") itens.splice(1, 0, [t("Autonomia"), t(AUTONOMIA[x.autonomia])]);
  if (x.de && x.ate) itens.push([t("Período"), periodo(x.de, x.ate, tag, fuso)]);
  if (x.modo_de_leitura) itens.push([t("Leitura"), t(MODO[x.modo_de_leitura])]);
  if (x.canal) itens.push([t("Só do canal"), x.canal.nome ?? t("não está mais disponível")]);
  if (x.funil) itens.push([t("Só do funil"), x.funil.nome ?? t("não está mais disponível")]);
  if (x.prazo_em) itens.push([t("Prazo"), dataHora(x.prazo_em, tag, fuso)]);
  if (x.mandato) {
    itens.push([t("Regra: pode"), x.mandato.operacoes.map((o) => t(OPERACAO[o])).join(", ")]);
    itens.push([t("Regra: no máximo"), t("{n} negócios").replace("{n}", numero(x.mandato.max_itens, t, tag))]);
    itens.push([t("Regra: vale até"), dataHora(x.mandato.valido_ate, tag, fuso)]);
  }
  return (
    <Secao titulo={t("O pedido")}>
      <Card className="space-y-4 p-5">
        <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
          {titulo(x.pedido)}
        </p>
        {x.achado ? (
          <div className="space-y-2 rounded-md border border-border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
              {t("O achado, como está agora")}
              <Badge variant="neutral">{t(SITUACAO_DO_ACHADO[x.achado.situacao])}</Badge>
            </div>
            <p className="font-medium [overflow-wrap:anywhere]">{titulo(x.achado.titulo)}</p>
            {apagado(x.achado.texto) ? null : (
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{x.achado.texto}</p>
            )}
            <Link href={`/app/trabalhadores/analises/${x.achado.analise_id}`} className="underline underline-offset-4">
              {t("Ver a análise e as provas")}
            </Link>
          </div>
        ) : null}
        {x.objetivo ? (
          <p className="text-sm">
            <span className="text-text-muted">{t("Objetivo")}: </span>
            {x.objetivo}
          </p>
        ) : null}
        {x.criterio ? (
          <p className="text-sm">
            <span className="text-text-muted">{t("Pronto quando")}: </span>
            {x.criterio}
          </p>
        ) : null}
        <Dados itens={itens} />
        {x.vinculos.length > 0 ? (
          <ul className="space-y-1 text-sm">
            {x.vinculos.map((v) => (
              <li key={`${v.tipo}-${v.alvo_id}`}>
                <span className="text-text-muted">{t(VINCULO[v.tipo])}: </span>
                {v.rotulo ?? t("não está mais disponível")}
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
    </Secao>
  );
}

function voltarAoAssistente({ id, caminho, conversa_id }: ConversaDoAssistente): string {
  const conversa = conversa_id && caminho === "/app/inbox" ? `id=${conversa_id}&` : "";
  return `${caminho}?${conversa}assistente=${id}`;
}

function Ligadas({ tarefa: x }: { tarefa: TarefaDetalhe }) {
  const { t } = useFormato();
  const titulo = useTitulo();
  const curta = (rotulo: string, lista: TarefaDetalhe["dependencias"]) =>
    lista.length === 0 ? null : (
      <div className="space-y-2">
        <h3 className="text-sm text-text-muted">{rotulo}</h3>
        <ul className="space-y-2">
          {lista.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <Link href={`/app/trabalhadores/tarefas/${d.id}`} className="min-w-0 underline underline-offset-4">
                {titulo(d.titulo)}
              </Link>
              <SeloDaTarefa tarefa={d} />
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <>
      {x.filhas.length > 0 ? (
        <Secao titulo={t("Partes desta tarefa")}>
          <LinhasDeTarefa tarefas={x.filhas} />
        </Secao>
      ) : null}
      <Secao titulo={t("Ligações")}>
        <Card className="space-y-4 p-5">
          {curta(t("Faz parte de"), x.mae ? [x.mae] : [])}
          {curta(t("Depende de"), x.dependencias)}
          {curta(t("Outras esperam por esta"), x.dependentes)}
          {x.rotina ? (
            <p className="text-sm">
              <span className="text-text-muted">{t("Rotina")}: </span>
              <Link href="/app/trabalhadores/rotinas" className="underline underline-offset-4">
                {titulo(x.rotina.titulo)}
              </Link>
            </p>
          ) : null}
          {x.assistente ? (
            <p className="text-sm">
              <Link href={voltarAoAssistente(x.assistente)} className="underline underline-offset-4">
                {t("Voltar à conversa com o Assistente")}
              </Link>
            </p>
          ) : null}
          <Button asChild variant="outline" size="sm">
            <Link href={`/app/trabalhadores/nova?depende_de=${x.id}`}>{t("Criar uma tarefa para depois desta")}</Link>
          </Button>
        </Card>
      </Secao>
    </>
  );
}

function Consumo({ tarefa: x }: { tarefa: TarefaDetalhe }) {
  const { t, tag, fuso } = useFormato();
  const motivo = useMotivo();
  const c = x.consumo;
  return (
    <Secao titulo={t("Consumo")}>
      <Card className="space-y-4 p-5">
        <Dados
          itens={[
            [t("Tempo de trabalho"), duracao(c.duracao_segundos, t)],
            [t("Consultas ao sistema"), numero(c.chamadas, t, tag)],
            [t("Custo"), custo(c.custo_microdolares, t, tag)],
            ...(x.verba_centavos !== null
              ? [[t("Gasto máximo"), custo(x.verba_centavos * 10_000, t, tag)] as [string, string]]
              : []),
            [t("Texto lido pela IA (tokens)"), numero(c.entrada, t, tag)],
            [t("Texto escrito pela IA (tokens)"), numero(c.saida, t, tag)],
          ]}
        />
        {x.execucoes.length > 0 ? (
          <Detalhes titulo={t("Execuções ({n})").replace("{n}", String(x.execucoes.length))}>
            <ul className="space-y-3 text-sm">
              {x.execucoes.map((e) => (
                <li key={e.id} className="space-y-1 border-t border-border pt-3 first:border-0 first:pt-0">
                  <p className="font-medium">
                    {t("Tentativa {n}").replace("{n}", String(e.tentativa))}
                    {e.programa ? ` · ${t(PROGRAMA[e.programa])}` : null}
                  </p>
                  <p className="text-xs text-text-muted">
                    {dataHora(e.iniciada_em ?? e.criada_em, tag, fuso)}
                    {` · ${duracao(e.consumo.duracao_segundos, t)}`}
                    {e.teto_de_chamadas !== null
                      ? ` · ${t("{a} de {b} consultas")
                          .replace("{a}", numero(e.consumo.chamadas, t, tag))
                          .replace("{b}", numero(e.teto_de_chamadas, t, tag))}`
                      : null}
                  </p>
                  {e.motivo ? <p className="text-xs text-text-muted">{motivo(e.causa?.codigo ?? e.motivo)}</p> : null}
                </li>
              ))}
            </ul>
          </Detalhes>
        ) : null}
      </Card>
    </Secao>
  );
}

function VirarRotina({ tarefa, aoFechar }: { tarefa: TarefaDetalhe; aoFechar: () => void }) {
  const { t, fuso } = useFormato();
  const virar = useVirarRotina(tarefa.id);
  const [titulo, setTitulo] = useState(tarefa.titulo ?? "");
  const [gatilho, setGatilho] = useState<Gatilho>(() => gatilhoInicial(fuso));
  return (
    <Dialog open onOpenChange={(aberto) => !aberto && aoFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Virar rotina")}</DialogTitle>
          <DialogDescription>{t("O mesmo pedido, repetido sozinho quando você escolher.")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            virar.mutate(
              // Só o nome que a pessoa trocou: o resto o servidor copia da tarefa como ela está agora.
              { gatilho, ...(titulo.trim().length >= 3 && titulo.trim() !== tarefa.titulo ? { titulo: titulo.trim() } : {}) },
              {
                onSuccess: () => {
                  toast.success(t("Rotina criada."));
                  aoFechar();
                },
              },
            );
          }}
        >
          <Field label={t("Nome da rotina")}>
            <Input maxLength={140} value={titulo} onChange={(e) => setTitulo(e.target.value)} />
          </Field>
          <CamposDoGatilho valor={gatilho} aoMudar={setGatilho} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={aoFechar}>
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={virar.isPending || !gatilhoPronto(gatilho)}>
              {t("Criar rotina")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
