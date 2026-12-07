"use client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { DragDropContext, Draggable, Droppable, type DropResult } from "@hello-pangea/dnd";
import { format } from "date-fns";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useAgentMapping,
  type EtapaDoFunil,
  type MapaDoAgente,
} from "@/hooks/pipelines/useAgentMapping";
import {
  useArquivarEtapa,
  useCriarEtapa,
  useEditarEtapa,
  type PatchDeEtapa,
} from "@/hooks/pipelines/useStages";
import { useAgentsList } from "@/hooks/ai/useAgents";
import { useTaxasDasEtapas } from "@/hooks/pipelines/useWinRates";
import { LEAD_STAGES, type LeadStage } from "@/lib/agent-engine/agent/lead-state";
import { ApiError } from "@/lib/api/types";
import { ROTULO_DO_PASSO } from "@/lib/leads/agent-mapping";
import { TETO_DA_DESCRICAO_DA_ETAPA } from "@/lib/leads/stage-editing";
import type { TaxaDaEtapa } from "@/lib/metrics/taxa-da-etapa";
import { Archive, CaretDown, CaretUp, DragHandle, Plus, Warning } from "@/lib/ui/icons";
import { SeloDeAutoria } from "@/components/operacao/SeloDeAutoria";
import { CorDaEtapa } from "./_cor-da-etapa";
import { useT } from "@/hooks/i18n/useT";

import { mensagemDeErro } from "./_mapping";

/**
 * Onde o dono do negócio transforma o funil que veio de fábrica no funil dele.
 *
 * ⚠️ ESTA TELA EXISTE PORQUE O SISTEMA JÁ DECIDE POR QUEM INSTALA. O gatilho
 * `trg_seed_default_pipeline_for_org` semeia um funil de e-commerce em TODA
 * organização criada — uma clínica abre o produto e vê "Carrinho abandonado",
 * "Aguardando pagamento", "Em separacao". Até aqui não havia tela, rota nem
 * action que renomeasse, criasse ou tirasse uma etapa do quadro.
 *
 * ⚠️ AS REGRAS SÃO DA API; AQUI SÓ HÁ REFLEXO. Nada nesta tela recalcula o que
 * `lib/leads/stage-editing.ts` já decide — quando a operação é impossível, quem
 * diz é o servidor, e a frase dele (escrita para leigo, citando o nome da etapa)
 * vai inteira para a tela. O que a tela faz por conta própria é só o que ela
 * pode saber antes de perguntar: não OFERECER um destino que a API recusaria
 * (etapa de fechamento ou de perda receberia negócios e os daria por encerrados)
 * e avisar ANTES que marcar o fechamento aqui o tira de lá.
 *
 * ⚠️ ARQUIVAR É O ÚNICO "REMOVER" QUE EXISTE, e não é eufemismo:
 * `crm_leads_stage_id_fkey` é `ON DELETE RESTRICT` — o histórico dos negócios
 * aponta para a etapa e apagá-la levaria o histórico junto.
 */

/** A âncora desta seção. O mapeamento linka para cá quando aponta uma lacuna do funil. */
export const ancoraDasEtapas = (pipelineId: string) => `etapas-${pipelineId}`;

/** O papel de uma etapa no desfecho do negócio. `nenhum` é a maioria das colunas. */
export type Papel = "nenhum" | "won" | "lost";

/**
 * ⚠️ OS RÓTULOS SÓ FAZEM SENTIDO SOB O CABEÇALHO DA COLUNA («O que acontece
 * nesta coluna»), e é assim que foram escritos. A primeira versão dizia
 * «Nenhuma das duas» — correto em relação ao parágrafo do topo, e ilegível na
 * linha: um seletor solto dizendo "nenhuma das duas" faz o dono da clínica
 * perguntar "das duas o quê?". Se o cabeçalho sair, estes textos saem junto.
 */
const ROTULO_DO_PAPEL: Readonly<Record<Papel, string>> = {
  nenhum: "Nada especial",
  won: "Aqui o cliente fecha",
  lost: "Aqui o cliente desiste",
};

/** O valor do seletor de agente da etapa que quer dizer "nenhum" (o Select não aceita vazio). */
const SEM_AGENTE = "__roteador__";

export function papelDaEtapa(etapa: EtapaDoFunil): Papel {
  if (etapa.is_won) return "won";
  if (etapa.is_lost) return "lost";
  return "nenhum";
}

/**
 * O papel escolhido traduzido no corpo do PATCH.
 *
 * ⚠️ SÓ O QUE MUDA VIAJA. Mandar `is_lost: false` numa etapa que já não é de
 * perda faria a API validar uma desmarcação que ninguém pediu — e ela recusa
 * desmarcação (o funil precisa de uma etapa de perda). O campo do papel que a
 * etapa ABANDONA entra de propósito: sem ele, virar a etapa de perda em etapa de
 * fechamento pediria "ganho e perda ao mesmo tempo".
 */
export function patchDePapel(etapa: EtapaDoFunil, papel: Papel): PatchDeEtapa {
  const patch: PatchDeEtapa = {};
  const querWon = papel === "won";
  const querLost = papel === "lost";
  if (etapa.is_won !== querWon) patch.is_won = querWon;
  if (etapa.is_lost !== querLost) patch.is_lost = querLost;
  return patch;
}

/**
 * As etapas que podem receber os negócios de uma que está sendo arquivada.
 *
 * ⚠️ FECHAMENTO E PERDA FICAM DE FORA, e o motivo é grave o bastante para não
 * ser detalhe de lista: `fn_crm_lead_close_on_stage` fecha o negócio pelo
 * estágio. Mandar N negócios para a etapa de fechamento os marcaria como
 * vendidos, com data de fechamento — receita mexida por alguém arrumando o
 * quadro. A API recusa; a tela nem oferece, porque oferecer é convidar ao erro.
 */
export function destinosPossiveis(etapas: EtapaDoFunil[], etapaId: string): EtapaDoFunil[] {
  return etapas.filter((e) => e.id !== etapaId && !e.is_won && !e.is_lost);
}

/**
 * O vizinho da ESQUERDA depois de levar a etapa da casa `de` para a casa `para`
 * (`null` = primeira coluna) — a única conta que o arrasto e as setas fazem (#4802).
 *
 * É o que o PATCH espera: quem solta a coluna sabe onde ela vai parar, não qual
 * fração de `position` isso vira. A conta é feita na lista SEM a etapa movida,
 * porque é assim que a API mede (`ativas` sem o alvo em `stage-operations.ts`):
 * na lista que ainda a contém, descer "depois da vizinha de baixo" e subir
 * "depois de quem estava duas casas atrás" seriam dois casos; aqui é um só.
 */
export function vizinhoAoSoltar(etapas: EtapaDoFunil[], de: number, para: number): string | null {
  const semAMovida = etapas.filter((_, j) => j !== de);
  return semAMovida[para - 1]?.id ?? null;
}

/** O vizinho da ESQUERDA depois de mover a etapa uma casa, pelas setas. */
export function vizinhoAoMover(
  etapas: EtapaDoFunil[],
  i: number,
  direcao: "subir" | "descer",
): string | null {
  return vizinhoAoSoltar(etapas, i, direcao === "subir" ? i - 1 : i + 1);
}

/** Passo do assistente que cada etapa representa — `mapeamento` do avesso. */
function passoPorEtapa(mapa: MapaDoAgente): Map<string, LeadStage> {
  const m = new Map<string, LeadStage>();
  for (const passo of LEAD_STAGES) {
    const id = mapa[passo];
    if (id) m.set(id, passo);
  }
  return m;
}

/** "1 negócio", "4 negócios" — a tela recompõe a frase, então pluraliza como o servidor. */
export function contagemDeNegocios(
  n: number,
  t: (texto: string) => string = (texto) => texto,
): string {
  return `${n} ${n === 1 ? t("negócio") : t("negócios")}`;
}

/**
 * O que o 422 do arquivamento diz sobre o caso — contagem e QUAL regra recusou.
 *
 * ⚠️ `precisaDestino` VEM DO SERVIDOR, não é re-derivado aqui. A tela troca essa
 * recusa específica por uma pergunta; decidir isso por conta própria ("tem
 * negócio e não é de ganho/perda") faria qualquer recusa NOVA sobre uma etapa
 * comum com negócios sumir atrás da pergunta.
 */
function casoDoErro(e: unknown): { negocios: number | null; precisaDestino: boolean } {
  const d = e instanceof ApiError ? (e.details as Record<string, unknown> | undefined) : undefined;
  return {
    negocios: typeof d?.negocios === "number" ? d.negocios : null,
    precisaDestino: d?.precisa_destino === true,
  };
}

/** O que o painel de arquivamento está esperando do usuário. */
type Arquivamento = {
  etapaId: string;
  /** `null` enquanto a tela ainda não perguntou ao servidor quantos negócios há. */
  negocios: number | null;
  destino: string | null;
  erro: string | null;
};

/**
 * As larguras das colunas, em UM lugar só.
 *
 * O cabeçalho e a linha precisam medir igual — divergência faz cada rótulo
 * nomear a coluna errada, e nenhum teste pega isso (a prova mede o alinhamento
 * no navegador, mas só depois de alguém rodá-la). Constante compartilhada torna
 * a divergência impossível em vez de indetectável.
 */
// ⚠️ AS CLASSES SÃO LITERAIS INTEIRAS, com o prefixo `sm:` incluído: o Tailwind
// varre o texto-fonte, então `sm:${...}` montado por interpolação NÃO gera CSS.
// E o prefixo é o certo de qualquer jeito — no celular a linha empilha e largura
// fixa espremeria os controles.
const LARGURA = {
  // A alça do arrasto e o número da coluna. Sem `sm:` de propósito: no celular
  // a linha empilha e os dois continuam juntos, em cima de tudo.
  posicao: "w-12",
  chance: "sm:w-[124px]",
  ordem: "sm:w-[76px]",
  papel: "sm:w-56",
  arquivar: "sm:w-[104px]",
} as const;

/**
 * O texto de cada rótulo, em UM lugar só — porque ele aparece em DOIS.
 *
 * No desktop, como cabeçalho de coluna; no celular, em cima de cada controle da
 * linha empilhada. Duas cópias divergiriam e o celular ficaria com o texto
 * antigo, que é exatamente o defeito que estes rótulos existem para consertar.
 */
export const ROTULO = {
  nome: "Nome da coluna (clique para renomear)",
  chance: "Chance de fechamento (0 a 100)",
  ordem: "Ordem",
  papel: "O que acontece nesta coluna",
  /**
   * #4836 — o campo que faltava: o agente já LIA `crm_stages.description`
   * (`crm_list_stages`), mas nenhuma tela escrevia nele. A frase diz QUEM lê o
   * texto, porque "critério" sozinho parece nota interna.
   */
  criterio: "Critério da etapa (quando um negócio entra aqui)",
} as const;

/** A ajuda curta abaixo do campo — o que o assistente faz com o texto. */
export const AJUDA_DO_CRITERIO =
  "O assistente lê este texto para decidir quando mover o negócio para esta etapa.";

/**
 * A frase da taxa histórica (issue #1753) — a CONTAGEM com a amostra à vista.
 *
 * Três formas, e as três são honestas com o que a conta sabe:
 *
 * - `total: 0` → «sem dados». NUNCA «0%»: zero porcento afirmaria «já
 *   passaram 20 e nenhum fechou», que é o oposto do silêncio — e é o número
 *   que a previsão usaria para derrubar a etapa para perto de perda.
 * - com amostra pequena → a fração aparece (é dado), mas o convite não: com 7
 *   casos, arredondar é chute com cara de regra (`MINIMO_DE_CASOS`).
 * - com amostra suficiente → a fração e a régua, para quem opera decidir.
 *
 * O `ganhos`/`total` sai daqui como frase, não como «40%» solto: toda medida
 * publicada vem com a amostra (doutrina `sistema-vivo`, §medida do propósito).
 */
export function fraseDaTaxa(
  taxa: TaxaDaEtapa,
  t: (texto: string) => string = (texto) => texto,
): string {
  if (taxa.total === 0 || taxa.percentual === null) {
    return t("Sem dados no período — nenhum negócio encerrado passou por esta etapa.");
  }
  const passaram = `${contagemDeNegocios(taxa.total, t)} ${
    taxa.total === 1
      ? t("encerrado passou por esta etapa")
      : t("encerrados passaram por esta etapa")
  }`;
  const fechamento = `${taxa.ganhos} ${
    taxa.ganhos === 1 ? t("foi ganho") : t("foram ganhos")
  } (${taxa.percentual}%)`;
  const veredito = taxa.sugestao === null ? ` ${t("Poucos casos para sugerir.")}` : "";
  return `${passaram}; ${fechamento}.${veredito}`;
}

/**
 * A ORIGEM do número, sem a qual «39%» é um chute que ninguém consegue
 * contestar. Data numérica em vez de «12 meses»: o texto não envelhece quando
 * a janela muda por query string, e `dd/MM/yyyy` é o mesmo em pt e em es.
 */
export function periodoDaTaxa(
  inicio: string,
  fim: string,
  t: (texto: string) => string = (texto) => texto,
): string {
  return t("Período: de {inicio} a {fim}")
    .replace("{inicio}", format(new Date(inicio), "dd/MM/yyyy"))
    .replace("{fim}", format(new Date(fim), "dd/MM/yyyy"));
}

/**
 * A frase da ETAPA ATUAL (issue #2032) — quem está NA coluna AGORA, medido
 * pela ENTRADA do negócio na etapa (`crm_leads.stage_changed_at`, carimbada
 * pelo trigger da 0071, com `created_at` de reserva para quem não tem carimbo).
 *
 * Duas honestidades nesta frase:
 *
 * - `null` sem ninguém. Etapa vazia não ganha frase — «0 h» afirmaria que
 *   alguém acabou de entrar, que é o oposto do silêncio.
 * - A origem está ESCRITA junto, porque a taxa logo acima é de OUTRA
 *   população (quem passou pela etapa na janela de dias) e este número é de
 *   quem está aqui fora de qualquer janela. Sem as duas frases dizerem qual é
 *   qual, o leitor soma medida que não se soma.
 */
export function fraseDeTempoNaEtapa(
  linha: { quantidade: number; horas_mediana: number | null },
  t: (texto: string) => string = (texto) => texto,
): string | null {
  if (linha.quantidade === 0 || linha.horas_mediana === null) return null;
  const mediana = t("mediana de {horas} h desde a entrada (stage_changed_at)").replace(
    "{horas}",
    String(linha.horas_mediana),
  );
  return `${contagemDeNegocios(linha.quantidade, t)} ${t("nesta etapa agora")} — ${mediana}.`;
}

/**
 * A frase READ-ONLY dos fluxos armados nesta etapa (issue #3603).
 *
 * O gatilho por etapa já existia — quem configurou sabe que ele existe, quem
 * abre o funil depois não descobre: nenhuma tela dizia «entrar aqui dispara uma
 * sequência de toques». Esta linha é só a ponte entre o editor de follow-up e a
 * configuração do funil; ela NÃO edita nada (não há botão, não há seletor), e o
 * texto é o nome que o dono do fluxo deu a ele.
 *
 * Fluxo que pede IA e que nenhum agente com follow-up ligado arma sai com o
 * aviso entre parênteses: o motor o barra, e a linha não pode prometê-lo.
 *
 * `null` quando o campo veio ausente — a leitura dos fluxos falhou ou é cache
 * antigo. Nesse caso a tela não diz nem «tem» nem «não tem»: `[]` é a única
 * situação em que «nenhum fluxo» é afirmação verdadeira.
 */
export function fraseDosFluxosDaEtapa(
  etapa: EtapaDoFunil,
  t: (texto: string) => string = (texto) => texto,
): string | null {
  if (!Array.isArray(etapa.fluxos)) return null;
  if (etapa.fluxos.length === 0) return t("Nenhum fluxo de follow-up armado nesta etapa.");
  // O fluxo que o motor barra por falta de agente aparece, mas marcado: ele
  // existe e está parado, e é esse o conserto que quem lê precisa fazer.
  const aviso = t("não dispara: nenhum agente com follow-up ligado arma este fluxo");
  const nomes = etapa.fluxos.map((f) => (f.sem_agente ? `${f.name} (${aviso})` : f.name)).join(", ");
  return `${t("Fluxos de follow-up armados nesta etapa:")} ${nomes}.`;
}

/**
 * A contagem ao lado do campo de probabilidade, com o convite só quando a
 * amostra sustenta.
 *
 * ⚠️ NADA GRAVA SOZINHO — este componente só CHAMA `aoAceitar`, que é o
 * mesmo `aplicar(etapa.id, { win_probability })` de digitar no campo. A
 * decisão continua sendo de quem opera, e é por isso que a proposta não toca
 * em `crm_lead_scores` nem em nenhuma outra tabela.
 */
function SugestaoDeTaxa({
  taxa,
  inicio,
  fim,
  truncado,
  desabilitado,
  aoAceitar,
}: {
  taxa: TaxaDaEtapa;
  inicio: string;
  fim: string;
  /** A leitura bateu o teto da rota: o número é parte do período, não todo. */
  truncado: boolean;
  desabilitado: boolean;
  aoAceitar: (valor: number) => void;
}) {
  const t = useT();
  const sugestao = taxa.sugestao;
  return (
    <div className="space-y-1">
      <p className="text-xs leading-snug text-text-muted" data-testid={`taxa-${taxa.etapa_id}`}>
        {fraseDaTaxa(taxa, t)} {periodoDaTaxa(inicio, fim, t)}
        {truncado ? ` ${t("Amostra limitada: este número cobre só parte do período.")}` : ""}
      </p>
      {sugestao !== null ? (
        <Button
          variant="outline"
          size="sm"
          disabled={desabilitado}
          data-testid={`usar-taxa-${taxa.etapa_id}`}
          onClick={() => aoAceitar(sugestao)}
        >
          {t("Usar {chance}%?").replace("{chance}", String(sugestao))}
        </Button>
      ) : null}
    </div>
  );
}

export function StagesSection({
  pipelineId,
  ancoraMapeamento,
  aoLerEtapas,
}: {
  pipelineId: string;
  /** Para onde mandar quem precisa desfazer o vínculo de uma etapa com o assistente. */
  ancoraMapeamento: string;
  /**
   * Os nomes das etapas a cada leitura deste editor — a primeira e a releitura
   * depois de criar, renomear ou arquivar. A busca da lista de funis (#4593) lê
   * daqui, para não ficar com os nomes de quando a página abriu. `lidasEm` é
   * o instante da leitura (`dataUpdatedAt`): quem recebe decide se ela é mais
   * nova que o que já tem.
   */
  aoLerEtapas?: (nomes: readonly string[], lidasEm: number) => void;
}) {
  const t = useT();
  const consulta = useAgentMapping(pipelineId);
  const etapasLidas = consulta.data?.etapas;
  const lidasEm = consulta.dataUpdatedAt;
  useEffect(() => {
    if (etapasLidas) aoLerEtapas?.(etapasLidas.map((e) => e.name), lidasEm);
  }, [etapasLidas, lidasEm, aoLerEtapas]);
  const taxas = useTaxasDasEtapas(pipelineId);
  // A15: os agentes que a etapa pode escolher. A lista da tela de Agentes já
  // esconde os arquivados; quem passa a conversa conferirá o roteador na hora.
  // Confere o FORMATO, como as taxas abaixo: um corpo de outra leitura parado no cache não derruba a tela.
  const agentesLidos = useAgentsList().data;
  const agentes = Array.isArray(agentesLidos) ? agentesLidos : [];
  // Confere o FORMATO antes de confiar: esta chave pode receber o corpo de
  // outra leitura parada no cache, e corpo errado não pode virar «sem dados» na
  // tela do gestor.
  const corpoDasTaxas = taxas.data && Array.isArray(taxas.data.taxas) ? taxas.data : null;
  const criar = useCriarEtapa(pipelineId);
  const editar = useEditarEtapa(pipelineId);
  const arquivar = useArquivarEtapa(pipelineId);

  const [erro, setErro] = useState<
    { etapaId: string | null; texto: string; sobrePapel?: boolean } | null
  >(null);
  const [confirmacao, setConfirmacao] = useState<{ etapaId: string; papel: Papel; texto: string } | null>(null);
  const [arquivamento, setArquivamento] = useState<Arquivamento | null>(null);
  const [nova, setNova] = useState<string | null>(null);

  if (consulta.isError) {
    return (
      <p className="text-sm text-text-muted" data-testid="etapas-erro-leitura">
        {t("Não foi possível carregar as etapas deste funil agora. Recarregue a página.")}
      </p>
    );
  }
  if (!consulta.data) {
    return (
      <p className="text-sm text-text-muted" data-testid="etapas-carregando">
        {t("Carregando as etapas deste funil…")}
      </p>
    );
  }

  const etapas = consulta.data.etapas;
  const passos = passoPorEtapa(consulta.data.mapeamento);
  const ocupado = criar.isPending || editar.isPending || arquivar.isPending || consulta.isFetching;

  function aplicar(etapaId: string, patch: PatchDeEtapa) {
    if (Object.keys(patch).length === 0) return;
    setErro(null);
    setConfirmacao(null);
    // ⚠️ SÓ RECUSA DE PAPEL GANHA O LINK PARA O MAPEAMENTO. O vínculo com o
    // assistente é o que trava trocar ganho/perda; ele não tem nada a ver com
    // nome duplicado nem com ordem. Condicionar o link a "esta linha tem passo"
    // produzia o non sequitur "Já existe uma etapa chamada «Cancelado». Ir para
    // o mapeamento do assistente."
    const sobrePapel = patch.is_won !== undefined || patch.is_lost !== undefined;
    editar.mutate(
      { stageId: etapaId, patch },
      {
        onSuccess: () => toast.success(t("Etapa atualizada.")),
        onError: (e) => {
          const texto = mensagemDeErro(e, t);
          setErro({ etapaId, texto, sobrePapel });
          // O blur que grava pode vir do clique que recolhe o funil (#4083): aí o
          // aviso da linha nasce num corpo `hidden`, e o toast é o que fica à vista.
          toast.error(texto);
        },
      },
    );
  }

  function escolherPapel(etapa: EtapaDoFunil, papel: Papel) {
    const patch = patchDePapel(etapa, papel);
    if (Object.keys(patch).length === 0) return;

    // ⚠️ O AVISO CITA A ETAPA QUE PERDE A MARCAÇÃO, e é a única informação que
    // importa aqui: "só uma pode" é regra abstrata; «Pago» é a coluna que vai
    // deixar de fechar negócio quando ele confirmar.
    const atual = etapas.find((e) => e.id !== etapa.id && (papel === "won" ? e.is_won : e.is_lost));
    if ((papel === "won" || papel === "lost") && atual) {
      setErro(null);
      setConfirmacao({
        etapaId: etapa.id,
        papel,
        texto:
          papel === "won"
            ? `${t("Só uma etapa pode ser a de fechamento. Marcar esta desmarca")} «${atual.name}».`
            : `${t("Só uma etapa pode ser a de perda. Marcar esta desmarca")} «${atual.name}».`,
      });
      return;
    }
    aplicar(etapa.id, patch);
  }

  function pedirArquivamento(etapa: EtapaDoFunil, destino: string | null) {
    setErro(null);
    arquivar.mutate(
      { stageId: etapa.id, destinoId: destino },
      {
        onSuccess: () => {
          setArquivamento(null);
          toast.success(`«${etapa.name}» ${t("saiu do quadro.")}`);
        },
        onError: (e) => {
          // Negócios parados na etapa não é recusa final: é a pergunta "para
          // onde eles vão?" — e QUEM DIZ que é esse o caso é o servidor
          // (`precisa_destino`), não uma re-derivação daqui.
          const caso = casoDoErro(e);
          setArquivamento({
            etapaId: etapa.id,
            negocios: caso.negocios,
            destino: null,
            erro: caso.precisaDestino ? null : mensagemDeErro(e, t),
          });
        },
      },
    );
  }

  // O arrasto (#4802) só diz de qual casa para qual: a conta do vizinho é a
  // mesma das setas (`vizinhoAoSoltar`), e o pedido é o mesmo PATCH.
  function aoSoltarEtapa(resultado: DropResult) {
    const { source, destination } = resultado;
    if (!destination || destination.index === source.index) return;
    const etapa = etapas[source.index];
    if (!etapa) return;
    aplicar(etapa.id, { depois_de: vizinhoAoSoltar(etapas, source.index, destination.index) });
  }

  function criarEtapa() {
    const nome = (nova ?? "").trim();
    if (!nome) return;
    setErro(null);
    criar.mutate(nome, {
      onSuccess: () => {
        setNova(null);
        toast.success(`«${nome}» ${t("entrou no fim do funil.")}`);
      },
      onError: (e) => setErro({ etapaId: null, texto: mensagemDeErro(e, t) }),
    });
  }

  return (
    <div className="scroll-mt-20 space-y-4" id={ancoraDasEtapas(pipelineId)} data-testid={`etapas-${pipelineId}`}>
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{t("Etapas deste funil")}</h3>
        <p className="max-w-3xl text-sm leading-relaxed text-text-muted">
          {t(
            "Estas são as colunas do seu quadro, na ordem em que o cliente avança. Você pode renomear, criar, reordenar e arquivar.",
          )}{" "}
          {t("Para mudar a ordem, arraste a coluna pela alça ou use as setas.")}
        </p>
        <p className="max-w-3xl text-sm leading-relaxed text-text-muted">
          {t("Duas colunas têm papel especial: a")} <strong>{t("de fechamento")}</strong>{" "}
          {t("é onde o negócio vira venda, e a")} <strong>{t("de perda")}</strong>{" "}
          {t(
            "é onde ele se perde. Cada funil precisa de uma de cada — por isso a marcação se muda de lugar, não se apaga.",
          )}
        </p>
      </div>

      {/* ⚠️ O CABEÇALHO NÃO É ENFEITE. Sem ele a linha tem um campo de texto sem
          rótulo, duas setas sem legenda e um seletor dizendo "Nada especial"
          sobre coisa nenhuma — a dona da clínica precisa adivinhar o que cada
          controle faz. No celular a linha EMPILHA e um cabeçalho de colunas não
          alinha com nada: lá o mesmo texto vai em cima de cada controle
          (`sm:hidden`, mesmas constantes). `aria-label` não substitui nenhum dos
          dois — é invisível para quem enxerga. */}
      {/* `border border-transparent`: a lista abaixo tem borda de 1px, que empurra
          o conteúdo dela 1px para dentro. Sem a mesma borda aqui, cada rótulo
          fica 1px à direita do controle que nomeia — medido, não estimado. */}
      <div
        className="hidden gap-3 border border-transparent px-4 text-xs font-medium text-text-muted sm:flex"
        data-testid="etapas-cabecalho"
      >
        <span className={`${LARGURA.posicao} shrink-0`} />
        <span className="min-w-0 flex-1">{t(ROTULO.nome)}</span>
        <span className={`${LARGURA.chance} shrink-0`}>{t(ROTULO.chance)}</span>
        <span className={`${LARGURA.ordem} shrink-0 text-center`}>{t(ROTULO.ordem)}</span>
        <span className={`${LARGURA.papel} shrink-0`}>{t(ROTULO.papel)}</span>
        <span className={`${LARGURA.arquivar} shrink-0`} />
      </div>

      {/* O arrasto é o mesmo desenho dos campos do card (#4043, `@hello-pangea/dnd`),
          e as setas continuam porque arrastar sozinho exclui quem usa teclado.
          Os invólucros ficam alinhados com a LISTA, sem reindentar a linha. */}
      <DragDropContext onDragEnd={aoSoltarEtapa}>
        <Droppable droppableId={`etapas-do-funil-${pipelineId}`}>
          {(lista) => (
      <ul
        ref={lista.innerRef}
        {...lista.droppableProps}
        className="flex flex-col divide-y divide-border rounded-md border border-border"
      >
        {etapas.map((etapa, i) => {
          const passo = passos.get(etapa.id) ?? null;
          const taxa = corpoDasTaxas?.taxas.find((linha) => linha.etapa_id === etapa.id) ?? null;
          const tempo =
            corpoDasTaxas?.tempo_na_etapa?.etapas.find((linha) => linha.etapa_id === etapa.id) ??
            null;
          const fraseDeTempo = tempo ? fraseDeTempoNaEtapa(tempo, t) : null;
          const fraseDosFluxos = fraseDosFluxosDaEtapa(etapa, t);
          const erroDaLinha = erro?.etapaId === etapa.id ? erro.texto : null;
          const confirmandoAqui = confirmacao?.etapaId === etapa.id ? confirmacao : null;
          const arquivandoAqui = arquivamento?.etapaId === etapa.id ? arquivamento : null;
          const destinos = destinosPossiveis(etapas, etapa.id);

          return (
            <Draggable
              key={`${etapa.id}:${etapa.name}`}
              draggableId={etapa.id}
              index={i}
              isDragDisabled={ocupado}
            >
            {(arrastavel, instantaneo) => (
            <li
              ref={arrastavel.innerRef}
              {...arrastavel.draggableProps}
              className={`flex flex-col gap-3 p-4${
                instantaneo.isDragging ? " bg-surface shadow-md ring-1 ring-accent/40" : ""
              }`}
              data-testid={`etapa-${etapa.id}`}
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <span
                  className={`flex ${LARGURA.posicao} shrink-0 items-center gap-1 text-xs tabular-nums text-text-muted`}
                >
                  <span
                    {...arrastavel.dragHandleProps}
                    aria-label={`${t("Arrastar para reordenar")} «${etapa.name}»`}
                    data-testid={`arrastar-${etapa.id}`}
                    className={ocupado ? "cursor-not-allowed opacity-50" : "cursor-grab"}
                  >
                    <DragHandle size={16} aria-hidden />
                  </span>
                  {i + 1}.
                </span>

                {/* No empilhado, cada controle carrega o rótulo que no desktop
                    vive no cabeçalho — mesmas constantes, `sm:hidden`. */}
                <div className="min-w-0 flex-1 space-y-1">
                  <span className="block text-xs font-medium text-text-muted sm:hidden">
                    {t(ROTULO.nome)}
                  </span>
                  <NomeDaEtapa
                    etapa={etapa}
                    desabilitado={ocupado}
                    aoConfirmar={(nome) => aplicar(etapa.id, { name: nome })}
                  />
                </div>

                {/* A calibração da previsão (issue #1535). Ganho e perda valem
                    100 e 0 NA REGRA, então o campo fica desabilitado ali —
                    digitar um número seria uma promessa que a regra ignora. */}
                <div className={`${LARGURA.chance} shrink-0 space-y-1`}>
                  <span className="block text-xs font-medium text-text-muted sm:hidden">
                    {t(ROTULO.chance)}
                  </span>
                  <ProbabilidadeDaEtapa
                    key={`prob-${etapa.id}-${etapa.win_probability ?? "sem"}`}
                    etapa={etapa}
                    desabilitado={ocupado}
                    aoConfirmar={(valor) => aplicar(etapa.id, { win_probability: valor })}
                  />
                  {/* Ganho e perda valem 100 e 0 NA REGRA, então não há
                      calibração a sugerir ali — a contagem também não diria
                      nada que a própria coluna já não diga. */}
                  {corpoDasTaxas && taxa && !etapa.is_won && !etapa.is_lost ? (
                    <SugestaoDeTaxa
                      taxa={taxa}
                      inicio={corpoDasTaxas.inicio}
                      fim={corpoDasTaxas.fim}
                      truncado={corpoDasTaxas.truncado}
                      desabilitado={ocupado}
                      aoAceitar={(valor) => aplicar(etapa.id, { win_probability: valor })}
                    />
                  ) : null}
                  {/* #2032 — a etapa ATUAL, ao lado da taxa histórica (#1753),
                      que é de OUTRA população: aquela mede quem passou na
                      janela, esta quem está aqui agora. Ganho e perda ficam de
                      fora porque lá a coluna não segura trabalho em curso — o
                      tempo dela é tempo desde o desfecho, não espera. */}
                  {!etapa.is_won && !etapa.is_lost && fraseDeTempo ? (
                    <p
                      className="text-xs leading-snug text-text-muted"
                      data-testid={`tempo-etapa-${etapa.id}`}
                    >
                      {fraseDeTempo}
                      {/* Este bloco não tem período: o corte é na leitura dos
                          negócios abertos, e a frase diz isso — não a da taxa. */}
                      {corpoDasTaxas?.tempo_na_etapa?.truncado
                        ? ` ${t("Amostra limitada: este número cobre só parte dos negócios abertos do funil.")}`
                        : ""}
                    </p>
                  ) : null}
                </div>

                {/* No empilhado o rótulo vai EM CIMA, como os outros dois: ao
                    lado, ele desalinhava com as setas (medido no celular:
                    rótulo em y=4893, setas em y=4883) e a linha ficava com três
                    rótulos em duas convenções diferentes. */}
                <div
                  className={`flex flex-col gap-1 ${LARGURA.ordem} shrink-0 sm:flex-row sm:items-center sm:justify-center sm:gap-1`}
                >
                  <span className="text-xs font-medium text-text-muted sm:hidden">
                    {t(ROTULO.ordem)}
                  </span>
                  <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${t("Mover")} «${etapa.name}» ${t("uma coluna para trás")}`}
                    data-testid={`subir-${etapa.id}`}
                    disabled={i === 0 || ocupado}
                    onClick={() =>
                      aplicar(etapa.id, { depois_de: vizinhoAoMover(etapas, i, "subir") })
                    }
                  >
                    <CaretUp size={16} aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${t("Mover")} «${etapa.name}» ${t("uma coluna para frente")}`}
                    data-testid={`descer-${etapa.id}`}
                    disabled={i === etapas.length - 1 || ocupado}
                    onClick={() =>
                      aplicar(etapa.id, { depois_de: vizinhoAoMover(etapas, i, "descer") })
                    }
                  >
                    <CaretDown size={16} aria-hidden />
                  </Button>
                  </div>
                </div>

                <div className={`w-full shrink-0 space-y-1 ${LARGURA.papel} sm:space-y-0`}>
                  <span className="block text-xs font-medium text-text-muted sm:hidden">
                    {t(ROTULO.papel)}
                  </span>
                  <Select
                    value={papelDaEtapa(etapa)}
                    onValueChange={(v) => escolherPapel(etapa, v as Papel)}
                    disabled={ocupado}
                  >
                    <SelectTrigger
                      aria-label={`${t("Papel de")} «${etapa.name}» ${t("no funil")}`}
                      data-testid={`papel-${etapa.id}`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(["nenhum", "won", "lost"] as const).map((p) => (
                        <SelectItem key={p} value={p}>
                          {t(ROTULO_DO_PAPEL[p])}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <Button
                  variant="ghost"
                  size="sm"
                  className={`${LARGURA.arquivar} shrink-0`}
                  data-testid={`arquivar-${etapa.id}`}
                  disabled={ocupado}
                  onClick={() => {
                    setErro(null);
                    setArquivamento({ etapaId: etapa.id, negocios: null, destino: null, erro: null });
                  }}
                >
                  <Archive size={16} className="mr-1" aria-hidden />
                  {t("Arquivar")}
                </Button>
              </div>

              {/* #4802 (item 2): a cor que o QUADRO já pintava e nenhuma tela
                  escrevia. Mora aqui, na segunda linha, pelo mesmo motivo da
                  janela abaixo: o cabeçalho já carrega nome, chance, ordem,
                  papel e arquivar. Gravar aqui é gravar em `crm_stages.color`,
                  a MESMA coluna que o `StageColumn` lê — pelo `PATCH` de etapa
                  que já existia (auditado como os demais campos), não por um
                  segundo caminho. */}
              <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                <span className="font-medium">{t("Cor da etapa")}</span>
                <CorDaEtapa
                  etapa={etapa}
                  desabilitado={ocupado}
                  aoEscolher={(cor) => aplicar(etapa.id, { color: cor })}
                />
              </div>

              {/* #1532: a janela de "esfriando" é configuração da etapa, não
                  coluna do quadro — ela mora aqui, na segunda linha, com
                  rótulo próprio. Ganhar uma coluna no cabeçalho exigiria
                  medir `LARGURA` em dois lugares e apertar uma linha que já
                  carrega nome, chance, ordem, papel e arquivar. */}
              <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                <span className="font-medium">
                  {t("Janela de esfriando (vazio = 24 h de padrão)")}
                </span>
                <JanelaDaEtapa
                  key={`janela-${etapa.id}-${etapa.expected_duration_hours ?? "padrao"}`}
                  etapa={etapa}
                  desabilitado={ocupado}
                  aoConfirmar={(valor) => aplicar(etapa.id, { expected_duration_hours: valor })}
                />
              </div>

              {/* #4836 — O CRITÉRIO DA ETAPA. O agente já lia este texto
                  (`crm_list_stages` devolve `description`), mas não havia onde
                  escrevê-lo: `crm_stages.description` ficava `null` em todo funil
                  criado pela tela e o assistente recebia "sem critério" em TODAS
                  as etapas. Mora na segunda linha, como a janela de esfriando, e
                  não no cabeçalho: a linha de cima já carrega cinco controles. */}
              <DescricaoDaEtapa
                key={`criterio-${etapa.id}-${etapa.description ?? "sem"}`}
                etapa={etapa}
                desabilitado={ocupado}
                aoConfirmar={(valor) => aplicar(etapa.id, { description: valor })}
              />

              {/* Uma coluna que apareceu no quadro sem o dono ter criado precisa
                  dizer de onde veio — senão o assistente muda o funil e a única
                  pista fica no log que nenhuma tela lê. */}
              <SeloDeAutoria
                kind={etapa.last_change_actor_kind ?? null}
                em={etapa.last_change_at ?? null}
                className={`etapa-autoria-${etapa.id}`}
              />

              {/* #3603 — «quais fluxos disparam ao entrar aqui» é LEITURA: texto
                  simples, sem botão nem seletor. O fluxo se configura no editor
                  de follow-up; o funil só diz o que já está armado, para quem
                  suspeita de mensagem automática ter onde conferir. A frase sai
                  quando o campo não veio (ver `fraseDosFluxosDaEtapa`). */}
              {fraseDosFluxos ? (
                <p
                  className="text-xs leading-snug text-text-muted"
                  data-testid={`fluxos-de-${etapa.id}`}
                >
                  {fraseDosFluxos}
                </p>
              ) : null}

              {/* Numa venda com pagamento na entrega o momento que pede ação é o
                  pedido confirmado, não o ganho — e quem sabe qual etapa é essa é
                  a organização. Ver a migration 0440. */}
              <label className="flex items-center gap-2 text-xs text-text-muted">
                <Switch
                  checked={etapa.avisar_na_central === true}
                  onCheckedChange={(v) => aplicar(etapa.id, { avisar_na_central: v })}
                  disabled={ocupado}
                  aria-label={`${t("Avisar a equipe na Central quando um negócio entrar em")} «${etapa.name}»`}
                  data-testid={`avisar-${etapa.id}`}
                />
                {t("Avisar a equipe na Central quando um negócio entrar aqui")}
              </label>

              {/* A15: quando um negócio entra aqui, a conversa do contato passa para
                  este agente, a partir da próxima mensagem do cliente. Sem escolha,
                  a etapa não troca nada e o roteador decide, como sempre. */}
              <div className="flex flex-col gap-1">
                <span className="text-xs text-text-muted">{t("Agente que atende nesta etapa")}</span>
                <Select
                  value={etapa.agent_id ?? SEM_AGENTE}
                  onValueChange={(v) => aplicar(etapa.id, { agent_id: v === SEM_AGENTE ? null : v })}
                  disabled={ocupado}
                >
                  <SelectTrigger
                    className="max-w-xs"
                    aria-label={`${t("Agente que atende em")} «${etapa.name}»`}
                    data-testid={`agente-${etapa.id}`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={SEM_AGENTE}>{t("O roteador decide")}</SelectItem>
                    {agentes.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-text-muted">
                  {t(
                    "Vale nos números com roteador de agentes que mantém o agente da conversa, para agentes que fazem parte dele.",
                  )}
                </p>
              </div>

              {passo && (
                <p className="text-xs text-text-muted" data-testid={`passo-de-${etapa.id}`}>
                  {t("O assistente usa esta etapa para")} «{t(ROTULO_DO_PASSO[passo])}».{" "}
                  <a className="underline underline-offset-2" href={`#${ancoraMapeamento}`}>
                    {t("Mudar isso")}
                  </a>
                </p>
              )}

              {confirmandoAqui && (
                <Card
                  className="flex flex-col gap-3 border-warning bg-warning-bg p-4"
                  data-testid={`confirmar-papel-${etapa.id}`}
                >
                  <p className="text-sm leading-relaxed">{confirmandoAqui.texto}</p>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      data-testid={`confirmar-papel-sim-${etapa.id}`}
                      onClick={() => aplicar(etapa.id, patchDePapel(etapa, confirmandoAqui.papel))}
                    >
                      {t("Marcar mesmo assim")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmacao(null)}>
                      {t("Cancelar")}
                    </Button>
                  </div>
                </Card>
              )}

              {arquivandoAqui && (
                <Card
                  className="flex flex-col gap-3 border-border p-4"
                  data-testid={`arquivar-painel-${etapa.id}`}
                >
                  {arquivandoAqui.erro ? (
                    <p className="text-sm leading-relaxed" data-testid={`arquivar-erro-${etapa.id}`}>
                      {arquivandoAqui.erro}
                    </p>
                  ) : arquivandoAqui.negocios === null ? (
                    <p className="text-sm leading-relaxed">
                      {t("Arquivar")} «{etapa.name}»?{" "}
                      {t(
                        "A coluna sai do quadro e para de receber negócios novos. Nada é apagado — o histórico de quem passou por ela continua guardado —, mas",
                      )}{" "}
                      <strong>{t("não dá para trazer a coluna de volta por aqui")}</strong>.
                    </p>
                  ) : destinos.length === 0 ? (
                    // Sem destino possível não há pergunta a fazer — e mandar
                    // escolher entre nada seria um beco sem saída.
                    <p className="text-sm leading-relaxed" data-testid={`arquivar-sem-destino-${etapa.id}`}>
                      {contagemDeNegocios(arquivandoAqui.negocios, t)}{" "}
                      {arquivandoAqui.negocios === 1
                        ? t("está nesta etapa e não há outra coluna em aberto para recebê-lo.")
                        : t(
                            "estão nesta etapa e não há outra coluna em aberto para recebê-los.",
                          )}{" "}
                      {t("Crie uma etapa antes de arquivar")} «{etapa.name}».
                    </p>
                  ) : (
                    <>
                      <p className="text-sm leading-relaxed" data-testid={`arquivar-pergunta-${etapa.id}`}>
                        {contagemDeNegocios(arquivandoAqui.negocios, t)}{" "}
                        {arquivandoAqui.negocios === 1
                          ? t("está nesta etapa. Para onde ele vai?")
                          : t("estão nesta etapa. Para onde eles vão?")}
                      </p>
                      <div className="sm:w-72">
                        <Select
                          value={arquivandoAqui.destino ?? ""}
                          onValueChange={(v) =>
                            setArquivamento({ ...arquivandoAqui, destino: v })
                          }
                        >
                          <SelectTrigger
                            aria-label={`${t("Para onde vão os negócios de")} «${etapa.name}»`}
                            data-testid={`destino-${etapa.id}`}
                          >
                            <SelectValue placeholder={t("Escolha a etapa")} />
                          </SelectTrigger>
                          <SelectContent>
                            {destinos.map((d) => (
                              <SelectItem key={d.id} value={d.id}>
                                {d.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </>
                  )}

                  {/* ⚠️ A SEGUNDA IRREVERSIBILIDADE, e ela era silenciosa.
                      `validarArquivamento` recusa arquivar a etapa de ganho/perda,
                      mas NÃO olha `agent_stage_hint`, e o DELETE não limpa o hint —
                      `resolveDestinoDoAgente` procura o alvo com `!is_archived`,
                      então arquivar simplesmente desliga esse passo do assistente.
                      O mapeamento volta sozinho para «não mover o card», ninguém é
                      avisado, e como a coluna não volta o vínculo só se refaz
                      escolhendo OUTRA etapa. Avisar da coluna e calar sobre isto era
                      contar metade. */}
                  {passo && !arquivandoAqui.erro && (
                    <p
                      className="text-sm leading-relaxed text-warning-fg"
                      data-testid={`arquivar-perde-passo-${etapa.id}`}
                    >
                      {t("Esta etapa é a que o assistente usa para")} «{t(ROTULO_DO_PASSO[passo])}».{" "}
                      {t(
                        "Arquivando, ele para de mover o card nesse passo até você escolher outra etapa em",
                      )}{" "}
                      <a className="underline underline-offset-2" href={`#${ancoraMapeamento}`}>
                        «{t("Para onde o card vai em cada passo")}»
                      </a>
                      .
                    </p>
                  )}

                  <div className="flex gap-2">
                    {!arquivandoAqui.erro && !(arquivandoAqui.negocios !== null && destinos.length === 0) && (
                      <Button
                        size="sm"
                        data-testid={`arquivar-confirmar-${etapa.id}`}
                        // Com negócios na etapa, arquivar sem destino não é
                        // oferecido: perder o rastro deles não pode ser um
                        // clique de distância.
                        disabled={
                          ocupado ||
                          (arquivandoAqui.negocios !== null && !arquivandoAqui.destino)
                        }
                        onClick={() => pedirArquivamento(etapa, arquivandoAqui.destino)}
                      >
                        {arquivandoAqui.negocios === null
                          ? t("Arquivar")
                          : t("Mover os negócios e arquivar")}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => setArquivamento(null)}>
                      {arquivandoAqui.erro ? t("Fechar") : t("Cancelar")}
                    </Button>
                  </div>
                </Card>
              )}

              {erroDaLinha && (
                <Card
                  className="flex items-start gap-3 border-warning bg-warning-bg p-4"
                  data-testid={`etapa-erro-${etapa.id}`}
                >
                  <Warning size={18} className="mt-0.5 shrink-0 text-warning-fg" aria-hidden />
                  <p className="text-sm leading-relaxed">
                    {erroDaLinha}
                    {passo && erro?.sobrePapel && (
                      <>
                        {" "}
                        <a className="underline underline-offset-2" href={`#${ancoraMapeamento}`}>
                          {t("Ir para o mapeamento do assistente")}
                        </a>
                        .
                      </>
                    )}
                  </p>
                </Card>
              )}
            </li>
            )}
            </Draggable>
          );
        })}
        {lista.placeholder}
      </ul>
          )}
        </Droppable>
      </DragDropContext>

      {nova === null ? (
        <Button variant="ghost" size="sm" data-testid="nova-etapa" onClick={() => setNova("")}>
          <Plus size={16} className="mr-1" aria-hidden />
          {t("Acrescentar etapa ao fim")}
        </Button>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            autoFocus
            value={nova}
            maxLength={80}
            placeholder={t("Nome da nova coluna")}
            aria-label={t("Nome da nova etapa")}
            data-testid="nova-etapa-nome"
            onChange={(e) => setNova(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") criarEtapa();
              if (e.key === "Escape") setNova(null);
            }}
            className="sm:w-72"
          />
          <Button
            size="sm"
            data-testid="nova-etapa-criar"
            disabled={ocupado || nova.trim().length === 0}
            onClick={criarEtapa}
          >
            {t("Criar")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setNova(null)}>
            {t("Cancelar")}
          </Button>
        </div>
      )}

      {erro?.etapaId === null && (
        <Card
          className="flex items-start gap-3 border-warning bg-warning-bg p-4"
          data-testid="etapas-erro"
        >
          <Warning size={18} className="mt-0.5 shrink-0 text-warning-fg" aria-hidden />
          <p className="text-sm leading-relaxed">{erro.texto}</p>
        </Card>
      )}
    </div>
  );
}

/**
 * A janela de "esfriando" da etapa, editada no lugar em DIAS e HORAS (#1532).
 *
 * A coluna é `crm_stages.expected_duration_hours` em HORAS, mas ninguém pensa
 * "72 horas" — pensa "3 dias". A conversão acontece AQUI, na ponta: o PATCH
 * manda horas inteiras, e a régua (1 a 8760) é a mesma da rota.
 *
 * Mesmo contrato do nome e da chance: salva ao CONFIRMAR, nunca a cada tecla.
 * VAZIO nos dois campos = sem janela configurada, e limpar é um valor
 * legítimo — a etapa volta ao padrão de 24 h/72 h do radar
 * (`resolveStageWindow`), que é o estado de quem nunca mexeu nisso.
 *
 * O blur NÃO salva quando o foco só está passando para o outro campo do
 * PAR: sem isto, digitar "2" dias e Tab para as horas gravaria 48 h por um
 * instante — dois PATCHes e um valor que ninguém digitou.
 */
function JanelaDaEtapa({
  etapa,
  desabilitado,
  aoConfirmar,
}: {
  etapa: EtapaDoFunil;
  desabilitado: boolean;
  aoConfirmar: (valor: number | null) => void;
}) {
  const t = useT();
  const gravada = etapa.expected_duration_hours ?? null;
  const rascunhoDe = (horas: number | null, pedaco: "dias" | "horas") => {
    if (horas == null) return "";
    return pedaco === "dias" ? String(Math.floor(horas / 24)) : String(horas % 24);
  };
  const [dias, setDias] = useState(rascunhoDe(gravada, "dias"));
  const [hora, setHora] = useState(rascunhoDe(gravada, "horas"));
  const diasRef = useRef<HTMLInputElement>(null);
  const horaRef = useRef<HTMLInputElement>(null);
  // Escape chama `blur()`, e o blur confirma — com o rascunho DESTA renderização,
  // não com o restaurado (o setState ainda não aplicou). Sem esta marca, Escape
  // gravava o que devia descartar.
  const descartando = useRef(false);

  function restaurar() {
    setDias(rascunhoDe(gravada, "dias"));
    setHora(rascunhoDe(gravada, "horas"));
  }

  function confirmar() {
    if (descartando.current) {
      descartando.current = false;
      return;
    }
    const brutoDias = dias.trim();
    const brutoHoras = hora.trim();
    // Vazio NOS DOIS = limpar = voltar ao padrão de 24 h. Um dos dois
    // preenchido vale como o outro sendo zero ("2 dias" não é "2 dias + nada").
    if (brutoDias === "" && brutoHoras === "") {
      if (gravada !== null) aoConfirmar(null);
      return;
    }
    const d = brutoDias === "" ? 0 : Number(brutoDias);
    const h = brutoHoras === "" ? 0 : Number(brutoHoras);
    const total = d * 24 + h;
    if (!Number.isInteger(d) || !Number.isInteger(h) || d < 0 || h < 0 || total < 1 || total > 8760) {
      restaurar();
      toast.error(t("A janela de esfriando vai de 1 hora a 8760 horas (365 dias)."));
      return;
    }
    if (total === gravada) return;
    aoConfirmar(total);
  }

  /** Só confirma quando o foco SAI do par — ver o docstring acima. */
  function aoTeclar(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") event.currentTarget.blur();
    if (event.key === "Escape") {
      descartando.current = true;
      restaurar();
      event.currentTarget.blur();
    }
  }

  const rotulo = t("Janela de esfriando");
  return (
    <span className="inline-flex items-center gap-1">
      <Input
        ref={diasRef}
        type="number"
        min={0}
        step={1}
        inputMode="numeric"
        value={dias}
        disabled={desabilitado}
        placeholder="0"
        aria-label={`${rotulo} — ${t("dias")} — «${etapa.name}»`}
        data-testid={`janela-dias-${etapa.id}`}
        onChange={(e) => setDias(e.target.value)}
        onBlur={(e) => {
          if (e.relatedTarget === horaRef.current) return;
          confirmar();
        }}
        onKeyDown={aoTeclar}
        className="w-[76px]"
      />
      <span aria-hidden>{t("dias")}</span>
      <Input
        ref={horaRef}
        type="number"
        min={0}
        step={1}
        inputMode="numeric"
        value={hora}
        disabled={desabilitado}
        placeholder="0"
        aria-label={`${rotulo} — ${t("horas")} — «${etapa.name}»`}
        data-testid={`janela-horas-${etapa.id}`}
        onChange={(e) => setHora(e.target.value)}
        onBlur={(e) => {
          if (e.relatedTarget === diasRef.current) return;
          confirmar();
        }}
        onKeyDown={aoTeclar}
        className="w-[64px]"
      />
      <span aria-hidden>{t("horas")}</span>
    </span>
  );
}

/**
 * O CRITÉRIO da etapa — quando um negócio entra aqui (#4836).
 *
 * ⚠️ ESTE CAMPO É A PONTE ENTRE A TELA E O ASSISTENTE. O agente já lia
 * `crm_stages.description` por `crm_list_stages` e usava o texto para decidir
 * quando mover o card; o que não existia era onde ESCREVER. Sem ele, todo funil
 * criado pela tela ficava com `null` em todas as etapas e o modelo recebia
 * "sem critério" sempre — a configuração existia só no banco de quem a editou
 * por SQL.
 *
 * Mesmo contrato do nome e da janela: salva ao CONFIRMAR (sair do campo), nunca
 * a cada tecla; rascunho local e Escape descarta. Vazio grava `null` — a coluna
 * é nullable e `""` chegaria ao modelo como um critério que existe e não diz
 * nada.
 *
 * ⚠️ O TETO É O MESMO DA API (`TETO_DA_DESCRICAO_DA_ETAPA`, medido depois do
 * `trim`). Sem `maxLength` no `<textarea>` de propósito: o navegador truncaria a
 * colagem em silêncio e o dono da clínica perderia o fim do texto sem saber. Aqui
 * a recusa é visível — o contador fica vermelho e o blur devolve o valor gravado
 * com um aviso.
 */
function DescricaoDaEtapa({
  etapa,
  desabilitado,
  aoConfirmar,
}: {
  etapa: EtapaDoFunil;
  desabilitado: boolean;
  aoConfirmar: (valor: string | null) => void;
}) {
  const t = useT();
  const gravada = etapa.description ?? "";
  const [rascunho, setRascunho] = useState(gravada);
  // Escape chama `blur()`, e o blur confirma — com o rascunho DESTA renderização,
  // não com o restaurado. Mesmo conserto do JanelaDaEtapa (#2161).
  const descartando = useRef(false);
  const usados = rascunho.trim().length;
  const excedeu = usados > TETO_DA_DESCRICAO_DA_ETAPA;

  function confirmar() {
    if (descartando.current) {
      descartando.current = false;
      return;
    }
    const texto = rascunho.trim();
    if (texto.length > TETO_DA_DESCRICAO_DA_ETAPA) {
      setRascunho(gravada);
      toast.error(
        t("O critério da etapa vai até {teto} caracteres.").replace(
          "{teto}",
          String(TETO_DA_DESCRICAO_DA_ETAPA),
        ),
      );
      return;
    }
    if (texto === gravada) return;
    aoConfirmar(texto === "" ? null : texto);
  }

  return (
    <div className="space-y-1">
      <label
        className="block text-xs font-medium text-text-muted"
        htmlFor={`criterio-${etapa.id}`}
      >
        {t(ROTULO.criterio)}
      </label>
      <Textarea
        id={`criterio-${etapa.id}`}
        value={rascunho}
        rows={2}
        disabled={desabilitado}
        aria-describedby={`criterio-ajuda-${etapa.id}`}
        data-testid={`criterio-${etapa.id}`}
        onChange={(e) => setRascunho(e.target.value)}
        onBlur={confirmar}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            descartando.current = true;
            setRascunho(gravada);
            e.currentTarget.blur();
          }
        }}
        className="min-h-0 w-full resize-y text-sm"
        placeholder={t("Ex.: entra aqui quando o cliente aprova o orçamento e pede o link de pagamento.")}
      />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p id={`criterio-ajuda-${etapa.id}`} className="text-xs leading-snug text-text-muted">
          {t(AJUDA_DO_CRITERIO)}
        </p>
        <span
          className={`text-xs tabular-nums ${excedeu ? "font-medium text-warning-fg" : "text-text-muted"}`}
          data-testid={`criterio-contagem-${etapa.id}`}
          aria-live="polite"
        >
          {usados}/{TETO_DA_DESCRICAO_DA_ETAPA}
        </span>
      </div>
    </div>
  );
}

/**
 * A probabilidade de ganho da etapa, editada no lugar (0–100).
 *
 * Mesmo contrato do nome: salva ao CONFIRMAR (Enter ou sair do campo), nunca a
 * cada tecla. Vazio = sem calibração — e limpar é um valor legítimo, não um
 * apagão acidental: a previsão passa a reportar a etapa no balde "sem
 * probabilidade" em vez de somar zero.
 *
 * `key` na linha de cima remonta o campo quando o valor GRAVADO muda, então uma
 * edição de outra aba não fica escondida atrás de um rascunho velho.
 */
function ProbabilidadeDaEtapa({
  etapa,
  desabilitado,
  aoConfirmar,
}: {
  etapa: EtapaDoFunil;
  desabilitado: boolean;
  aoConfirmar: (valor: number | null) => void;
}) {
  const t = useT();
  const [rascunho, setRascunho] = useState(
    etapa.win_probability == null ? "" : String(etapa.win_probability),
  );
  // Ganho e perda valem 100 e 0 na regra (`lib/leads/previsao.ts`): o número
  // gravado ali seria lido por ninguém e entenderia mal quem lê a tela.
  const fixa = etapa.is_won || etapa.is_lost;
  // Escape chama `blur()`, e o blur confirma — com o rascunho DESTA renderização,
  // não com o restaurado (o setState ainda não aplicou). Sem esta marca, Escape
  // gravava o que devia descartar; o mesmo conserto do JanelaDaEtapa (#2161).
  const descartando = useRef(false);

  function confirmar() {
    if (descartando.current) {
      descartando.current = false;
      return;
    }
    const bruto = rascunho.trim().replace(/%$/, "");
    if (bruto === "") {
      if (etapa.win_probability != null) aoConfirmar(null);
      else setRascunho("");
      return;
    }
    const numero = Number(bruto);
    if (!Number.isInteger(numero) || numero < 0 || numero > 100) {
      setRascunho(etapa.win_probability == null ? "" : String(etapa.win_probability));
      toast.error(t("A chance de fechamento vai de 0 a 100."));
      return;
    }
    if (numero === etapa.win_probability) return;
    aoConfirmar(numero);
  }

  return (
    <Input
      type="number"
      min={0}
      max={100}
      step={1}
      inputMode="numeric"
      value={rascunho}
      disabled={desabilitado || fixa}
      placeholder={fixa ? (etapa.is_won ? "100" : "0") : "—"}
      title={
        fixa
          ? t("Etapa de fechamento ou de perda: a chance vale 100 e 0 na regra, sem calibração.")
          : t(ROTULO.chance)
      }
      aria-label={`${t(ROTULO.chance)} «${etapa.name}»`}
      data-testid={`probabilidade-${etapa.id}`}
      onChange={(e) => setRascunho(e.target.value)}
      onBlur={confirmar}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          descartando.current = true;
          setRascunho(etapa.win_probability == null ? "" : String(etapa.win_probability));
          e.currentTarget.blur();
        }
      }}
      className="w-full"
    />
  );
}

/**
 * O nome da etapa, editado no lugar.
 *
 * ⚠️ SALVA AO CONFIRMAR (Enter ou sair do campo), NUNCA A CADA TECLA: um PATCH
 * por caractere gravaria "P", "Pr", "Pro"… no banco e faria a validação de nome
 * duplicado disparar no meio da digitação. O rascunho é local; a fonte da verdade
 * continua sendo o servidor — a linha inteira é remontada quando o nome gravado
 * muda (`key` da `li`), então uma edição feita em outra aba não fica escondida
 * atrás de um rascunho velho.
 */
function NomeDaEtapa({
  etapa,
  desabilitado,
  aoConfirmar,
}: {
  etapa: EtapaDoFunil;
  desabilitado: boolean;
  aoConfirmar: (nome: string) => void;
}) {
  const t = useT();
  const [rascunho, setRascunho] = useState(etapa.name);
  // Escape chama `blur()`, e o blur confirma — com o rascunho DESTA renderização,
  // não com o restaurado (o setState ainda não aplicou). Sem esta marca, Escape
  // gravava o que devia descartar; o mesmo conserto do JanelaDaEtapa (#2161).
  const descartando = useRef(false);

  function confirmar() {
    if (descartando.current) {
      descartando.current = false;
      return;
    }
    const nome = rascunho.trim();
    if (!nome || nome === etapa.name) {
      setRascunho(etapa.name);
      return;
    }
    aoConfirmar(nome);
  }

  return (
    <Input
      value={rascunho}
      maxLength={80}
      disabled={desabilitado}
      aria-label={`${t("Nome da etapa")} «${etapa.name}»`}
      data-testid={`nome-${etapa.id}`}
      onChange={(e) => setRascunho(e.target.value)}
      onBlur={confirmar}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          descartando.current = true;
          setRascunho(etapa.name);
          e.currentTarget.blur();
        }
      }}
      className="min-w-0 flex-1"
    />
  );
}
