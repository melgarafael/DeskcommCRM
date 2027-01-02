"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { useAgirNoAchado } from "@/hooks/trabalhadores/acoes";
import { useAnalise, useConversasDaAnalise, useEquipe } from "@/hooks/trabalhadores/consultas";
import type { Cobertura, RetratoDeMetrica } from "@/lib/trabalhadores/contratos";
import type {
  AchadoDaAnalise,
  AnaliseDetalhe,
  MensagemDaProva,
  PedidoSobreAchado,
  ProvaDoAchado,
} from "@/lib/trabalhadores/respostas";
import { cn } from "@/lib/utils";

import { useContaDoTrabalhador } from "./contas";
import { dataHora, periodo, valorDaMetrica } from "./formatos";
import {
  Aviso,
  CarregarMais,
  CascaDeDetalhe,
  Consulta,
  Detalhes,
  Lista,
  Progresso,
  Secao,
  apagado,
  useFormato,
  useMotivo,
  useTitulo,
} from "./pecas";
import { TestarNasConversas } from "./PedirTeste";
import { CATEGORIA, LEITURA, METRICA, MODO, MODO_EXPLICA, SITUACAO_DO_ACHADO } from "./rotulos";

export function Analise({ id }: { id: string }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  const consulta = useAnalise(id);
  return (
    <CascaDeDetalhe
      voltar={consulta.data ? `/app/trabalhadores/tarefas/${consulta.data.tarefa_id}` : "/app/trabalhadores/tarefas"}
      rotuloDeVoltar={consulta.data ? t("Tarefa desta análise") : t("Tarefas")}
    >
      <Consulta consulta={consulta}>
        {(a) => (
          <>
            <header className="space-y-1">
              <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">{titulo(a.titulo)}</h1>
              <p className="text-sm text-text-muted">
                {[
                  a.trabalhador?.nome,
                  a.de && a.ate ? periodo(a.de, a.ate, tag, a.fuso || fuso) : null,
                  a.modo ? `${t("Leitura")}: ${t(MODO[a.modo])}` : null,
                  dataHora(a.criada_em, tag, fuso),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </header>
            {a.resumo ? (
              <Card className="p-5 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{a.resumo}</Card>
            ) : null}
            <QuantoFoiLido analise={a} />
            <Achados achados={a.achados} cobertura={a.cobertura} />
            {a.metricas.length > 0 ? (
              <Secao titulo={t("Números do período")}>
                <Lista>
                  {a.metricas.map((m) => (
                    <LinhaDaMetrica key={m.id} metrica={m} />
                  ))}
                </Lista>
              </Secao>
            ) : null}
          </>
        )}
      </Consulta>
    </CascaDeDetalhe>
  );
}

/** O que ficou de fora vem antes dos achados: quem lê precisa saber de quanto eles falam. */
function QuantoFoiLido({ analise }: { analise: AnaliseDetalhe }) {
  const { t, tag, fuso } = useFormato();
  const [aberto, setAberto] = useState(false);
  const c = analise.cobertura;
  const n = (v: number) => v.toLocaleString(tag);
  const incompleta = c.inteiras < c.no_periodo;
  return (
    <Secao titulo={t("Quanto foi lido")}>
      <Card className="space-y-3 p-5 text-sm">
        <p className="font-medium">
          {(analise.modo === "continua"
            ? t("{a} de {b} conversas com novidade foram lidas inteiras.")
            : t("{a} de {b} conversas do período foram lidas inteiras.")
          )
            .replace("{a}", n(c.inteiras))
            .replace("{b}", n(c.no_periodo))}
        </p>
        <Progresso feito={c.inteiras} total={c.no_periodo} rotulo={t("Conversas lidas inteiras")} />
        <ul className="space-y-1 text-text-muted">
          {c.selecionadas < c.no_periodo ? (
            <li>
              {t("{n} ficaram fora da amostra escolhida.").replace("{n}", n(c.no_periodo - c.selecionadas))}
            </li>
          ) : null}
          {c.parciais > 0 ? <li>{t("{n} foram lidas só em parte.").replace("{n}", n(c.parciais))}</li> : null}
          {c.nao_lidas > 0 ? <li>{t("{n} foram escolhidas e não chegaram a ser lidas.").replace("{n}", n(c.nao_lidas))}</li> : null}
          {/* Sem nenhuma lida, zero não quer dizer que não havia anexo. */}
          {c.so_texto && ((c.anexos_nao_lidos ?? 0) > 0 || c.inteiras + c.parciais > 0) ? (
            <li>
              {c.anexos_nao_lidos === null
                ? t("Só o texto foi lido. Esta análise não contou os áudios, as imagens e os arquivos.")
                : c.anexos_nao_lidos === 0
                  ? t("Só o texto é lido. Nas conversas lidas não havia áudio, imagem nem arquivo.")
                  : c.anexos_nao_lidos === 1
                    ? t("Só o texto foi lido. 1 áudio, imagem ou arquivo ficou de fora.")
                    : t("Só o texto foi lido. {n} áudios, imagens e arquivos ficaram de fora.").replace("{n}", n(c.anexos_nao_lidos))}
            </li>
          ) : null}
        </ul>
        {analise.modo === "continua" ? <p>{t(MODO_EXPLICA.continua)}</p> : null}
        {c.procurou_desde && analise.de && analise.ate ? (
          <p>
            {t("As conversas foram procuradas desde {de}, mais as que a leitura anterior não terminou. Os números são de {periodo}.")
              .replace("{de}", dataHora(c.procurou_desde, tag, analise.fuso || fuso))
              .replace("{periodo}", periodo(analise.de, analise.ate, tag, analise.fuso || fuso))}
          </p>
        ) : null}
        {c.trecho_pulado ? (
          <p className="font-medium">
            {t("O que chegou entre {de} e {ate} ficou sem ler. Para ver essas mensagens, peça uma leitura completa.")
              .replace("{de}", dataHora(c.trecho_pulado.de, tag, fuso))
              .replace("{ate}", dataHora(c.trecho_pulado.ate, tag, fuso))}
          </p>
        ) : null}
        {c.fica_para_a_proxima ? (
          <p className="font-medium">
            {t("O que chegou entre {de} e {ate} ainda não foi lido. A próxima leitura contínua pega essas mensagens.")
              .replace("{de}", dataHora(c.fica_para_a_proxima.de, tag, fuso))
              .replace("{ate}", dataHora(c.fica_para_a_proxima.ate, tag, fuso))}
          </p>
        ) : null}
        {incompleta ? <p>{t("O que está abaixo vale para o que foi lido, não para todas as conversas.")}</p> : null}
        <Detalhes titulo={t("Ver conversa por conversa")} aoAbrir={setAberto}>
          <Conversas analiseId={analise.id} aberto={aberto} />
        </Detalhes>
      </Card>
    </Secao>
  );
}

function Conversas({ analiseId, aberto }: { analiseId: string; aberto: boolean }) {
  const { t, tag } = useFormato();
  const motivo = useMotivo();
  const consulta = useConversasDaAnalise(analiseId, aberto);
  if (!aberto) return null;
  return (
    <div className="space-y-3">
      <Consulta
        consulta={{ ...consulta, data: consulta.data?.pages.flatMap((p) => p.data) }}
        estaVazio={(l) => l.length === 0}
        vazio={<p className="text-text-muted">{t("Nenhuma conversa no período. Crie outra tarefa com um período maior.")}</p>}
      >
        {(lista) => (
          <ul className="divide-y divide-border">
            {lista.map((c) => (
              <li key={c.conversation_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <Link href={`/app/inbox/${c.conversation_id}`} className="min-w-0 flex-1 underline underline-offset-4">
                  {c.contato ?? t("Contato não disponível")}
                </Link>
                <span className="text-xs text-text-muted">
                  {t("{n} mensagens lidas").replace("{n}", c.mensagens_lidas.toLocaleString(tag))}
                  {c.anexos_nao_lidos > 0
                    ? ` · ${t("{n} anexos não lidos").replace("{n}", c.anexos_nao_lidos.toLocaleString(tag))}`
                    : null}
                  {c.motivo_fora ? ` · ${motivo(c.motivo_fora)}` : null}
                </span>
                <Badge variant={c.situacao === "inteira" ? "success" : "neutral"}>{t(LEITURA[c.situacao])}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Consulta>
      <CarregarMais consulta={consulta} />
    </div>
  );
}

function Achados({ achados, cobertura }: { achados: AchadoDaAnalise[]; cobertura: Cobertura }) {
  const { t } = useFormato();
  return (
    <Secao titulo={t("O que foi encontrado")}>
      {achados.length === 0 ? (
        <Aviso
          titulo={
            cobertura.inteiras === 0
              ? t("Nenhuma conversa foi lida inteira, então não dá para concluir nada.")
              : t("Nada para apontar no que foi lido.")
          }
        >
          {cobertura.inteiras === 0 ? t("Crie outra tarefa com um período maior ou com a leitura completa.") : null}
        </Aviso>
      ) : (
        <div className="space-y-4">
          {achados.map((a) => (
            <Achado key={a.id} achado={a} />
          ))}
        </div>
      )}
    </Secao>
  );
}

function Achado({ achado: a }: { achado: AchadoDaAnalise }) {
  const { t } = useFormato();
  const titulo = useTitulo();
  const agir = useAgirNoAchado();
  const [escrevendo, setEscrevendo] = useState<"nao_confere" | "ignorar" | null>(null);
  const [texto, setTexto] = useState("");
  const [escolhendo, setEscolhendo] = useState(false);

  function fazer(pedido: PedidoSobreAchado) {
    agir.mutate(
      { id: a.id, ...pedido },
      {
        onSuccess: (r) => {
          setEscrevendo(null);
          setTexto("");
          setEscolhendo(false);
          toast.success(r.tarefa_id || r.tarefa_da_equipe_id ? t("Tarefa criada.") : t("Anotado."));
        },
      },
    );
  }
  const pronto = texto.trim().length >= 3;
  const nomeDoAgente = a.versao_do_agente?.situacao === "conhecida" ? a.versao_do_agente.agente.nome : "";

  return (
    <Card className="space-y-4 p-5">
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <Badge variant="neutral">{t(CATEGORIA[a.categoria])}</Badge>
          {a.situacao !== "novo" ? <Badge variant="info">{t(SITUACAO_DO_ACHADO[a.situacao])}</Badge> : null}
          {a.situacao === "novo" && a.monitoramento?.ultima?.apareceu ? <Badge variant="warning">{t("Apareceu de novo")}</Badge> : null}
        </div>
        <h3 className="font-semibold [overflow-wrap:anywhere]">{titulo(a.titulo)}</h3>
        {!apagado(a.texto) ? <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{a.texto}</p> : null}
        {a.versao_do_agente ? (
          <p className="text-sm text-text-muted">
            {a.versao_do_agente.situacao === "conhecida"
              ? t("Quem respondeu foi {agente}, na versão {n}.")
                  .replace("{n}", String(a.versao_do_agente.numero))
                  .replace("{agente}", () => nomeDoAgente || t("agente removido"))
              : t("Não há registro de qual versão da IA deu esta resposta.")}
          </p>
        ) : null}
        {a.motivo_ignorado ? (
          <p className="text-sm text-text-muted">
            {t("Ignorado porque")}: {a.motivo_ignorado}
          </p>
        ) : null}
        {a.correcao ? (
          <p className="text-sm text-text-muted">
            {t("Você corrigiu")}: {a.correcao}
          </p>
        ) : null}
        <Monitoramento achado={a} />
      </div>

      {a.provas.length > 0 ? (
        <Detalhes titulo={t("Ver as provas ({n})").replace("{n}", String(a.provas.length))}>
          <div className="space-y-4">
            {a.provas.map((p) => (
              <Prova key={p.id} prova={p} />
            ))}
          </div>
        </Detalhes>
      ) : (
        <p className="text-sm text-text-muted">{t("As provas deste achado não estão mais disponíveis para você.")}</p>
      )}

      {a.proposta_para_testar ? <TestarNasConversas propostaId={a.proposta_para_testar} conversas={a.provas} /> : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4 text-sm">
        {a.confere === null ? (
          <>
            <span>{t("Isso confere?")}</span>
            <Button size="sm" variant="outline" disabled={agir.isPending} onClick={() => fazer({ acao: "confere", confere: true })}>
              {t("Sim")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setEscrevendo("nao_confere")}>
              {t("Não")}
            </Button>
          </>
        ) : (
          <span className="text-text-muted">{a.confere ? t("Você confirmou.") : t("Você disse que não confere.")}</span>
        )}
      </div>

      {escrevendo ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!pronto) return;
            fazer(
              escrevendo === "ignorar"
                ? { acao: "ignorar", texto: texto.trim() }
                : { acao: "confere", confere: false, texto: texto.trim() },
            );
          }}
        >
          <Field label={escrevendo === "ignorar" ? t("Por que ignorar?") : t("O que está errado?")}>
            <Textarea rows={2} maxLength={1000} value={texto} onChange={(e) => setTexto(e.target.value)} />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={!pronto || agir.isPending}>
              {t("Enviar")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEscrevendo(null)}>
              {t("Voltar")}
            </Button>
          </div>
        </form>
      ) : null}

      {a.tarefa_da_equipe_id ? (
        <p className="text-sm">
          {t("Uma pessoa da equipe recebeu uma tarefa sobre isto.")}{" "}
          <Link href="/app/tasks" className="underline underline-offset-4">
            {t("Abrir as tarefas")}
          </Link>
        </p>
      ) : null}
      {escolhendo && !a.tarefa_id ? (
        <ParaQuem
          jaFoiParaAEquipe={Boolean(a.tarefa_da_equipe_id)}
          enviando={agir.isPending}
          aoCriar={(quem) => fazer({ acao: "criar_tarefa", ...quem })}
          aoVoltar={() => setEscolhendo(false)}
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        {a.tarefa_id ? (
          <Button asChild size="sm">
            <Link href={`/app/trabalhadores/tarefas/${a.tarefa_id}`}>{t("Abrir a tarefa criada")}</Link>
          </Button>
        ) : a.situacao !== "ignorado" && a.situacao !== "resolvido" && a.confere !== false ? (
          <>
            <Button size="sm" disabled={agir.isPending} onClick={() => fazer({ acao: "preparar_correcao" })}>
              {t("Preparar correção")}
            </Button>
            <Button size="sm" variant="outline" aria-expanded={escolhendo} onClick={() => setEscolhendo(!escolhendo)}>
              {t("Criar tarefa")}
            </Button>
          </>
        ) : null}
        {a.situacao === "em_correcao" && a.tarefa_id && !a.proposta_para_testar ? (
          <p className="basis-full text-sm text-text-muted">
            {t("Quando houver uma mudança no agente para aprovar, dá para testá-la aqui, nesta conversa.")}
          </p>
        ) : null}
        {a.situacao === "novo" ? (
          <Button size="sm" variant="outline" disabled={agir.isPending} onClick={() => fazer({ acao: "monitorar" })}>
            {t("Monitorar")}
          </Button>
        ) : null}
        {a.situacao !== "ignorado" && a.situacao !== "resolvido" ? (
          <>
            <Button size="sm" variant="outline" disabled={agir.isPending} onClick={() => fazer({ acao: "resolver" })}>
              {t("Marcar como resolvido")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEscrevendo("ignorar")}>
              {t("Ignorar")}
            </Button>
          </>
        ) : null}
      </div>
    </Card>
  );
}

/** O que já se procurou e o que vai ser procurado: "monitorando" sozinho prometeria uma vigia que pode não existir. */
function Monitoramento({ achado: a }: { achado: AchadoDaAnalise }) {
  const { t, tag, fuso } = useFormato();
  const ultima = a.monitoramento?.ultima;
  const frase = ultima?.apareceu
    ? t("Apareceu de novo na análise de {quando}.")
    : ultima?.conversas === 1
      ? t("Não apareceu na única conversa com mensagem nova lida na análise de {quando}. Isso não quer dizer que acabou.")
      : t("Não apareceu nas {n} conversas com mensagem nova lidas na análise de {quando}. Isso não quer dizer que acabou.");
  const procura = ultima && frase.replace("{n}", ultima.conversas.toLocaleString(tag)).replace("{quando}", dataHora(ultima.em, tag, fuso));
  const anteriores = a.analises_anteriores ?? [];
  const ver = (id: string, rotulo: string) => (
    <Link key={id} href={`/app/trabalhadores/analises/${id}`} className="underline underline-offset-4">
      {rotulo}
    </Link>
  );
  return (
    <>
      {anteriores.length > 0 ? (
        <p className="flex flex-wrap gap-x-2 text-sm">
          <span>{t("Alguém pediu para monitorar isto em outra análise, e apareceu de novo.")}</span>
          {anteriores.map((id, i) => ver(id, `${t("Ver a análise anterior")}${anteriores.length > 1 ? ` (${i + 1})` : ""}`))}
        </p>
      ) : null}
      {ultima ? (
        <p className="text-sm">
          {procura} {ver(ultima.analise_id, t("Ver essa análise"))}
        </p>
      ) : null}
      {/* Com o texto apagado, nenhuma análise recebe o achado, nem se alguém pedir. */}
      {a.situacao === "monitorando" && a.monitoramento && !apagado(a.texto) ? (
        a.monitoramento.tem_rotina ? (
          <p className="text-sm text-text-muted">{t("Há uma rotina que pode ler estas conversas. As próximas análises dela procuram isto nas mensagens novas.")}</p>
        ) : (
          <p className="text-sm text-warning-fg">
            {t("Nada vai vigiar isto até alguém pedir outra análise: nenhuma rotina ligada pode ler estas conversas.")}{" "}
            <Link href="/app/trabalhadores/rotinas" className="underline underline-offset-4">
              {t("Abrir as rotinas")}
            </Link>
          </p>
        )
      ) : null}
    </>
  );
}

type Quem = Pick<PedidoSobreAchado, "trabalhador_id" | "responsavel_id">;

function ParaQuem({
  jaFoiParaAEquipe,
  enviando,
  aoCriar,
  aoVoltar,
}: {
  /** O achado dá uma tarefa só a uma pessoa: a segunda não seria criada. */
  jaFoiParaAEquipe: boolean;
  enviando: boolean;
  aoCriar: (quem: Quem) => void;
  aoVoltar: () => void;
}) {
  const { t } = useFormato();
  const equipe = useEquipe();
  const pessoas = useAssignableMembers(!jaFoiParaAEquipe);
  const conta = useContaDoTrabalhador();
  const [quem, setQuem] = useState("");
  const [tipo, id] = quem.split(":");
  const trabalhadores = (equipe.data ?? []).filter((e) => e.ativo && !e.arquivado_em);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        aoCriar(tipo === "pessoa" ? { responsavel_id: id } : tipo === "trabalhador" ? { trabalhador_id: id } : {});
      }}
    >
      <Field
        label={t("Para quem vai a tarefa")}
        description={
          tipo === "pessoa"
            ? t("Ela recebe uma tarefa comum, sem o texto do achado. Só gerentes e administradores abrem esta análise.")
            : t("O trabalhador recebe o achado e as provas. Nada muda no sistema sem revisão.")
        }
      >
        <NativeSelect value={quem} onChange={(e) => setQuem(e.target.value)}>
          <option value="">{t("A equipe decide")}</option>
          {trabalhadores.length > 0 ? (
            <optgroup label={t("Trabalhadores de IA")}>
              {trabalhadores.map((e) => (
                <option key={e.id} value={`trabalhador:${e.id}`} disabled={conta.deOutraPessoa(e)}>
                  {conta.rotulo(e)}
                </option>
              ))}
            </optgroup>
          ) : null}
          {!jaFoiParaAEquipe && pessoas.data?.length ? (
            <optgroup label={t("Pessoas da equipe")}>
              {pessoas.data.map((p) => (
                <option key={p.user_id} value={`pessoa:${p.user_id}`}>
                  {p.full_name ?? t("Sem nome")}
                </option>
              ))}
            </optgroup>
          ) : null}
        </NativeSelect>
      </Field>
      {pessoas.isError ? <p className="text-sm text-warning-fg">{t("Não foi possível carregar as pessoas da equipe.")}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={enviando}>
          {t("Criar a tarefa")}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={aoVoltar}>
          {t("Voltar")}
        </Button>
      </div>
    </form>
  );
}

const QUEM_FALOU: Record<MensagemDaProva["de"], string> = {
  cliente: "Cliente",
  ia: "IA",
  pessoa: "Pessoa da equipe",
};

function Prova({ prova: p }: { prova: ProvaDoAchado }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  return (
    <figure className="space-y-2 text-sm">
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">
          {p.contato ?? t("Contato não disponível")}
          <span className="font-normal text-text-muted">{` · ${dataHora(p.em, tag, fuso)}`}</span>
        </span>
        <Link href={`/app/inbox/${p.conversation_id}`} className="underline underline-offset-4">
          {t("Abrir a conversa")}
        </Link>
      </figcaption>
      <ul className="space-y-2">
        {p.mensagens.map((m, i) => (
          <li
            key={m.message_id ?? i}
            className={cn("rounded-md border p-3", m.sustenta ? "border-accent bg-accent-soft" : "border-border")}
          >
            <p className="text-xs text-text-muted">
              {t(QUEM_FALOU[m.de])}
              {` · ${dataHora(m.em, tag, fuso)}`}
              {m.sustenta ? ` · ${t("É esta que mostra o achado")}` : null}
            </p>
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{titulo(m.texto)}</p>
          </li>
        ))}
      </ul>
    </figure>
  );
}

export function LinhaDaMetrica({ metrica: m }: { metrica: RetratoDeMetrica }) {
  const { t, tag, fuso } = useFormato();
  return (
    <li className="space-y-1 px-5 py-4 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="font-medium">{t(METRICA[m.metrica])}</span>
        <span className="text-base font-semibold tabular-nums">{valorDaMetrica(m, t, tag)}</span>
      </div>
      <p className="text-xs text-text-muted">{t(m.definicao)}</p>
      <p className="text-xs text-text-muted">
        {periodo(m.de, m.ate, tag, fuso)}
      </p>
      {m.ressalvas.map(t).map((r) => (
        <p key={r} className="text-xs text-warning-fg">
          {r}
        </p>
      ))}
    </li>
  );
}
