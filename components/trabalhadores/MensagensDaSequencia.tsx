"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { NODE_VISUALS } from "@/app/app/ai/followups/[id]/_components/nodes/nodeVisuals";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { flowGraphSchema, type FlowGraph, type FlowNode } from "@/lib/followup/graph-schema";
import { tipoDaMidiaDoPasso } from "@/lib/followup/midia-do-passo";
import { fraseDeConfirmacao } from "@/lib/followup/vocabulario";
import type { CampoDeProposta, ItemDaProposta, ModeloDaSequencia, SequenciaDaProposta } from "@/lib/trabalhadores/respostas";

import { duracao } from "./formatos";
import { Aviso, Detalhes, useFormato } from "./pecas";
import { nomeDoCaminho } from "./RetornoNoTempo";
import { Valor, configNaTela } from "./ValorDeProposta";

/** Quantas mensagens ficam à vista. O resto abre, para uma sequência longa não empurrar a decisão. */
const A_VISTA = 2;
/** Texto maior que isto começa cortado, com o inteiro a um toque. */
const LONGO = 700;
const DIA = 86_400_000;

/** O cliente recebe algo deste passo? A pergunta que guarda a resposta também escreve, quando já há uma para confirmar. */
const escreve = (n: FlowNode) =>
  n.type === "action" || (n.type === "match_reply" && n.config.save_to !== undefined && n.config.if_exists === "confirm");

/** Na ordem em que o cliente passa por eles, um caminho inteiro de cada vez. O que nada alcança vai no fim, para não sumir. */
export function passosEmOrdem({ nodes, edges }: FlowGraph): FlowNode[] {
  const ordem = new Map<string, FlowNode>();
  const andar = (id: string) => {
    const no = nodes.find((n) => n.id === id);
    if (!no || ordem.has(id)) return;
    ordem.set(id, no);
    for (const e of edges) if (e.source === id) andar(e.target);
  };
  for (const n of nodes) if (n.type === "trigger") andar(n.id);
  for (const n of nodes) andar(n.id);
  return [...ordem.values()].filter((n) => n.type !== "trigger");
}

export function MensagensDaSequencia({
  sequencia: s,
  itens,
  decidindo,
}: {
  sequencia: SequenciaDaProposta;
  /** Os marcados: quem ficou de fora não conta no número. */
  itens: Pick<ItemDaProposta, "depois" | "situacao">[];
  decidindo: boolean;
}) {
  const { t, tag } = useFormato();
  const lido = flowGraphSchema.safeParse(s.grafo);
  const passos = lido.success ? passosEmOrdem(lido.data) : [];
  const mensagens = passos.filter(escreve);
  const corte = mensagens.length > A_VISTA ? passos.indexOf(mensagens[A_VISTA - 1]!) + 1 : passos.length;
  const resto = mensagens.length - A_VISTA;
  const abrir = (
    <Link href={`/app/ai/followups/${s.fluxo_id}`} className="text-sm underline underline-offset-4">
      {t("Abrir a sequência")}
    </Link>
  );
  const lista = (quais: FlowNode[]) => (
    <ol className="space-y-4">
      {quais.map((n) => (
        <Passo key={n.id} no={n} grafo={(lido as { data: FlowGraph }).data} passos={passos} mensagens={mensagens} sequencia={s} />
      ))}
    </ol>
  );
  return (
    <Card className="space-y-4 p-4 sm:p-5">
      <section aria-label={t("O que o cliente vai receber")} className="space-y-4 text-sm">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">{t("O que o cliente vai receber")}</h3>
          <Numeros numeros={s.numeros} itens={itens} decidindo={decidindo} />
          {lido.success ? (
            <p>
              {mensagens.length === 0
                ? t("Nenhum passo desta sequência escreve para o cliente.")
                : mensagens.length === 1
                  ? t("1 mensagem no total.")
                  : t("{n} mensagens no total.").replace("{n}", mensagens.length.toLocaleString(tag))}
              {mensagens.length > 0 && passos.some((n) => lido.data.edges.filter((e) => e.source === n.id).length > 1)
                ? ` ${t("A sequência tem caminhos diferentes: cada cliente recebe só as do caminho dele.")}`
                : null}
            </p>
          ) : null}
        </div>
        {!lido.success ? (
          <Aviso tom="atencao" titulo={t("Não dá para mostrar as mensagens aqui: abra a sequência antes de aprovar.")} acao={abrir} />
        ) : (
          <>
            {lista(passos.slice(0, corte))}
            {corte < passos.length ? (
              <Detalhes
                titulo={
                  resto === 1
                    ? t("Ver o resto da sequência: mais 1 mensagem")
                    : t("Ver o resto da sequência: mais {n} mensagens").replace("{n}", resto.toLocaleString(tag))
                }
              >
                {lista(passos.slice(corte))}
              </Detalhes>
            ) : null}
            {abrir}
          </>
        )}
        {decidindo ? (
          <Button asChild variant="outline" size="sm" className="flex w-fit lg:hidden">
            <a href="#decisao">{t("Ir para a decisão")}</a>
          </Button>
        ) : null}
      </section>
    </Card>
  );
}

const FORA = ["pulado", "recusado", "excluido"];

/** Por onde sai, com quantos clientes em cada número. */
function Numeros({ numeros, itens, decidindo }: { numeros: SequenciaDaProposta["numeros"]; itens: Pick<ItemDaProposta, "depois" | "situacao">[]; decidindo: boolean }) {
  const { t, tag } = useFormato();
  const porNumero = new Map<string | null, number>();
  for (const i of itens) {
    if (FORA.includes(i.situacao)) continue;
    const canal = typeof i.depois?.canal_id === "string" ? i.depois.canal_id : null;
    porNumero.set(canal, (porNumero.get(canal) ?? 0) + 1);
  }
  return [...porNumero].map(([id, n]) => {
    const numero = numeros.find((x) => x.id === id);
    const nome = [numero?.nome, numero?.telefone].filter((x, i, l) => x && l.indexOf(x) === i).join(" · ");
    const clientes = n === 1 ? t("1 cliente") : t("{n} clientes").replace("{n}", n.toLocaleString(tag));
    return (
      <div key={id ?? "nenhum"}>
        <p className="[overflow-wrap:anywhere]">
          {t("Sai pelo número")}: <span className="font-medium">{nome || (id ? t("número sem nome") : t("nenhum número escolhido"))}</span> ({clientes})
        </p>
        {!decidindo || !numero ? null : numero.mudou ? (
          <p className="text-warning-fg">{t("Este número mudou ou caiu depois que a proposta foi preparada. Quem sairia por ele não entra: peça uma proposta nova.")}</p>
        ) : !numero.conectado ? (
          <p className="text-warning-fg">{t("Este número está desconectado: enquanto ele não voltar, nada sai por ele.")}</p>
        ) : null}
      </div>
    );
  });
}

function Passo({
  no: n,
  grafo: { nodes, edges },
  passos,
  mensagens,
  sequencia,
}: {
  no: FlowNode;
  grafo: FlowGraph;
  passos: FlowNode[];
  mensagens: FlowNode[];
  sequencia: SequenciaDaProposta;
}) {
  const { t, tag } = useFormato();
  const lugar = passos.indexOf(n);
  const passo = (id: string) => t("passo {n}").replace("{n}", String(passos.findIndex((x) => x.id === id) + 1));
  const saidas = edges.filter((e) => e.source === n.id);
  const tipo = t(NODE_VISUALS[n.type].defaultLabel);
  const titulo = escreve(n)
    ? t("Mensagem {a} de {n}").replace("{a}", (mensagens.indexOf(n) + 1).toLocaleString(tag)).replace("{n}", mensagens.length.toLocaleString(tag))
    : n.type === "wait"
      ? tipo
      : `${tipo} (${t("não escreve para o cliente")})`;
  const chamaOutra = n.type === "end" && n.config.ao_finalizar?.tipo === "proximo_fluxo";
  return (
    <li className={escreve(n) ? "space-y-2 rounded-md border border-accent bg-accent-soft p-3" : "space-y-1 border-l-2 border-border pl-3"}>
      <p className="text-xs font-medium text-text-muted">
        {t("Passo {n}").replace("{n}", String(lugar + 1))} · {titulo}
      </p>
      {n.type === "action" ? (
        <Mensagem config={n.config} sequencia={sequencia} />
      ) : n.type === "wait" ? (
        <Espera config={n.config} todos={configNaTela(n, nodes, passo)} />
      ) : (
        <>
          {n.type === "match_reply" && escreve(n) ? (
            <>
              <p>{t("Só para quem já tem essa informação no cadastro, com o valor dela no lugar das reticências:")}</p>
              <Texto texto={fraseDeConfirmacao("…", n.config.save_to!.kind)} />
            </>
          ) : null}
          <Valor valor={configNaTela(n, nodes, passo)} campo="passo" />
        </>
      )}
      {chamaOutra ? (
        <p className="text-warning-fg">{t("O outro retorno também pode escrever para o cliente, e o texto dele não aparece aqui. Abra-o antes de aprovar.")}</p>
      ) : null}
      {saidas.length > 1 || (saidas[0] && passos[lugar + 1]?.id !== saidas[0].target)
        ? saidas.map((e) => (
            <p key={e.id} className="text-text-muted [overflow-wrap:anywhere]">
              {saidas.length > 1 ? `${nomeDoCaminho(n, e, t)}: ` : null}
              {t("Segue para")} {passo(e.target)}
            </p>
          ))
        : null}
    </li>
  );
}

function Espera({ config, todos }: { config: Extract<FlowNode, { type: "wait" }>["config"]; todos: { [campo: string]: CampoDeProposta } }) {
  const { t, tag } = useFormato();
  const tempo = (ms: number) =>
    ms % DIA !== 0 ? duracao(ms / 1000, t) : ms === DIA ? t("1 dia") : t("{n} dias").replace("{n}", (ms / DIA).toLocaleString(tag));
  const { mode: _modo, duration_ms: _ms, min_ms: _min, max_ms: _max, ...resto } = todos;
  // O que está no padrão não muda a espera: só o que alguém ligou precisa ser dito.
  const ajustes = Object.fromEntries(Object.entries(resto).filter(([, v]) => v !== null && v !== false));
  return (
    <>
      <p className="font-medium">
        {config.mode === "fixed"
          ? t("Espera {tempo}").replace("{tempo}", tempo(config.duration_ms))
          : config.mode === "smart"
            ? t("Espera entre {a} e {b}: a IA escolhe quanto").replace("{a}", tempo(config.min_ms)).replace("{b}", tempo(config.max_ms))
            : t("Espera até a data de um campo do negócio")}
      </p>
      {Object.keys(ajustes).length > 0 ? <Valor valor={ajustes} campo="passo" /> : null}
    </>
  );
}

const TEM_MARCA = /\{\{.+?\}\}/;

function Texto({ texto }: { texto: string }) {
  const { t } = useFormato();
  const inteiro = <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{texto}</p>;
  return texto.length <= LONGO ? (
    inteiro
  ) : (
    <>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{texto.slice(0, LONGO)}…</p>
      <Detalhes titulo={t("Ler a mensagem inteira")}>{inteiro}</Detalhes>
    </>
  );
}

/** As versões do mesmo texto: a primeira à vista, as outras contadas e a um toque. */
function Textos({ textos, outras }: { textos: string[]; outras: (n: number) => string }) {
  const { t } = useFormato();
  const [primeiro, ...resto] = textos;
  return (
    <>
      {primeiro === undefined ? null : <Texto texto={primeiro} />}
      {resto.length > 0 ? (
        <Detalhes titulo={outras(resto.length)}>
          <ul className="list-disc space-y-2 pl-4">
            {resto.map((x, i) => (
              <li key={i}>
                <Texto texto={x} />
              </li>
            ))}
          </ul>
        </Detalhes>
      ) : null}
      {textos.some((x) => TEM_MARCA.test(x)) ? (
        <p className="text-xs text-text-muted">{t("O que está entre chaves é trocado pelos dados de cada cliente na hora do envio.")}</p>
      ) : null}
    </>
  );
}

const ARQUIVO = { imagem: "Imagem", video: "Vídeo", audio: "Áudio", arquivo: "Arquivo" } as const;
const TIPO_DO_ARQUIVO: Record<string, keyof typeof ARQUIVO> = { image: "imagem", video: "video", audio: "audio" };

function Rotulado({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-xs text-text-muted">{rotulo}</p>
      {children}
    </div>
  );
}

function Mensagem({ config: c, sequencia }: { config: Extract<FlowNode, { type: "action" }>["config"]; sequencia: SequenciaDaProposta }) {
  const { t, tag } = useFormato();
  const formas = (n: number) =>
    n === 1 ? t("Ver a outra versão que também pode sair") : t("Ver as outras {n} versões que também podem sair").replace("{n}", n.toLocaleString(tag));
  if (c.mode === "template") {
    return (
      <>
        <Modelo id={c.template_id} sequencia={sequencia} />
        {c.template_values && Object.keys(c.template_values).length > 0 ? (
          <Rotulado rotulo={t("O que preenche o modelo")}>
            <Valor valor={c.template_values} campo="template_values" />
          </Rotulado>
        ) : null}
      </>
    );
  }
  if (c.mode === "ai_message") {
    return (
      <>
        <p>{t("A IA escreve esta mensagem na hora do envio, para cada cliente. Não há um texto pronto para ler agora.")}</p>
        <Rotulado rotulo={t("Orientação para a IA")}>
          <Texto texto={c.prompt_hint} />
        </Rotulado>
        {c.fallback_template_id ? (
          <Rotulado rotulo={t("Se o número só aceitar modelo, sai este no lugar")}>
            <Modelo id={c.fallback_template_id} soAprovado sequencia={sequencia} />
          </Rotulado>
        ) : null}
      </>
    );
  }
  const arquivo = c.media_storage_path ?? c.media_url;
  const lido = arquivo ? tipoDaMidiaDoPasso(arquivo) : null;
  const tipo = lido?.ok ? (TIPO_DO_ARQUIVO[lido.type] ?? "arquivo") : "arquivo";
  return (
    <>
      <Textos textos={[c.body, ...(c.variacoes ?? [])]} outras={formas} />
      {arquivo ? (
        <p className="[overflow-wrap:anywhere]">
          {t("Vai junto")}: {t(ARQUIVO[tipo])} ({c.media_name ?? (c.media_storage_path ? t("arquivo sem nome") : arquivo)})
        </p>
      ) : null}
      {tipo === "audio" ? <p>{t("Com áudio, só o áudio é enviado: o texto acima não chega ao cliente.")}</p> : null}
      {c.enviar_como && ((c.enviar_como === "figurinha" && tipo === "imagem") || (c.enviar_como === "nota_de_video" && tipo === "video")) ? (
        <p>{t("Sai como figurinha ou vídeo redondo quando o número permite, e nesse caso o texto acima não vai junto.")}</p>
      ) : null}
    </>
  );
}

function Modelo({ id, soAprovado = false, sequencia: { modelos, modelos_mudaram, fluxo_id } }: { id: string; soAprovado?: boolean; sequencia: SequenciaDaProposta }) {
  const { t } = useFormato();
  const m: ModeloDaSequencia | undefined = modelos[id];
  if (modelos_mudaram) {
    return (
      <p className="text-warning-fg">
        {t("Um modelo desta sequência mudou depois que a proposta foi preparada, e por isso o texto não aparece. Peça uma proposta nova ou")}{" "}
        <Link href={`/app/ai/followups/${fluxo_id}`} className="underline underline-offset-4">{t("abra a sequência")}</Link>.
      </p>
    );
  }
  if (!m || (soAprovado && m.tipo !== "aprovado")) return <p className="text-warning-fg">{t("Este modelo não existe mais: hoje esta mensagem não sai.")}</p>;
  return (
    <>
      <Textos textos={m.textos} outras={() => t("O texto muda conforme o número. Ver os outros")} />
      {m.arquivos.length > 0 ? <p>{t("Vai junto")}: {m.arquivos.map((a) => t(ARQUIVO[a])).join(", ")}</p> : null}
      {m.textos.length === 0 && m.arquivos.length === 0 ? <p>{t("Não dá para mostrar aqui: abra a sequência.")}</p> : null}
      {!m.pode_sair ? <p className="text-warning-fg">{t("Este modelo não está liberado para envio: hoje esta mensagem não sai.")}</p> : null}
    </>
  );
}
