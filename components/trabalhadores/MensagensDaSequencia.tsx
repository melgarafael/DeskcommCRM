"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { NODE_VISUALS } from "@/app/app/ai/followups/[id]/_components/nodes/nodeVisuals";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { REPEAT_BODY_BRANCH_ID, flowGraphSchema, type FlowGraph, type FlowNode } from "@/lib/followup/graph-schema";
import { tipoDaMidiaDoPasso } from "@/lib/followup/midia-do-passo";
import { fraseDeConfirmacao } from "@/lib/followup/vocabulario";
import type { CampoDeProposta, ItemDaProposta, SequenciaDaProposta } from "@/lib/trabalhadores/respostas";

import { duracao } from "./formatos";
import { Aviso, Detalhes, useFormato } from "./pecas";
import { nomeDoCaminho } from "./RetornoNoTempo";
import { RECUSA_DO_MODELO } from "./rotulos";
import { Valor, configNaTela } from "./ValorDeProposta";

/** Quantas mensagens ficam à vista. O resto abre, para uma sequência longa não empurrar a decisão. */
const A_VISTA = 2;
/** Texto maior que isto começa cortado, com o inteiro a um toque. */
const LONGO = 700;
const DIA = 86_400_000;

/** O cliente recebe algo deste passo? A pergunta que guarda a resposta também escreve, quando já há uma para confirmar. Um teste compara com o motor. */
export const escreve = (n: FlowNode) =>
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

/** Por este número, o passo escreve algo que não é modelo aprovado e não tem um modelo para pôr no lugar? */
function escreveTextoLivre(n: FlowNode, canal: string, s: SequenciaDaProposta): boolean {
  if (!escreve(n)) return false;
  if (n.type !== "action" || n.config.mode === "text") return true;
  const id = n.config.mode === "template" ? n.config.template_id : n.config.fallback_template_id;
  if (!id) return true;
  // Sem o texto dos modelos na mão, a tela já diz que eles não aparecem.
  if (s.estado_dos_modelos !== "iguais") return false;
  const modelo = s.modelos[n.id];
  const sai = modelo?.saidas.some((x) => x.canais.includes(canal) && !x.recusa) ?? false;
  return n.config.mode === "template" ? sai && modelo?.tipo === "pronto" : !sai;
}

type Ligacoes = FlowGraph["edges"];
function alcanca(edges: Ligacoes, de: string): Set<string> {
  const vistos = new Set<string>();
  const andar = (id: string) => {
    for (const e of edges) {
      if (e.source !== id || vistos.has(e.target)) continue;
      vistos.add(e.target);
      andar(e.target);
    }
  };
  andar(de);
  return vistos;
}

/** No máximo quantas vezes o mesmo cliente passa por aqui. Nulo: a sequência volta sem um limite no desenho. */
export function vezesNoPasso({ nodes, edges }: FlowGraph, id: string): number | null {
  if (!alcanca(edges, id).has(id)) return 1;
  const repete = nodes.flatMap((n) => (n.type === "repeat" && alcanca(edges, id).has(n.id) && alcanca(edges, n.id).has(id) ? [n] : []));
  const [um] = repete;
  // Sem a saída que repete, quem ainda dá volta não é contado por ela.
  const semRepetir = edges.filter((e) => !(e.source === um?.id && e.condition.type === "branch" && e.condition.branch_id === REPEAT_BODY_BRANCH_ID));
  if (!um || repete.length > 1 || [id, um.id].some((x) => alcanca(semRepetir, x).has(x))) return null;
  const antesDeRepetir = nodes.some((n) => n.type === "trigger" && alcanca(semRepetir, n.id).has(id));
  return um.config.max_count + (antesDeRepetir ? 1 : 0);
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
  const repete = lido.success && mensagens.some((n) => vezesNoPasso(lido.data, n.id) !== 1);
  const ativos = new Set(itens.flatMap((i) => (FORA.includes(i.situacao) || typeof i.depois?.canal_id !== "string" ? [] : [i.depois.canal_id])));
  const abrir = (
    <Link href={`/app/ai/followups/${s.fluxo_id}`} className="text-sm underline underline-offset-4">
      {t("Abrir a sequência")}
    </Link>
  );
  const lista = (quais: FlowNode[]) => (
    <ol className="space-y-4">
      {quais.map((n) => (
        <Passo key={n.id} no={n} grafo={(lido as { data: FlowGraph }).data} passos={passos} mensagens={mensagens} sequencia={s} ativos={ativos} decidindo={decidindo} />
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
                  ? repete ? t("1 mensagem, que pode sair mais de uma vez: a sequência tem volta.") : t("1 mensagem no total.")
                  : (repete ? t("{n} mensagens diferentes, e alguma pode sair mais de uma vez: a sequência tem volta.") : t("{n} mensagens no total.")).replace("{n}", mensagens.length.toLocaleString(tag))}
              {mensagens.length > 0 && passos.some((n) => lido.data.edges.filter((e) => e.source === n.id).length > 1)
                ? ` ${t("A sequência tem caminhos diferentes: cada cliente recebe só as do caminho dele.")}`
                : null}
            </p>
          ) : null}
        </div>
        {s.apresentacao && mensagens.length > 0 ? (
          <Rotulado rotulo={t("Para quem nunca recebeu mensagem da empresa, o primeiro texto leva também esta apresentação")}>
            <Texto texto={s.apresentacao} />
          </Rotulado>
        ) : null}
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

const nomeDoNumero = (n: SequenciaDaProposta["numeros"][number] | undefined) =>
  [n?.nome, n?.telefone].filter((x, i, l) => x && l.indexOf(x) === i).join(" · ");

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
    const nome = nomeDoNumero(numero);
    const clientes = n === 1 ? t("1 cliente") : t("{n} clientes").replace("{n}", n.toLocaleString(tag));
    return (
      <div key={id ?? "nenhum"}>
        <p className="[overflow-wrap:anywhere]">
          {t("Sai pelo número")}: <span className="font-medium">{nome || (id ? t("número sem nome") : t("nenhum número escolhido"))}</span> ({clientes})
        </p>
        {!decidindo || !numero ? null : numero.mudou ? (
          <p className="text-warning-fg">{t("Este número mudou ou caiu depois que a proposta foi preparada. Quem sairia por ele fica de fora e precisa de uma proposta nova.")}</p>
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
  ...modelo
}: NaSequencia & {
  no: FlowNode;
  grafo: FlowGraph;
  passos: FlowNode[];
  mensagens: FlowNode[];
}) {
  const { t, tag } = useFormato();
  const vezes = vezesNoPasso({ nodes, edges }, n.id);
  const seguinte = nodes.find((x) => edges.some((e) => e.source === n.id && e.condition.type === "always" && e.target === x.id));
  // O motor pula a mensagem que só existe para perguntar o que o cadastro já tem.
  const podePular = n.type === "action" && seguinte?.type === "match_reply" && seguinte.config.save_to && ["skip", "confirm"].includes(seguinte.config.if_exists ?? "");
  const lugar = passos.indexOf(n);
  const { sequencia, ativos } = modelo;
  const so24h = sequencia.numeros.filter((x) => x.so_modelo_apos_24h && ativos.has(x.id) && escreveTextoLivre(n, x.id, sequencia));
  const volta = (alvo: string) => passos.findIndex((x) => x.id === alvo) <= lugar && alcanca(edges, alvo).has(n.id);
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
        <Mensagem no={n.id} config={n.config} {...modelo} />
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
      {so24h.length === 0 ? null : (
        <p className="text-warning-fg [overflow-wrap:anywhere]">
          {ativos.size === 1
            ? t("Por este número, texto que não é modelo aprovado só sai até 24 horas depois da última mensagem do cliente. Para quem está parado há mais tempo, a mensagem não chega e a sequência pode parar aqui.")
            : t("Pelo número {numero}, texto que não é modelo aprovado só sai até 24 horas depois da última mensagem do cliente. Para quem está parado há mais tempo, a mensagem não chega e a sequência pode parar aqui.")
                .replace("{numero}", () => so24h.map((x) => nomeDoNumero(x) || t("número sem nome")).join(", "))}
        </p>
      )}
      {podePular ? <p>{t("Não sai para quem já tem no cadastro a informação que o passo seguinte pede.")}</p> : null}
      {escreve(n) && vezes !== 1 ? (
        <p className="text-warning-fg">
          {vezes === null
            ? t("Pode sair várias vezes para o mesmo cliente: a sequência volta a este ponto sem um limite de vezes.")
            : t("Pode sair até {n} vezes para o mesmo cliente.").replace("{n}", vezes.toLocaleString(tag))}
        </p>
      ) : null}
      {chamaOutra ? (
        <p className="text-warning-fg">{t("O outro retorno também pode escrever para o cliente, e o texto dele não aparece aqui. Abra-o antes de aprovar.")}</p>
      ) : null}
      {saidas.length > 1 || (saidas[0] && passos[lugar + 1]?.id !== saidas[0].target)
        ? saidas.map((e) => (
            <p key={e.id} className="text-text-muted [overflow-wrap:anywhere]">
              {saidas.length > 1 ? `${nomeDoCaminho(n, e, t)}: ` : null}
              {volta(e.target)
                ? t("Volta para {passo}: o que vem de lá até aqui pode se repetir").replace("{passo}", passo(e.target))
                : `${t("Segue para")} ${passo(e.target)}`}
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

interface NaSequencia {
  sequencia: SequenciaDaProposta;
  /** Os números de quem está marcado. */
  ativos: ReadonlySet<string>;
  decidindo: boolean;
}

function Mensagem({ no, config: c, ...modelo }: NaSequencia & { no: string; config: Extract<FlowNode, { type: "action" }>["config"] }) {
  const { t, tag } = useFormato();
  const formas = (n: number) =>
    n === 1 ? t("Ver a outra versão que também pode sair") : t("Ver as outras {n} versões que também podem sair").replace("{n}", n.toLocaleString(tag));
  if (c.mode === "template") {
    return (
      <>
        <Modelo no={no} {...modelo} />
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
        {c.fallback_template_id && modelo.sequencia.modelos[no]?.saidas.length !== 0 ? (
          <Rotulado rotulo={t("Se o número só aceitar modelo, sai este no lugar")}>
            <Modelo no={no} planoB {...modelo} />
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

function Modelo({ no, planoB = false, sequencia: s, ativos, decidindo }: NaSequencia & { no: string; planoB?: boolean }) {
  const { t } = useFormato();
  const abrir = <Link href={`/app/ai/followups/${s.fluxo_id}`} className="underline underline-offset-4">{t("Abrir a sequência")}</Link>;
  if (s.estado_dos_modelos !== "iguais") {
    return (
      <p className="text-warning-fg">
        {s.estado_dos_modelos === "mudaram"
          ? t("Um modelo desta sequência mudou depois que a proposta foi preparada, e por isso o texto não aparece.")
          : t("Esta proposta é de antes de a tela guardar o texto dos modelos, e por isso ele não aparece.")}{" "}
        {decidindo ? `${t("Se você aprovar, ela volta com o texto de agora para você ler, e nada sai antes disso.")} ` : null}
        {abrir}
      </p>
    );
  }
  const todas = s.modelos[no]?.saidas ?? [];
  const dosMarcados = todas.filter((x) => x.canais.some((c) => ativos.has(c)));
  const saidas = dosMarcados.length > 0 ? dosMarcados : todas;
  if (saidas.length === 0) return <p>{t("Não dá para mostrar aqui: abra a sequência.")} {abrir}</p>;
  return (
    <>
      {saidas.map((x) => (
        <div key={x.canais.join()} className="space-y-1">
          {saidas.length > 1 ? (
            <p className="text-xs text-text-muted [overflow-wrap:anywhere]">
              {t("Pelo número")} {x.canais.map((c) => nomeDoNumero(s.numeros.find((n) => n.id === c)) || t("número sem nome")).join(", ")}
            </p>
          ) : null}
          {x.texto ? <Textos textos={[x.texto]} outras={String} /> : null}
          {x.arquivos.length > 0 ? <p>{t("Vai junto")}: {x.arquivos.map((a) => t(ARQUIVO[a])).join(", ")}</p> : null}
          {x.recusa ? (
            <p className="text-warning-fg">
              {t(RECUSA_DO_MODELO[x.recusa])}{" "}
              {planoB
                ? t("Se ele for preciso, nada sai e a sequência para aqui: as mensagens seguintes também não saem.")
                : t("Esta mensagem não sai, e a sequência para aqui: as seguintes também não saem.")}
            </p>
          ) : x.usa_cadastro ? (
            <p>{t("Se faltar um desses dados no cadastro do cliente, esta mensagem não sai e a sequência dele para aqui.")}</p>
          ) : null}
        </div>
      ))}
      {saidas.some((x) => !x.recusa) ? (
        <p className="text-xs text-text-muted">{t("O texto do modelo é lido na hora do envio: se alguém editar o modelo depois da aprovação, sai o texto novo.")}</p>
      ) : null}
    </>
  );
}
