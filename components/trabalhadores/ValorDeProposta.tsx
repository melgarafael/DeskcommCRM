"use client";

import { createContext, useContext, type ReactNode } from "react";

import { NODE_VISUALS } from "@/app/app/ai/followups/[id]/_components/nodes/nodeVisuals";
import { useAuth } from "@/hooks/auth/AuthProvider";
import {
  conditionCheckSchema,
  flowGraphSchema,
  type ConditionCheck,
  type FlowNode,
} from "@/lib/followup/graph-schema";
import { FAIXAS_DA_NOTA, RAMOS_RESERVADOS, fraseDaCondicao } from "@/lib/followup/vocabulario";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalogo";
import { formatCents } from "@/lib/money";
import { rotuloDoMotivoDePerda } from "@/lib/schemas/leads";
import { FUSOS_OFERECIDOS, cidadeDoFuso } from "@/lib/tempo/fusos";
import type { CampoDeProposta, ItemDaProposta, PropostaDetalhe } from "@/lib/trabalhadores/respostas";
import { variavelDoCatalogo } from "@/lib/variaveis/catalogo";

import { nomeDoDia } from "./CamposDoGatilho";
import { dataHora, dia, duracao } from "./formatos";
import { Detalhes, useFormato } from "./pecas";
import { RetornoNoTempo, nomeDoCaminho } from "./RetornoNoTempo";
import { CAMPO, VALOR_DO_CAMPO, campoConhecido } from "./rotulos";
import { VAZIO, completar, completarPasso, padraoDaEtapa, pedidosDentro, type ItemNaTela } from "./vazios";

/** O nome de cada id do conteúdo, quando o servidor manda. */
export const NomesDaProposta = createContext<NonNullable<PropostaDetalhe["nomes"]>>({});

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const INSTANTE = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/;
const CAPACIDADES = ["tool_ids", "operator_tool_ids", "capacidades", "ferramentas_adicionar", "ferramentas_remover"];
const MOTIVOS_DA_PERDA = ["motivo_da_perda", "lost_reason"];
const FUSOS = ["fuso", "timezone"];
/** A etapa pode vir pela identificação que a própria proposta deu a ela. */
const ETAPAS_DA_PROPOSTA = ["etapa_da_planta", "etapa", "depois_de"];

/** O id e o código do sistema não dizem nada a quem aprova. */
export const useNomeDaCapacidade = () => {
  const { t } = useFormato();
  return (id: string) => {
    const conhecida = TOOL_CATALOG.find((c) => c.name === id);
    return conhecida ? t(conhecida.rotulo) : t("Capacidade de outro sistema");
  };
};

/** Campo que a tela ainda não conhece leva o próprio nome junto, para dois deles não parecerem o mesmo. */
export function useNomeDoCampo() {
  const { t } = useFormato();
  return (campo: string) => {
    const nome = t(campoConhecido(campo));
    return Object.hasOwn(CAMPO, campo) ? nome : `${nome} (${campo.replaceAll("_", " ")})`;
  };
}

/** O ritmo do lote em uma frase. `null`: não é só isso que ele traz, e então aparece campo por campo. */
function useRitmo() {
  const { t, tag } = useFormato();
  return (campo: string, valor: CampoDeProposta): string | null => {
    if (campo !== "ritmo" || typeof valor !== "object" || valor === null || Array.isArray(valor)) return null;
    const { por_dia, hora_inicio, hora_fim, fuso, ...resto } = valor;
    if (typeof por_dia !== "number" || typeof hora_inicio !== "number" || typeof hora_fim !== "number") return null;
    if (typeof fuso !== "string" || Object.keys(resto).length > 0) return null;
    const cidade = FUSOS_OFERECIDOS.find((f) => f.codigo === fuso);
    return t("Até {n} por dia em cada número, das {a}h às {b}h, no horário de {cidade}")
      .replace("{n}", por_dia.toLocaleString(tag))
      .replace("{a}", String(hora_inicio))
      .replace("{b}", String(hora_fim))
      .replace("{cidade}", cidade ? t(cidade.rotulo) : cidadeDoFuso(fuso));
  };
}

/** A cobrança do negócio nasce na moeda da empresa. Sem saber qual é, só o número. */
function useDinheiro() {
  const { tag } = useFormato();
  const moeda = useAuth().activeOrg?.currency;
  return (centavos: number) =>
    moeda ? formatCents(centavos, moeda) : (centavos / 100).toLocaleString(tag, { minimumFractionDigits: 2 });
}

/** A cobrança mensal em uma frase, para a linha de cada negócio dizer o valor dele. */
function useCobranca() {
  const { t, tag } = useFormato();
  const dinheiro = useDinheiro();
  return (campo: string, valor: CampoDeProposta): string | null => {
    if (campo !== "cobranca_mensal" || typeof valor !== "object" || valor === null || Array.isArray(valor)) return null;
    const { valor_cents, dia_do_mes, ate, ...resto } = valor;
    if (typeof valor_cents !== "number" || typeof dia_do_mes !== "number" || Object.keys(resto).length > 0) return null;
    if (ate !== null && typeof ate !== "string") return null;
    const frase = ate
      ? t("{valor} por mês, no dia {n}, até {data}").replace("{data}", dia(ate, tag))
      : t("{valor} por mês, no dia {n}, sem data para acabar");
    return frase.replace("{valor}", () => dinheiro(valor_cents)).replace("{n}", String(dia_do_mes));
  };
}

function useNumero() {
  const { t, tag } = useFormato();
  const dinheiro = useDinheiro();
  return (valor: number, campo: string) => {
    if (campo === "valor_cents") return dinheiro(valor);
    if (campo === "dow" || campo === "weekdays") return nomeDoDia(valor, tag);
    if (campo.endsWith("_ms")) {
      return valor < 60_000 ? t("{n} s").replace("{n}", (valor / 1000).toLocaleString(tag)) : duracao(valor / 1000, t);
    }
    // O servidor conta a fila a partir de zero.
    return (campo === "vaga" ? valor + 1 : valor).toLocaleString(tag);
  };
}

function useTexto() {
  const { t, tag, fuso } = useFormato();
  const nomes = useContext(NomesDaProposta);
  const capacidade = useNomeDaCapacidade();
  return (valor: string, campo: string): string => {
    if (ID.test(valor)) return nomes[valor] ?? t("Item escolhido");
    if (/^\d{4}-\d\d-\d\d$/.test(valor)) return dia(valor, tag);
    if (INSTANTE.test(valor)) return dataHora(valor, tag, fuso);
    if (CAPACIDADES.includes(campo)) return capacidade(valor);
    if (ETAPAS_DA_PROPOSTA.includes(campo)) return nomes[valor] ?? valor;
    if (FUSOS.includes(campo)) {
      const cidade = FUSOS_OFERECIDOS.find((f) => f.codigo === valor);
      return cidade ? t(cidade.rotulo) : cidadeDoFuso(valor);
    }
    if (MOTIVOS_DA_PERDA.includes(campo)) {
      // Motivo que a empresa cadastrou é texto dela: não se traduz.
      return rotuloDoMotivoDePerda(valor) === valor ? valor : t(rotuloDoMotivoDePerda(valor));
    }
    const lista = Object.hasOwn(VALOR_DO_CAMPO, campo) ? VALOR_DO_CAMPO[campo]! : null;
    if (lista) {
      return Object.hasOwn(lista, valor)
        ? t(lista[valor]!)
        : t("Opção que esta tela ainda não conhece ({codigo})").replace("{codigo}", () => valor);
    }
    return valor;
  };
}

/** Vazio, no campo, quer dizer o que o código faz com ele. `undefined` é outra coisa: deste lado o campo não existe. */
function useVazio() {
  const { t } = useFormato();
  return (valor: CampoDeProposta | undefined, campo: string): string | null => {
    if (valor === undefined) return t("nada");
    const lista = typeof valor === "object" && valor !== null;
    if (valor !== null && valor !== "" && !(lista && Object.keys(valor).length === 0)) return null;
    const frase = Object.hasOwn(VAZIO, campo) ? VAZIO[campo]! : "nada";
    return t(typeof frase === "string" ? frase : lista ? frase.lista : frase.nulo);
  };
}

const DADO = "dado do cadastro";
const MARCA = "{valor}";
/** A condição em uma frase, com o valor que ela compara já em palavras. */
function useCondicao() {
  const { t } = useFormato();
  const texto = useTexto();
  const doCampo = (c: ConditionCheck): string => {
    const v = String(c.value);
    if (c.field === "lead_stage") return texto(v, "stage_id");
    if (c.field === "lost_reason") return texto(v, "lost_reason");
    if (c.field === "ai_probability_band" && Object.hasOwn(FAIXAS_DA_NOTA, v)) return t(FAIXAS_DA_NOTA[v as keyof typeof FAIXAS_DA_NOTA]);
    if (c.field === "last_outcome" && Object.hasOwn(RAMOS_RESERVADOS, v)) return t(RAMOS_RESERVADOS[v as keyof typeof RAMOS_RESERVADOS]);
    return v;
  };
  return (c: ConditionCheck): string => {
    // Um dia, hoje e sim ou não têm frase própria; nas outras o valor entra no lugar da marca, depois de traduzir.
    const contado = (c.field === "steps_taken" && c.op !== "contains") || c.field === "lead_date";
    const inteira = c.field === "task_status" || (contado && [0, 1].includes(Number(c.value)));
    const frase = t(fraseDaCondicao(c.field, c.op, inteira ? c.value : MARCA, { etapa: (id) => id })).replace(MARCA, () => doCampo(c));
    const nome = c.label ? `${c.label}: ` : "";
    return `${nome}${frase}${c.key ? ` (${c.key})` : ""}`;
  };
}

/** De onde vem, ou para onde vai, um dado do cadastro. */
function useDado() {
  const { t } = useFormato();
  return (v: { [campo: string]: CampoDeProposta }): string => {
    if (v.kind !== "variavel") {
      const nome = t(VALOR_DO_CAMPO.kind![String(v.kind)] ?? "Informação do cadastro");
      return typeof v.key === "string" ? `${nome} (${v.key})` : nome;
    }
    const chave = String(v.chave);
    if (chave.startsWith("lead.")) return `${t("Campo do negócio")} (${chave.slice("lead.".length)})`;
    const conhecida = variavelDoCatalogo(chave);
    // O modo de escrever a variável não interessa a quem aprova.
    return conhecida ? t(conhecida.descricao).replace(/\s*\([^()]*\{\{[^()]*\)/, "") : `${t("Informação do cadastro")} (${chave})`;
  };
}

/** Cabe em uma linha de lista. Acima disso a linha avisa e manda abrir, em vez de cortar o texto. */
const LINHA = 120;

/** O valor em uma linha de texto, ou `null` quando ele só se lê aberto. */
export function useValorEmLinha() {
  const { t } = useFormato();
  const vazio = useVazio();
  const numero = useNumero();
  const texto = useTexto();
  const ritmo = useRitmo();
  const cobranca = useCobranca();
  return (valor: CampoDeProposta | undefined, campo: string): string | null => {
    const semValor = vazio(valor, campo);
    if (semValor !== null || valor === null || valor === undefined) return semValor;
    if (typeof valor === "boolean") return valor ? t("Sim") : t("Não");
    if (typeof valor === "number") return numero(valor, campo);
    if (typeof valor !== "string") return ritmo(campo, valor) ?? cobranca(campo, valor);
    const lido = texto(valor, campo);
    return lido.length > LINHA || lido.includes("\n") ? null : lido;
  };
}

/** Os campos que o item cita, antes ou depois. */
export const camposDoItem = (i: Pick<ItemDaProposta, "antes" | "depois">) => [
  ...new Set([...Object.keys(i.antes ?? {}), ...Object.keys(i.depois ?? {})]),
];
/** Campo que só existe no antes é o retrato de quando a proposta foi preparada: nada nele muda. */
export const soRetrato = (i: Pick<ItemDaProposta, "depois">, campo: string) => i.depois !== null && !Object.hasOwn(i.depois, campo);

/** O nome que a própria proposta dá ao que ela cria: o servidor só nomeia o que já existe. */
const campoDoNome = (i: Pick<ItemDaProposta, "acao" | "alvo_rotulo" | "depois">) =>
  i.acao === "criar" && !i.alvo_rotulo
    ? ["nome", "name", "titulo"].find((c) => typeof i.depois?.[c] === "string" && i.depois[c] !== "")
    : undefined;
export const nomeDoItem = (i: Pick<ItemDaProposta, "acao" | "alvo_rotulo" | "depois">): string | null => {
  const campo = campoDoNome(i);
  return i.alvo_rotulo ?? (campo ? String(i.depois![campo]) : null);
};
/** Os campos, menos o que já é o título do item. */
export const camposAlemDoNome = (i: ItemDaProposta) => camposDoItem(i).filter((c) => c !== campoDoNome(i));

/** No que está sendo criado, campo sem antes não tem com o que comparar: mostra só o valor. */
const semAntes = (i: Pick<ItemDaProposta, "acao" | "antes">, campo: string) =>
  ["criar", "criar_tarefa", "inscrever"].includes(i.acao) && !Object.hasOwn(i.antes ?? {}, campo);

function useTituloDoPadrao() {
  const { t, tag } = useFormato();
  return (campos: number) =>
    campos === 1
      ? t("Também fica assim (padrão do sistema): 1 item")
      : t("Também fica assim (padrão do sistema): {n} itens").replace("{n}", campos.toLocaleString(tag));
}

/** O que ninguém pediu e vale assim mesmo: fechado, mas dito e contado. */
export function Padrao({ campos, children }: { campos: number; children: ReactNode }) {
  const titulo = useTituloDoPadrao();
  if (campos === 0) return null;
  return <Detalhes titulo={titulo(campos)}>{children}</Detalhes>;
}

/** O item criado em poucas linhas. O que não cabe é citado pelo nome, com o aviso de abrir: nada some calado. */
export function Essencial({ item: i }: { item: ItemNaTela }) {
  const { t, tag } = useFormato();
  const emLinha = useValorEmLinha();
  const nomeDoCampo = useNomeDoCampo();
  const tituloDoPadrao = useTituloDoPadrao();
  const comNumero = (frase: string, n: number) => frase.replace("{n}", n.toLocaleString(tag));
  const valorCurto = (campo: string, valor: CampoDeProposta | undefined): string => {
    const linha = emLinha(valor, campo);
    if (linha !== null) return linha;
    if (typeof valor === "string") return t("abra para ler o texto");
    if (campo === "grafo") {
      const lido = flowGraphSchema.safeParse(valor);
      const mensagens = lido.success ? lido.data.nodes.filter((n) => n.type === "action").length : 0;
      if (mensagens === 0) return t("abra para ver");
      return mensagens === 1 ? t("1 mensagem para o cliente, abra para ler") : comNumero(t("{n} mensagens para o cliente, abra para ler"), mensagens);
    }
    if (Array.isArray(valor)) {
      const nomes = valor.map((v) => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v.nome ?? v.name) : emLinha(v, campo)));
      const lista = nomes.join(", ");
      if (nomes.some((n) => typeof n !== "string") || lista.length > LINHA)
        return valor.length === 1 ? t("1 item, abra para ver") : comNumero(t("{n} itens, abra para ver"), valor.length);
      return valor.some((v) => typeof v === "object") ? `${lista} (${t("abra para ver")})` : lista;
    }
    return t("abra para ver");
  };
  const texto = (campo: string): string => {
    const valor = i.depois?.[campo];
    if (campo !== "grafo" && emLinha(valor, campo) === null && typeof valor === "object" && valor !== null && !Array.isArray(valor)) {
      const partes = Object.entries(completar(campo, valor)).map(([c, v]) => `${nomeDoCampo(c)}: ${emLinha(v, c) ?? t("abra para ver")}`);
      if (partes.join("; ").length <= 2 * LINHA) return partes.join("; ");
    }
    return `${nomeDoCampo(campo)}: ${valorCurto(campo, valor)}`;
  };
  const padrao = i.padrao ?? [];
  return (
    <>
      {camposAlemDoNome(i)
        .filter((c) => !padrao.includes(c))
        .map((c) => (
          <span key={c} className="block [overflow-wrap:anywhere]">
            {texto(c)}
          </span>
        ))}
      {padrao.length > 0 ? <span className="block">{tituloDoPadrao(padrao.length)}</span> : null}
    </>
  );
}

/** O item inteiro: primeiro o que foi pedido, depois o padrão do sistema. */
export function CamposDoItem({ item }: { item: ItemNaTela }) {
  const todos = camposAlemDoNome(item);
  const padrao = todos.filter((c) => item.padrao?.includes(c));
  return (
    <>
      <RetornoNoTempo item={item} />
      <Campos item={item} campos={todos.filter((c) => !padrao.includes(c))} />
      <Padrao campos={padrao.length}>
        <div className="space-y-3">
          <Campos item={item} campos={padrao} />
        </div>
      </Padrao>
    </>
  );
}

/** O antes e o depois, campo por campo. No que é criado, só o rótulo e o valor. */
export function Campos({ item: i, campos }: { item: Pick<ItemDaProposta, "acao" | "antes" | "depois" | "pedidos">; campos: string[] }) {
  const { t } = useFormato();
  const nomeDoCampo = useNomeDoCampo();
  return campos.map((campo) => semAntes(i, campo) ? (
    <div key={campo} className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[11rem_minmax(0,1fr)]">
      <p className="text-xs font-medium text-text-muted sm:pt-0.5">{nomeDoCampo(campo)}</p>
      <div className="min-w-0">
        <Valor valor={i.depois?.[campo]} campo={campo} pedidos={pedidosDentro(i.pedidos, campo)} />
      </div>
    </div>
  ) : (
    <div key={campo} className="space-y-1 text-sm">
      <p className="text-xs font-medium text-text-muted">{nomeDoCampo(campo)}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {soRetrato(i, campo) ? (
          <Lado rotulo={t("Como estava")} campo={campo} valor={i.antes?.[campo]} />
        ) : (
          <>
            <Lado rotulo={t("Antes")} campo={campo} valor={i.antes?.[campo]} />
            <Lado rotulo={t("Depois")} campo={campo} valor={i.depois?.[campo]} pedidos={pedidosDentro(i.pedidos, campo)} destaque />
          </>
        )}
      </div>
    </div>
  ));
}

export function Lado({
  rotulo,
  campo,
  valor,
  pedidos,
  destaque,
}: {
  rotulo: string;
  campo: string;
  valor: CampoDeProposta | undefined;
  pedidos?: readonly string[];
  destaque?: boolean;
}) {
  return (
    <div className={`rounded-md border p-3 ${destaque ? "border-accent bg-accent-soft" : "border-border"}`}>
      <p className="text-xs text-text-muted">{rotulo}</p>
      <Valor valor={valor} campo={campo} pedidos={pedidos} />
    </div>
  );
}

export function Valor({
  valor,
  campo = "",
  pedidos,
}: {
  valor: CampoDeProposta | undefined;
  campo?: string;
  /** O que foi pedido aqui dentro: não se recolhe. */
  pedidos?: readonly string[];
}) {
  const { t, tag } = useFormato();
  const vazio = useVazio();
  const numero = useNumero();
  const texto = useTexto();
  const ritmo = useRitmo();
  const cobranca = useCobranca();
  const condicao = useCondicao();
  const dado = useDado();
  const nomeDoCampo = useNomeDoCampo();
  /** Nestes dois a chave é dado, não campo: o dia da semana e a variável do modelo. */
  const nomeDaChave = (chave: string) => {
    if (campo === "horario_por_dia" && /^[0-6]$/.test(chave)) return nomeDoDia(Number(chave), tag);
    if (campo === "template_values") return t("Variável {n}").replace("{n}", () => chave);
    return nomeDoCampo(chave);
  };
  const semValor = vazio(valor, campo);
  if (semValor !== null || valor === null || valor === undefined) return <p className="text-text-muted">{semValor}</p>;
  if (typeof valor === "boolean") return <p>{valor ? t("Sim") : t("Não")}</p>;
  if (typeof valor === "number") return <p>{numero(valor, campo)}</p>;
  if (typeof valor === "string") return <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{texto(valor, campo)}</p>;
  if (Array.isArray(valor)) {
    return (
      <ul className="list-disc space-y-1 pl-4">
        {valor.map((v, i) => (
          <li key={i}>
            <Valor valor={v} campo={campo} pedidos={pedidosDentro(pedidos, i)} />
          </li>
        ))}
      </ul>
    );
  }
  if (campo === "grafo") return <Passos grafo={valor} />;
  const frase = ritmo(campo, valor) ?? cobranca(campo, valor);
  if (frase) return <p>{frase}</p>;
  const checagem = campo === "checks" ? conditionCheckSchema.safeParse(valor) : null;
  if (checagem?.success) return <p>{condicao(checagem.data)}</p>;
  // Aqui `kind` não é o começo de um retorno: é o lugar do dado.
  if (campo === "save_to" || campo === DADO) return <p>{dado(valor)}</p>;
  const pares = Object.entries(completar(campo, valor));
  const padrao = campo === "etapas" ? padraoDaEtapa(valor, pedidos) : [];
  const lista = (quais: typeof pares) => (
    <dl className="space-y-1">
      {quais.map(([chave, v]) => (
        <div key={chave}>
          <dt className="text-xs text-text-muted">{nomeDaChave(chave)}</dt>
          <dd>
            <Valor valor={v} campo={campo === "template_values" ? DADO : chave} />
          </dd>
        </div>
      ))}
    </dl>
  );
  const doPadrao = pares.filter(([chave]) => padrao.includes(chave));
  return (
    <>
      {lista(pares.filter(([chave]) => !padrao.includes(chave)))}
      <Padrao campos={doPadrao.length}>{lista(doPadrao)}</Padrao>
    </>
  );
}

/** A ligação entre passos usa códigos internos: a tela mostra para onde cada caminho segue. */
const semCodigos = (valor: unknown): CampoDeProposta =>
  JSON.parse(JSON.stringify(valor, (chave, v) => (chave === "id" ? undefined : v))) as CampoDeProposta;

/** A configuração de um passo como a tela a mostra. A condição sobre uma tarefa aponta o passo que a criou. */
export function configNaTela(n: FlowNode, nodes: readonly FlowNode[], passo: (id: string) => string): { [campo: string]: CampoDeProposta } {
  const criadora = (c: ConditionCheck) => (nodes.some((x) => x.id === c.key) ? passo(c.key!) : undefined);
  const config = "checks" in n.config
    ? { ...n.config, checks: n.config.checks.map((c) => (c.field === "task_status" ? { ...c, key: criadora(c) } : c)) }
    : n.config;
  return completarPasso(n.type, semCodigos(config) as { [campo: string]: CampoDeProposta });
}

/** Os passos do retorno na ordem em que foram escritos, cada um com tudo o que ele grava e para onde segue. */
function Passos({ grafo }: { grafo: CampoDeProposta }) {
  const { t } = useFormato();
  const lido = flowGraphSchema.safeParse(grafo);
  if (!lido.success) return <p>{t("Os passos não puderam ser mostrados. Peça um ajuste antes de aprovar.")}</p>;
  const { nodes, edges, settings } = lido.data;
  // Só roteiro de atendimento repete pergunta, e a leitura do esquema põe o número sozinha: aqui ele não faz nada.
  const { max_tentativas_pergunta: _repete, ...ajustes } = settings ?? {};
  const passo = (id: string) => t("passo {n}").replace("{n}", String(nodes.findIndex((n) => n.id === id) + 1));
  return (
    <>
      <ol className="list-decimal space-y-3 pl-4">
        {nodes.map((n) => {
          const saidas = edges.filter((e) => e.source === n.id);
          const config = configNaTela(n, nodes, passo);
          return (
            <li key={n.id}>
              <p className="text-xs text-text-muted [overflow-wrap:anywhere]">
                {n.label === NODE_VISUALS[n.type].defaultLabel
                  ? t(NODE_VISUALS[n.type].defaultLabel)
                  : `${t(NODE_VISUALS[n.type].defaultLabel)}: ${n.label}`}
              </p>
              {Object.keys(config).length > 0 ? <Valor valor={config} campo="passo" /> : null}
              {saidas.map((e) => (
                <p key={e.id} className="text-text-muted">
                  {saidas.length > 1 ? `${nomeDoCaminho(n, e, t)}: ` : null}
                  {t("Segue para")} {passo(e.target)}
                </p>
              ))}
            </li>
          );
        })}
      </ol>
      {Object.keys(ajustes).length > 0 ? <Valor valor={semCodigos({ settings: ajustes })} campo="grafo_ajustes" /> : null}
    </>
  );
}
