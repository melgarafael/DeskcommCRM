"use client";
import * as React from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Plus, Trash, CaretUp, CaretDown } from "@/lib/ui/icons";
import {
  acoesQueFechamLaco,
  createAutomationRuleSchema,
  ENTIDADE_ESPERADA_POR_GATILHO,
  TRIGGER_EVENTS,
} from "@/lib/schemas/webhooks";
import {
  DIAS_MAX,
  DIAS_MIN,
  GATILHO_DE_DATA_DO_FUNIL,
  configDoGatilhoDeData,
} from "@/lib/automation/gatilho-de-data-do-funil";
import {
  DIRECOES_DO_SILENCIO,
  GATILHO_ETAPA_PARADA,
  GATILHO_SILENCIO,
  configDaEtapaParada,
  configDoSilencio,
  type DirecaoDoSilencio,
} from "@/lib/automation/gatilhos-de-tempo";
import {
  DIAS_DE_ANTECEDENCIA_MAX,
  configDoAniversario,
} from "@/lib/automation/aniversario-do-contato";
import { GATILHO_COMENTARIO, configDoComentario } from "@/lib/automation/gatilho-do-comentario";
import {
  ESTADIA_PADRAO_NA_TELA,
  GATILHO_DA_ESTADIA,
  estadiaDaTela,
  estadiaNaTela,
  type EstadiaNaTela,
} from "@/lib/hotelaria/gatilhos";
import { CamposDaEstadia } from "@/app/app/webhooks/_components/CamposDaEstadia";
import { CapacidadesDoSeletor } from "@/components/variaveis/SeletorDeVariavel";
import { configAoSalvarDaTela } from "@/lib/automation/config-ao-salvar";
import { DIAS_DA_SEMANA, type AgendaDoGatilho } from "@/lib/automation/gatilho-de-agenda";
import {
  INTERVALO_POR_CONTATO_MAX_HORAS,
  INTERVALO_POR_CONTATO_MIN_HORAS,
  horasDoIntervaloDaTela,
  horasDoIntervaloNaConfig,
} from "@/lib/automation/limite-por-contato";
import {
  CAMPOS_ALTERAVEIS_DO_NEGOCIO,
  CONDICOES_DO_CHECKLIST,
  CONDICOES_DO_CONTATO,
  OPERADORES_SEM_VALOR,
  operadorCabeNoCampo,
  rotuloDoCampoAlterado,
  valorPadraoDoCampo,
  type ConditionNode,
  type ConditionOp,
  type Conditions,
} from "@/lib/automation/conditions";
import { camposDeDataDoNegocio } from "@/lib/leads/campos-do-funil";
import {
  useCreateAutomationRule,
  useUpdateAutomationRule,
  type AutomationRuleRow,
} from "@/hooks/webhooks/useAutomationRules";
import { usePipelines, usePipelineStages, useWebhookSources } from "@/hooks/webhooks/useWebhookSources";
import { useChannelSessions } from "@/hooks/channels/useChannelSessions";
import {
  TRIGGER_LABELS,
  ACTION_LABELS,
  acaoOferecida,
  gatilhoOferecido,
  type TriggerEvent,
  type ActionType,
} from "./labels";
import { useCapacidadesLigadas, useModulosLigados } from "@/hooks/auth/AuthProvider";
import { ActionConfigForm, acaoNovaParaOGatilho, defaultActionConfig, type ActionItem } from "./ActionConfigForm";
import { EtapaDeQualquerFunil } from "./EtapaDeQualquerFunil";
import { FunilDaCondicao, HotelDaCondicao } from "./ValoresDeCondicao";
import { ValorDaCondicaoDoContato } from "./CondicaoDoContato";
import { useT } from "@/hooks/i18n/useT";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rule: AutomationRuleRow | null;
}

export type Op = ConditionOp;

interface ConditionRow {
  field: string;
  op: Op;
  value: string;
}

/**
 * Como o grupo do TOPO combina as condições (#2727). O motor guarda a lista
 * simples ou um grupo `{all:…}`/`{any:…}` do TOPO (a porta recusa aninhamento;
 * ver `conditionGroupSchema`); a tela expõe esse grupo e serializa
 * `todas` como a lista simples (o formato antigo, ≡ `all`) e `qualquer` como
 * `{any:[…]}`. Grupos ANINHADOS são do modelo/avaliador, não desta tela.
 */
type ModoDoGrupo = "todas" | "qualquer";

export interface CuratedField {
  value: string;
  label: string;
  op: Op;
  /**
   * Como o campo pede o valor: `stage` desenha o seletor de etapas; `pipeline`
   * o de funis e `hotel` o de hotéis (`ValoresDeCondicao`); `sim_nao`
   * é a condição do contato (#3814) — sim/não, com prazo e tipo na de agenda
   * (`ValorDaCondicaoDoContato`). Ausente = texto livre.
   */
  kind?: "stage" | "sim_nao" | "pipeline" | "hotel";
  /**
   * O campo guarda uma LISTA (tags). Em lista, `contains` é pertinência — a tag
   * inteira, sem diferenciar caixa (decisão do dono, #956) —, e chamar isso de
   * "contém" na tela promete o que o motor não faz: quem lê "contém Google"
   * espera pegar `Google Ads`. O rótulo vira "tem a tag" só nesses campos.
   */
  lista?: true;
}

const LEAD_FIELDS: CuratedField[] = [
  { value: "lead.title", label: "Nome do lead", op: "eq" },
  // Hotelaria T6 (decisão 5): a regra de ganho/perda que não deve rodar para as
  // reservas filtra pelo funil. Serve a qualquer regra de negócio.
  { value: "lead.pipeline_id", label: "Funil do negócio", op: "eq", kind: "pipeline" },
  { value: "lead.tags", label: "Tags do lead", op: "contains", lista: true },
  // utm_* entram pelo webhook em source_metadata (decisão da rota inbound),
  // não em custom_fields — o path aqui tem que apontar pra onde o dado mora.
  { value: "lead.source_metadata.utm_source", label: "Origem (utm_source)", op: "eq" },
  // Os quatro níveis que a ficha do contato mostra, com as MESMAS palavras —
  // dois vocabulários para o mesmo dado fariam o operador montar a regra sobre
  // um campo e ler o resultado em outro.
  { value: "lead.source_metadata.utm_campaign", label: "Campanha (utm_campaign)", op: "eq" },
  { value: "lead.source_metadata.utm_adset", label: "Conjunto (utm_adset)", op: "eq" },
  { value: "lead.source_metadata.utm_ad", label: "Anúncio (utm_ad)", op: "eq" },
  {
    value: "lead.source_metadata.utm_placement",
    label: "Posicionamento (utm_placement)",
    op: "eq",
  },
];
const STAGE_FIELD: CuratedField = {
  value: "event.to_stage_id",
  label: "Etapa de destino",
  op: "eq",
  kind: "stage",
};
const MESSAGE_FIELDS: CuratedField[] = [
  { value: "event.body_preview", label: "Texto da mensagem", op: "contains" },
  { value: "contact.tags", label: "Tags do contato", op: "contains", lista: true },
];
const CONTACT_FIELDS: CuratedField[] = [
  { value: "contact.tags", label: "Tags do contato", op: "contains", lista: true },
  { value: "contact.name", label: "Nome do contato", op: "contains" },
];
/**
 * Hotelaria (T5): quem monta a regra da estadia filtra por QUEM é o hóspede
 * (os campos do contato) e por QUAL hotel da rede — `event.propriedade_id`, que
 * viaja no payload de todo evento `hotelaria.*`. O valor é o id do hotel,
 * escolhido pelo nome (`HotelDaCondicao`, T6).
 */
const HOSPEDAGEM_FIELDS: CuratedField[] = [
  ...CONTACT_FIELDS,
  { value: "event.propriedade_id", label: "Hotel", op: "eq", kind: "hotel" },
];
/**
 * #4900 — as condições do gatilho de CASO.
 *
 * O DESFECHO é condição, e não um terceiro gatilho: "caso resolvido leva o card
 * para Resolvido" e "caso cancelado leva para Cancelado" são a MESMA regra com
 * um filtro, e separar os dois gatilhos obrigaria o operador a manter duas
 * regras para o mesmo assunto. `event.status` é o campo que o emissor grava
 * (`resolved`, `escalated`, `cancelled` no fechamento).
 *
 * O resto são os campos do CONTATO: é ele que a ação usa para achar o card, e
 * "só o cliente VIP" é o filtro que a operação quer — o status do caso já é o
 * gatilho.
 */
const CASO_FIELDS: CuratedField[] = [
  { value: "event.status", label: "Desfecho do caso", op: "eq" },
  ...CONTACT_FIELDS,
];
const TAG_ADDED_FIELD: CuratedField = {
  value: "event.added_tags",
  label: "Tag adicionada",
  op: "contains",
  lista: true,
};

/**
 * O tipo vem do PAYLOAD, não da linha do compromisso, e é de propósito: a linha
 * guarda `event_type_id`, um uuid que ninguém digita numa condição. O nome
 * viajou no evento justamente para caber aqui, e `contém` resolve o caso real
 * ("Manutenção" pega as três).
 */
const AGENDAMENTO_FIELDS: CuratedField[] = [
  { value: "event.event_type_name", label: "Tipo de atendimento", op: "contains" },
  { value: "contact.tags", label: "Tags do contato", op: "contains", lista: true },
];

// A etapa de destino lista as etapas de todos os funis, agrupadas
// (`EtapaDeQualquerFunil`); antes, só as do funil padrão.
export const CURATED_FIELDS: Record<TriggerEvent, CuratedField[]> = {
  "lead.created": LEAD_FIELDS,
  "lead.stage_changed": [...LEAD_FIELDS, STAGE_FIELD],
  // #1528 — os quatro do encerramento/reabertura/atribuição: as condições são
  // as do NEGÓCIO (é dele o desfecho). O motivo da perda não é condição — quem
  // filtra por motivo de perda filtra o campo livre na própria etapa/linha; o
  // que dá para filtrar aqui é o que o lead é (funil, tags, origem).
  "lead.won": LEAD_FIELDS,
  "lead.lost": LEAD_FIELDS,
  "lead.reopened": LEAD_FIELDS,
  "lead.assigned": LEAD_FIELDS,
  "message.received": MESSAGE_FIELDS,
  // O que a regra quer filtrar numa falha é o MOTIVO (só o 131047, só o
  // timeout) e de QUEM é o contato — `event.erro.codigo` é o mesmo valor que a
  // coluna `messages.error_code` grava, então quem compara com o webhook da
  // Meta compara com o mesmo texto aqui.
  "message.failed": [
    { value: "event.erro.codigo", label: "Código do erro", op: "eq" },
    { value: "contact.tags", label: "Tags do contato", op: "contains", lista: true },
  ],
  "lead.tag_added": [...LEAD_FIELDS, TAG_ADDED_FIELD],
  "contact.tag_added": [TAG_ADDED_FIELD],
  // #2812 — quem filtra "o contato ganhou telefone" filtra por QUEM é o contato
  // (tags), como o irmão `contact.birthday`: o telefone em si é o gatilho, e
  // virar condição seria uma regra sempre-verdadeira disfarçada de filtro.
  "contact.phone_added": CONTACT_FIELDS,
  "appointment.created": AGENDAMENTO_FIELDS,
  "appointment.confirmed": AGENDAMENTO_FIELDS,
  "appointment.rescheduled": AGENDAMENTO_FIELDS,
  "appointment.cancelled": AGENDAMENTO_FIELDS,
  // Mesmos campos dos irmãos (#1612): quem filtra o desfecho quer filtrar por
  // QUEM é o contato e de QUEM é o atendimento — "só a Limpeza, e só quem tem
  // a tag cliente". A situação em si NÃO vira condição: ela é o gatilho. Um
  // gatilho "compareceu" com a condição "situação = compareceu" é uma regra
  // que só pode ser verdadeira, e que parece filtro sem filtrar nada.
  "appointment.completed": AGENDAMENTO_FIELDS,
  "appointment.no_show": AGENDAMENTO_FIELDS,
  // O aniversário não tem campo próprio para filtrar: o que a organização quer
  // decidir é sobre QUEM faz aniversário, e não sobre a data. Por isso os campos
  // são os do contato — "só quem tem a tag cliente", tipicamente.
  "contact.birthday": CONTACT_FIELDS,
  // A data do funil dispara sobre o NEGÓCIO, então as condições são as do lead:
  // "só os que estão com a etiqueta vip", "só o que veio do Instagram". O
  // campo de data em si NÃO entra como condição — quem o escolhe é a
  // configuração do gatilho, logo acima.
  "lead.date_field_due": LEAD_FIELDS,
  // #1540 — gatilhos por TEMPO: o N e a direção são da CONFIGURAÇÃO do gatilho,
  // não da condição. Como condição sobra o que a regra sempre quis filtrar —
  // funil (via etapa/tags) e tags do contato.
  "lead.silent_for": LEAD_FIELDS,
  "lead.stage_stale": [...LEAD_FIELDS, STAGE_FIELD],
  // #5354 — a faixa (anterior e nova) é o GATILHO, não condição: virar
  // condição seria a regra "só quando vira quente" escrita como
  // `band_nova = quente`, e isso pertence ao `trigger_config` da #5354 (filtro
  // da faixa de destino), não à lista de campos. Como condição valem os campos
  // do negócio, hidratados no contexto como em qualquer gatilho de lead. A
  // nota como condição (#5355) é dos fluxos de follow-up (#5410), não das
  // regras de automação: aqui ela ainda não está disponível.
  "lead.score_band_changed": LEAD_FIELDS,
  // #1749 — "negócio alterado". A condição própria do gatilho é "o campo X está
  // entre os nomes que a edição mudou"; os VALORES do negócio nunca viajam no
  // evento, e para filtrar pelo valor ATUAL valem os campos do lead (hidratados
  // no contexto), como em qualquer gatilho de negócio.
  "lead.updated": [
    { value: "event.fields", label: "Nome do campo alterado", op: "campo_alterado" },
    ...LEAD_FIELDS,
  ],
  // #4365 — as condições são as do CONTATO: quem monta a regra quer filtrar
  // QUEM ligou (tags, nome), e o fato em si (a ligação perdida) já é o gatilho.
  "voice_call.missed": CONTACT_FIELDS,
  // A ligação feita que ninguém atendeu: mesma régua da recebida, as condições
  // são do contato que a empresa tentou alcançar.
  "voice_call.outbound_unanswered": CONTACT_FIELDS,
  // A nota é a condição própria do gatilho ("só nota 4 ou 5", "só nota até 2"):
  // é ela que separa o pedido de avaliação pública da tarefa para o gestor.
  "satisfaction.rated": [...CONTACT_FIELDS, { value: "event.nota", label: "Nota (1 a 5)", op: "gte" }],
  // Hotelaria (T5): os sete com os mesmos campos — contato e hotel.
  "hotelaria.reserva_confirmada": HOSPEDAGEM_FIELDS,
  "hotelaria.checkin": HOSPEDAGEM_FIELDS,
  "hotelaria.checkout": HOSPEDAGEM_FIELDS,
  "hotelaria.reserva_cancelada": HOSPEDAGEM_FIELDS,
  "hotelaria.nao_compareceu": HOSPEDAGEM_FIELDS,
  "hotelaria.datas_alteradas": HOSPEDAGEM_FIELDS,
  "hotelaria.data_da_estadia": HOSPEDAGEM_FIELDS,
  // #4900 — o caso: desfecho (`event.status`) e os campos do contato.
  "ai.case_opened": CASO_FIELDS,
  "ai.case_closed": CASO_FIELDS,

  // #4075 — o comentário é de um CONTATO que pode nem ter ficha ainda: as
  // condições perguntam por QUEM comentou (tags) e pelo TEXTO do comentário. O
  // post e a palavra são a configuração do gatilho, não condição — como o campo
  // de data no gatilho de data do funil.
  "instagram.comment": [
    { value: "event.text", label: "Texto do comentário", op: "contains" },
    { value: "contact.tags", label: "Tags do contato", op: "contains", lista: true },
  ],
  "order.created": [
    { value: "event.is_pix_pending", label: "PIX pendente (true/false)", op: "eq" },
    { value: "event.payment_method", label: "Forma de pagamento", op: "eq" },
    { value: "event.provider", label: "Plataforma", op: "eq" },
    ...CONTACT_FIELDS,
  ],
  "order.paid": [
    { value: "event.payment_method", label: "Forma de pagamento", op: "eq" },
    { value: "event.provider", label: "Plataforma", op: "eq" },
    ...CONTACT_FIELDS,
  ],
  "order.payment_refused": [
    { value: "event.payment_method", label: "Forma de pagamento", op: "eq" },
    { value: "event.provider", label: "Plataforma", op: "eq" },
    ...CONTACT_FIELDS,
  ],
  "order.tracking_updated": [
    { value: "event.tracking_code", label: "Código de rastreio", op: "eq" },
    { value: "event.provider", label: "Plataforma", op: "eq" },
    ...CONTACT_FIELDS,
  ],
  "cart.abandoned": [
    { value: "event.provider", label: "Plataforma", op: "eq" },
    ...CONTACT_FIELDS,
  ],
  "pagamento.pago": CONTACT_FIELDS,
  "pagamento.a_conferir": CONTACT_FIELDS,
  "pagamento.link_enviado": CONTACT_FIELDS,
  "pagamento.cancelado": CONTACT_FIELDS,
  "pagamento.expirado": CONTACT_FIELDS,
  "pagamento.estornado": CONTACT_FIELDS,
};

export const OP_LABELS: Record<Op, string> = {
  eq: "é",
  neq: "não é",
  contains: "contém",
  not_contains: "não contém",
  is_empty: "está vazio",
  is_not_empty: "está preenchido",
  gt: "maior que",
  gte: "maior ou igual a",
  lt: "menor que",
  lte: "menor ou igual a",
  // #1749 — o operador pergunta ao EVENTO quais campos a edição mudou; o valor
  // da condição é o NOME do campo (ex.: `expected_close_date`), nunca o valor
  // dele. Só existe no gatilho "negócio alterado" — a porta recusa nos outros.
  campo_alterado: "foi alterado",
};

/**
 * Operadores que NÃO pedem valor: "está vazio" e "está preenchido" perguntam
 * pelo campo, não por um texto. A lista é a MESMA do desenho e do avaliador
 * (`OPERADORES_SEM_VALOR`, #2727) — enquanto cada tela tinha a sua cópia, o
 * desenho descartava a condição `is_empty` no save e a regra ia vazia.
 */
const OPS_SEM_VALOR = OPERADORES_SEM_VALOR;

/** Um nó de linha é uma condição de campo (tem `field`), não um grupo. */
function ehLinha(no: ConditionNode): no is { field: string; op: Op; value: string } {
  return typeof no === "object" && no !== null && "field" in no;
}

function emptyCondition(): ConditionRow {
  return { field: "", op: "eq", value: "" };
}

/**
 * O que a regra de data precisa guardar além do gatilho (#989). Os campos do
 * funil são a CHAVE (`pipelines.settings.fields[].key`), não o rótulo: é a
 * chave que endereça o valor em `crm_leads.custom_fields`, e é por ela que a
 * varredura procura.
 */
interface ConfigDaData {
  pipeline_id: string;
  campo: string;
  dias: string;
}

const DIAS_PADRAO = "7";

/**
 * Sentinela dos seletores de recorte (#2483).
 *
 * O Radix recusa `SelectItem` com `value=""`, então "sem filtro" viaja como um
 * valor nomeado e vira `null` na hora de gravar (e `""` no estado, que é o
 * mesmo "todos/qualquer" da limpeza).
 */
const TODOS_OS_FUNIS = "__todos_os_funis__";
const QUALQUER_ETAPA = "__qualquer_etapa__";

/**
 * O que os gatilhos por TEMPO (#1540) guardam além do nome deles: N dias, de
 * QUEM é o silêncio (só no `lead.silent_for`) e se a agenda protege.
 *
 * Mesmo desenho da `ConfigDaData` — o leitor é o MESMO que a varredura usa, e
 * se ele não reconhecer o que está guardado a tela não inventa nada.
 */
interface ConfigDoTempo {
  dias: string;
  direcao: DirecaoDoSilencio;
  proteger_pela_agenda: boolean;
  /**
   * O recorte da varredura (#2483): `""` = todos os funis. A tela passou a
   * DESENHAR o filtro que antes só a API sabia gravar — e a gravá-lo de novo.
   */
  pipeline_id: string;
  /** Recorte da etapa, só no gatilho de etapa parada: `""` = qualquer etapa. */
  stage_id: string;
  /**
   * A janela de RELÓGIO da regra (#4595, saída 2): em que dias da semana e a
   * que hora o aviso pode sair, no fuso da empresa.
   *
   * `hora_da_agenda` é TEXTO pelo mesmo motivo dos outros N da tela: `""` é
   * "sem janela" (o comportamento de antes da feature) e não pode virar `0`,
   * que seria "à meia-noite". `dias_da_agenda` vazio com hora preenchida é
   * "todo dia nessa hora" — a mesma régua de `lib/automation/gatilho-de-agenda.ts`.
   */
  dias_da_agenda: number[];
  hora_da_agenda: string;
}

const QUALQUER_FONTE = "__qualquer_fonte__";

/**
 * Lista digitada com vírgula → lista de verdade (#4075).
 *
 * Espaços nas pontas e item vazio caem fora: "QUERO, , link" é o que sai de um
 * teclado de celular, e uma palavra vazia no banco casaria TODO comentário
 * (`includes("")`). Quem também recusa a lista vazia é o schema.
 */
function separarPorVirgula(texto: string): string[] {
  return texto
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/**
 * A janela do gatilho de tempo sai numa unidade só (#5356): o schema recusa
 * `dias` e `horas` juntos. A tela só desenha dias, então campo vazio numa regra
 * gravada em horas (pela API) mantém as horas, e dias digitados trocam a
 * unidade. Sem isto, a regra em horas não era mais salvável pela tela.
 */
function janelaNumaUnidadeSo(config: Record<string, unknown>): Record<string, unknown> {
  const { dias, horas, ...resto } = config;
  if (Number.isNaN(dias) && horas !== undefined && horas !== null) return { ...resto, horas };
  return { ...resto, dias };
}

/**
 * #4595 — os rótulos dos dias, na ordem de `DIAS_DA_SEMANA` (domingo = 0).
 *
 * As MESMAS palavras da recorrência de tarefas: quem montou "toda segunda às
 * 9h" numa tarefa lê os botões iguais aqui, e o dicionário não ganha um segundo
 * vocabulário para a mesma escolha.
 */
const ROTULOS_DOS_DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"] as const;

/**
 * A janela de relógio (#4595) no formato da API: `null` quando não há hora
 * (sem janela — o comportamento de antes da feature) e `{dias, hora}` quando
 * há. Hora digitada fora de 0–23 NÃO é corrigida aqui: o schema recusa com a
 * frase própria, e a tela mostra o erro em vez de gravar um horário que o motor
 * não vai respeitar.
 */
function agendaDaTela(config: ConfigDoTempo): AgendaDoGatilho | null {
  const texto = config.hora_da_agenda.trim();
  if (texto === "") return null;
  return { dias: [...config.dias_da_agenda].sort((a, b) => a - b), hora: Number(texto) };
}

export function RuleEditor({ open, onOpenChange, rule }: Props) {
  const t = useT();
  const modulosLigados = useModulosLigados();
  const capacidadesLigadas = useCapacidadesLigadas();
  const isEdit = !!rule;
  const [name, setName] = React.useState("");
  const [triggerEvent, setTriggerEvent] = React.useState<TriggerEvent | "">("");
  const [conditions, setConditions] = React.useState<ConditionRow[]>([]);
  const [modoDasCondicoes, setModoDasCondicoes] = React.useState<ModoDoGrupo>("todas");
  const [advancedRows, setAdvancedRows] = React.useState<Record<number, boolean>>({});
  const [actions, setActions] = React.useState<ActionItem[]>([]);
  const [configDaData, setConfigDaData] = React.useState<ConfigDaData>({
    pipeline_id: "",
    campo: "",
    dias: DIAS_PADRAO,
  });
  const [configDaEstadiaNaTela, setConfigDaEstadiaNaTela] =
    React.useState<EstadiaNaTela>(ESTADIA_PADRAO_NA_TELA);
  const [configDoTempo, setConfigDoTempo] = React.useState<ConfigDoTempo>({
    dias: DIAS_PADRAO,
    direcao: "da_equipe",
    proteger_pela_agenda: false,
    pipeline_id: "",
    stage_id: "",
    dias_da_agenda: [],
    hora_da_agenda: "",
  });
  /**
   * A configuração do gatilho do COMENTÁRIO (#4075), como TEXTO separado por
   * vírgula — é o formato que o operador digita ("QUERO, link, preço").
   *
   * A conversão para lista acontece no salvar, e o schema é quem recusa lista
   * vazia de palavras: campo vazio não vira "vale para todo comentário".
   */
  const [configDoComentarioNaTela, setConfigDoComentarioNaTela] = React.useState({
    posts: "",
    palavras: "",
  });
  const [webhookSourceId, setWebhookSourceId] = React.useState(QUALQUER_FONTE);
  /**
   * "Dias de antecedência" do aniversário (#3726), como TEXTO.
   *
   * Texto porque o campo vazio precisa virar `NaN` (recusado pelo schema) e não
   * um `0` silencioso — o mesmo cuidado dos outros N da tela. `"0"` é o
   * comportamento histórico: avisar no próprio dia.
   */
  const [antecedenciaDoAniversario, setAntecedenciaDoAniversario] = React.useState("0");
  /**
   * "No máximo uma vez por contato" (#2974), do gatilho de contato novo.
   *
   * A opção é gravada LIGADA ou DESLIGADA (o schema recusa qualquer outra
   * coisa), então o estado é booleano e o `false` também vai para a API: sem
   * isso o `merge` do `configAoSalvarDaTela` faria um `true` guardado
   * sobreviver, e o operador não conseguiria desligar.
   */
  const [umaVezPorContato, setUmaVezPorContato] = React.useState(false);
  /**
   * "Não repetir para o mesmo contato por N horas" (#2974, fatia 2), como TEXTO.
   *
   * Texto porque campo vazio é "sem intervalo" — `Number("")` é `0`, que viraria
   * "não repete por zero hora" (ou seja, nada). O mesmo cuidado dos outros N da
   * tela. A régua de leitura/gravação mora em `lib/automation/limite-por-contato`
   * para a gaveta e o desenho não divergirem.
   */
  const [repetirAposHoras, setRepetirAposHoras] = React.useState("");

  const create = useCreateAutomationRule();
  const update = useUpdateAutomationRule();
  const saving = create.isPending || update.isPending;

  const { data: pipelinesRes } = usePipelines();
  const { data: sourcesRes } = useWebhookSources();
  const webhookSources = sourcesRes?.data ?? [];
  // As etapas do funil escolhido no bloco de TEMPO (#2483): segundo consumidor
  // do MESMO hook, com o funil do formulário em vez do padrão.
  const { data: boardDoTempo } = usePipelineStages(configDoTempo.pipeline_id || null);
  const etapasDoTempo = boardDoTempo?.data?.stages ?? [];

  React.useEffect(() => {
    if (!open) return;
    setName(rule?.name ?? "");
    setTriggerEvent((rule?.trigger_event as TriggerEvent) ?? "");
    // O guardado é a lista simples (formato antigo, ≡ "todas") ou um grupo
    // `{all|any}` (§#2727). A tela lê o grupo do TOPO; um grupo aninhado dentro
    // dele é do modelo, não desta tela, e não é desenhado aqui.
    const guardadas: Conditions = rule?.conditions ?? [];
    const listaDoTopo = Array.isArray(guardadas) ? guardadas : (guardadas.any ?? guardadas.all ?? []);
    setModoDasCondicoes(!Array.isArray(guardadas) && Array.isArray(guardadas.any) ? "qualquer" : "todas");
    setConditions(
      listaDoTopo
        .filter(ehLinha)
        .map((c) => ({ field: c.field, op: c.op as Op, value: c.value })),
    );
    setAdvancedRows({});
    setActions((rule?.actions as ActionItem[] | undefined) ?? []);
    const sourceId = rule?.trigger_config?.webhook_source_id;
    setWebhookSourceId(typeof sourceId === "string" ? sourceId : QUALQUER_FONTE);
    // #4075 — o MESMO leitor que o motor usa (`comentarioCasa`). Regra antiga
    // (sem as chaves) abre com os dois campos vazios, e o schema recusa salvar
    // sem palavra — em vez de a tela inventar "qualquer palavra".
    const comentarioGuardado = configDoComentario(rule?.trigger_config);
    setConfigDoComentarioNaTela({
      posts: (comentarioGuardado?.posts ?? []).join(", "),
      palavras: (comentarioGuardado?.palavras ?? []).join(", "),
    });
    setUmaVezPorContato(rule?.trigger_config?.uma_vez_por_contato === true);
    // O intervalo pela MESMA régua do motor: valor guardado fora de 1..720 abre
    // como vazio, em vez de a tela mostrar um N que o motor não vai respeitar.
    const horas = horasDoIntervaloNaConfig(rule?.trigger_config);
    setRepetirAposHoras(horas === null ? "" : String(horas));
    // #3726 — o leitor é o MESMO da varredura. Regra antiga (sem a chave) abre
    // com 0, que é o comportamento que ela já tem no banco.
    setAntecedenciaDoAniversario(
      String(configDoAniversario(rule?.trigger_config)?.dias_antecedencia ?? 0),
    );
    // A configuração salva volta pelo MESMO leitor que a varredura usa: se ela
    // não reconhece o que está guardado, a tela não inventa nada e o operador
    // reescolhe — em vez de a tela mostrar um funil que o cron ignora.
    const guardada = configDoGatilhoDeData(rule?.trigger_config);
    setConfigDaData(
      guardada
        ? {
            pipeline_id: guardada.pipeline_id,
            campo: guardada.campo,
            dias: String(guardada.dias),
          }
        : { pipeline_id: "", campo: "", dias: DIAS_PADRAO },
    );
    // Hotelaria (T5): o MESMO leitor da varredura; torta abre na véspera da chegada.
    setConfigDaEstadiaNaTela(estadiaNaTela(rule?.trigger_config));
    const silencioGuardado = configDoSilencio(rule?.trigger_config);
    const etapaGuardada = configDaEtapaParada(rule?.trigger_config);
    const tempoGuardado = silencioGuardado ?? etapaGuardada;
    setConfigDoTempo({
      dias: tempoGuardado
        ? tempoGuardado.dias === null
          ? ""
          : String(tempoGuardado.dias)
        : DIAS_PADRAO,
      direcao: silencioGuardado ? silencioGuardado.direcao : "da_equipe",
      proteger_pela_agenda: tempoGuardado ? tempoGuardado.proteger_pela_agenda : false,
      // A tela agora MOSTRA o recorte gravado (#2483): `""` quando não há, que
      // é o mesmo "todos/qualquer" da limpeza. Nada é inventado.
      pipeline_id: tempoGuardado?.pipeline_id ?? "",
      stage_id: etapaGuardada?.stage_id ?? "",
      // A janela de relógio (#4595) volta pelo mesmo leitor da varredura: sem
      // `agenda` gravada, a hora abre vazia e nenhum dia fica marcado.
      dias_da_agenda: tempoGuardado?.agenda?.dias ?? [],
      hora_da_agenda: tempoGuardado?.agenda ? String(tempoGuardado.agenda.hora) : "",
    });
  }, [open, rule]);

  // As duas condições do contato valem em QUALQUER gatilho: elas perguntam pelo
  // contato do evento, não pelo evento. Por isso entram depois das do gatilho,
  // e não na tabela de cada um (que é por tipo de evento).
  //
  // A condição do CHECKLIST (#4717 item 5) é do NEGÓCIO: só aparece nos
  // gatilhos de NEGÓCIO, os que o motor hidrata com `context.lead` (entidade
  // `crm_lead`) — inclusive etapa parada, silêncio, data e edição, que são os
  // que reavaliam o card sem um evento novo. Oferecê-la num gatilho de contato
  // seria oferecer a regra que nunca dispara.
  const ehGatilhoDeNegocio = triggerEvent
    ? ENTIDADE_ESPERADA_POR_GATILHO[triggerEvent] === "crm_lead"
    : false;
  const curatedFields: CuratedField[] = triggerEvent
    ? [
        ...CURATED_FIELDS[triggerEvent],
        ...CONDICOES_DO_CONTATO,
        ...(ehGatilhoDeNegocio ? CONDICOES_DO_CHECKLIST : []),
      ]
    : [];
  const ehGatilhoDeData = triggerEvent === GATILHO_DE_DATA_DO_FUNIL;
  const ehGatilhoDaEstadia = triggerEvent === GATILHO_DA_ESTADIA;
  const ehGatilhoDeTempo =
    triggerEvent === GATILHO_SILENCIO || triggerEvent === GATILHO_ETAPA_PARADA;
  const ehGatilhoDeNovoContato = triggerEvent === "lead.created";
  const ehGatilhoDoAniversario = triggerEvent === "contact.birthday";
  const ehGatilhoDoComentario = triggerEvent === GATILHO_COMENTARIO;
  // #6317 — o gatilho de comentário só dispara se a assinatura do canal social
  // pedir `comment.received`. A rota `/api/v1/channel-sessions` entrega, só para
  // o canal social, a marca derivada da metadata (`webhook_social_desatualizado`);
  // conexão criada antes do #6283 fica marcada até alguém clicar em
  // "Ressincronizar webhook" em Conexões › Redes sociais. Só consulta nos
  // gatilhos de comentário: nos outros a lista não é necessária.
  const { data: sessoesDosCanais } = useChannelSessions({ enabled: ehGatilhoDoComentario });
  const temConexaoSocialDesatualizada =
    (sessoesDosCanais ?? []).some((canal) => canal.webhook_social_desatualizado === true);
  const camposDeData = camposDeDataDoNegocio(
    (pipelinesRes?.data ?? []).find((p) => p.id === configDaData.pipeline_id)?.settings ?? null,
  );

  const updateCondition = (idx: number, patch: Partial<ConditionRow>) => {
    setConditions((prev) => prev.map((c, i) => (i === idx ? { ...c, ...patch } : c)));
  };

  const removeCondition = (idx: number) => {
    setConditions((prev) => prev.filter((_, i) => i !== idx));
  };

  const addCondition = () => {
    setConditions((prev) => [...prev, emptyCondition()]);
  };

  const addAction = (type: ActionType) => {
    setActions((prev) => [...prev, acaoNovaParaOGatilho(defaultActionConfig(type), triggerEvent)]);
  };

  const removeAction = (idx: number) => {
    setActions((prev) => prev.filter((_, i) => i !== idx));
  };

  const moveAction = (idx: number, dir: -1 | 1) => {
    setActions((prev) => {
      const next = [...prev];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      const a = next[idx];
      const b = next[target];
      if (!a || !b) return prev;
      next[idx] = b;
      next[target] = a;
      return next;
    });
  };

  const onSubmit = async () => {
    const payload = {
      name,
      trigger_event: triggerEvent,
      // Serializa o grupo do topo: "todas" ⇒ a lista simples (formato antigo,
      // compatível) e "qualquer" ⇒ `{any:[…]}`. Operador sem valor não exige o
      // campo de valor. Regra sem condição nenhuma vai como `[]` nos dois modos.
      conditions: (() => {
        const linhas = conditions
          .filter((c) => c.field.trim() && (OPS_SEM_VALOR.has(c.op) || c.value.trim()))
          .map((c) => ({
            field: c.field.trim(),
            op: c.op,
            value: OPS_SEM_VALOR.has(c.op) ? "" : c.value.trim(),
          }));
        const resultado: Conditions =
          linhas.length === 0 || modoDasCondicoes === "todas" ? linhas : { any: linhas };
        return resultado;
      })(),
      actions,
      // `Number("")` é 0 — o que gravaria "avisar no dia" para quem não
      // digitou nada. O campo vazio vira `NaN`, que o schema recusa com a
      // mensagem certa em vez de aceitar um zero silencioso.
      //
      // As duas ramificações preservam o que a tela NÃO edita (issue #2483):
      // o `pipeline_id`/`stage_id` gravados pela API sobrevivem ao salvar. Ver
      // `configAoSalvarDaTela`.
      trigger_config: ehGatilhoDeData
        ? configAoSalvarDaTela({
            gatilhoDaRegra: rule?.trigger_event,
            configDaRegra: rule?.trigger_config,
            gatilhoDaTela: triggerEvent,
            configDaTela: {
              pipeline_id: configDaData.pipeline_id,
              campo: configDaData.campo,
              dias: configDaData.dias.trim() === "" ? Number.NaN : Number(configDaData.dias),
            },
          })
        : ehGatilhoDaEstadia
          ? configAoSalvarDaTela({
              gatilhoDaRegra: rule?.trigger_event,
              configDaRegra: rule?.trigger_config,
              gatilhoDaTela: triggerEvent,
              configDaTela: estadiaDaTela(configDaEstadiaNaTela),
            })
        : ehGatilhoDeTempo
          ? (() => {
              // #4595 — a janela de relógio. Sem hora não há janela, e a chave
              // precisa SAIR do que está gravado: o merge com a configuração
              // antiga a manteria para sempre, e o operador não teria como
              // desligar a restrição (mesmo cuidado do `repetir_apos_horas`).
              const agenda = agendaDaTela(configDoTempo);
              const config = janelaNumaUnidadeSo(
                configAoSalvarDaTela({
                  gatilhoDaRegra: rule?.trigger_event,
                  configDaRegra: rule?.trigger_config,
                  gatilhoDaTela: triggerEvent,
                  configDaTela: {
                    // O mesmo cuidado do gatilho de data: campo vazio vira NaN e o
                    // schema recusa com a mensagem certa, em vez de gravar N=0.
                    dias: configDoTempo.dias.trim() === "" ? Number.NaN : Number(configDoTempo.dias),
                    ...(triggerEvent === GATILHO_SILENCIO
                      ? { direcao: configDoTempo.direcao }
                      : {}),
                    proteger_pela_agenda: configDoTempo.proteger_pela_agenda,
                    // O recorte da varredura (#2483): a tela DESENHA e GRAVA o funil
                    // (nos dois gatilhos de tempo) e a etapa (só no de etapa
                    // parada). "" = todos/qualquer, que a API guarda como `null`.
                    pipeline_id: configDoTempo.pipeline_id || null,
                    ...(triggerEvent === GATILHO_ETAPA_PARADA
                      ? { stage_id: configDoTempo.stage_id || null }
                      : {}),
                    ...(agenda ? { agenda } : {}),
                  },
                }),
              );
              if (!agenda) delete config.agenda;
              return config;
            })()
          : ehGatilhoDeNovoContato
            ? (() => {
                // Trilha idêntica à de `triggerConfigDaTela` (o desenho): o N vai
                // pela régua compartilhada, e "sem intervalo" APAGA a chave
                // depois do merge — omitir deixaria um `repetir_apos_horas`
                // guardado para sempre, e o operador não teria como desligar.
                const horas = horasDoIntervaloDaTela(repetirAposHoras, umaVezPorContato);
                const config = configAoSalvarDaTela({
                  gatilhoDaRegra: rule?.trigger_event,
                  configDaRegra: rule?.trigger_config,
                  gatilhoDaTela: triggerEvent,
                  configDaTela: {
                    webhook_source_id: webhookSourceId === QUALQUER_FONTE ? null : webhookSourceId,
                    // Ligado OU desligado, sempre gravado (#2974): omitir o
                    // `false` faria o merge abaixo manter um `true` guardado e a
                    // opção não poderia ser desligada pela tela.
                    uma_vez_por_contato: umaVezPorContato,
                    ...(horas !== null ? { repetir_apos_horas: horas } : {}),
                  },
                });
                if (horas === null) delete config.repetir_apos_horas;
                return config;
              })()
            : ehGatilhoDoAniversario
              ? configAoSalvarDaTela({
                  gatilhoDaRegra: rule?.trigger_event,
                  configDaRegra: rule?.trigger_config,
                  gatilhoDaTela: triggerEvent,
                  configDaTela: {
                    // #3726 — o N de antecedência é a ÚNICA configuração deste
                    // gatilho. Campo vazio vira NaN, que o safeParse desta tela
                    // recusa antes de qualquer envio, em vez de gravar 0 calado.
                    // Pela API é outra conta: `null` NÃO é recusado — o
                    // `configDoAniversario` o lê como 0 (no dia).
                    dias_antecedencia:
                      antecedenciaDoAniversario.trim() === ""
                        ? Number.NaN
                        : Number(antecedenciaDoAniversario),
                  },
                })
              : ehGatilhoDoComentario
                ? configAoSalvarDaTela({
                    gatilhoDaRegra: rule?.trigger_event,
                    configDaRegra: rule?.trigger_config,
                    gatilhoDaTela: triggerEvent,
                    configDaTela: {
                      // Lista vazia de POSTS é "qualquer post" (o caso do
                      // anúncio). Lista vazia de PALAVRAS é recusada pelo
                      // schema: sem palavra não há gatilho, e "qualquer
                      // comentário" responderia até a reclamação.
                      posts: separarPorVirgula(configDoComentarioNaTela.posts),
                      palavras: separarPorVirgula(configDoComentarioNaTela.palavras),
                    },
                  })
                : // Gatilho sem configuração própria: `configDaTela` vazio devolve o
              // que está guardado quando o gatilho não mudou — é assim que uma
              // opção gravada pela API (o "uma vez por contato", #2974, cujo
              // controle só é desenhado no gatilho de contato novo) sobrevive a
              // abrir e salvar nesta gaveta em vez de sumir. Trocando o gatilho,
              // o resultado é `{}`, como sempre foi.
              configAoSalvarDaTela({
                gatilhoDaRegra: rule?.trigger_event,
                configDaRegra: rule?.trigger_config,
                gatilhoDaTela: triggerEvent,
                configDaTela: {},
              }),
    };
    const parsed = createAutomationRuleSchema.safeParse(payload);
    if (!parsed.success) {
      toast.error(t(parsed.error.issues[0]?.message ?? "Revise os campos da automação."));
      return;
    }
    try {
      if (rule) {
        await update.mutateAsync({ id: rule.id, ...parsed.data });
        toast.success(t("Automação atualizada."));
      } else {
        await create.mutateAsync(parsed.data);
        toast.success(t("Automação criada — ligue quando estiver pronta."));
      }
      onOpenChange(false);
    } catch {
      /* showApiError já mostrou o toast */
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>{isEdit ? t("Editar automação") : t("Nova automação")}</SheetTitle>
          <SheetDescription>
            {t(
              "Monte a regra em três passos: quando algo acontece, opcionalmente confira uma condição, e então dispare uma ou mais ações.",
            )}
          </SheetDescription>
        </SheetHeader>

        <div className="mt-6 space-y-8">
          <div className="space-y-2">
            <Label htmlFor="rule-name">{t("Nome da automação")}</Label>
            <Input
              id="rule-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("Boas-vindas a contato novo")}
              maxLength={120}
            />
          </div>

          <section className="space-y-2">
            <h3 className="text-lg font-semibold text-text">{t("QUANDO")}</h3>
            <Select
              value={triggerEvent}
              onValueChange={(v) => {
                setTriggerEvent(v as TriggerEvent);
                if (!isEdit) setActions((prev) => prev.map((a) => acaoNovaParaOGatilho(a, v)));
                setConditions([]);
                setModoDasCondicoes("todas");
                setAdvancedRows({});
                if (v !== "lead.created") setWebhookSourceId(QUALQUER_FONTE);
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder={t("Escolha o gatilho")} />
              </SelectTrigger>
              <SelectContent>
                {TRIGGER_EVENTS.filter((ev) => gatilhoOferecido(ev, capacidadesLigadas, triggerEvent, modulosLigados)).map((ev) => (
                  <SelectItem key={ev} value={ev}>
                    {t(TRIGGER_LABELS[ev])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* O gatilho fica oferecido a toda organização (quem avisa é um
                sistema de voz de fora, que o CRM não enxerga antes do primeiro
                aviso). A frase diz do que ele depende, para a regra montada
                sem esse sistema não parecer quebrada. */}
            {triggerEvent === "voice_call.outbound_unanswered" ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  "Só dispara quando um sistema de voz conectado ao CRM avisa que uma ligação feita por ele não foi atendida.",
                )}
              </p>
            ) : null}

            {ehGatilhoDeNovoContato ? (
              <div className="space-y-1 rounded-sm border border-border p-3">
                <Label>{t("Fonte do formulário")}</Label>
                <Select value={webhookSourceId} onValueChange={setWebhookSourceId}>
                  <SelectTrigger aria-label={t("Fonte do formulário")}>
                    <SelectValue placeholder={t("Qualquer fonte")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={QUALQUER_FONTE}>{t("Qualquer fonte")}</SelectItem>
                    {webhookSourceId !== QUALQUER_FONTE && !webhookSources.some((source) => source.id === webhookSourceId) ? (
                      <SelectItem value={webhookSourceId}>{t("Fonte removida")}</SelectItem>
                    ) : null}
                    {webhookSources.map((source) => (
                      <SelectItem key={source.id} value={source.id}>{source.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {t("Escolha uma fonte para limitar esta automação a um formulário. Qualquer fonte mantém o comportamento geral.")}
                </p>
                {/* #2974 — o limite por contato. Fica no gatilho de contato novo,
                    que é o caso relatado (o lead volta pelo mesmo anúncio e
                    recebia a sequência inteira outra vez). */}
                <label className="mt-3 flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={umaVezPorContato}
                    onChange={(e) => setUmaVezPorContato(e.target.checked)}
                  />
                  {t("Rodar no máximo uma vez por contato")}
                </label>
                <p className="text-xs text-muted-foreground">
                  {t("Ligado, esta automação roda uma única vez para cada contato: se ele voltar pelo mesmo anúncio, a sequência não repete. A execução fica registrada na aba Atividade, e a próxima entrada deste contato só registra que a regra foi pulada.")}
                </p>
                {/* #2974, fatia 2 — o intervalo mínimo. Fica AO LADO do
                    checkbox, e não numa terceira opção: são o mesmo limite por
                    contato, com duas respostas possíveis para "quando pode de
                    novo". Desabilitado com "uma vez" ligado porque as duas não
                    convivem pela tela. */}
                <div className="mt-3 space-y-1">
                  <Label htmlFor="repetir-apos-horas">
                    {t("Não repetir para o mesmo contato por (horas)")}
                  </Label>
                  <Input
                    id="repetir-apos-horas"
                    type="number"
                    inputMode="numeric"
                    className="w-40"
                    value={repetirAposHoras}
                    min={INTERVALO_POR_CONTATO_MIN_HORAS}
                    max={INTERVALO_POR_CONTATO_MAX_HORAS}
                    disabled={umaVezPorContato}
                    onChange={(e) => setRepetirAposHoras(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    {umaVezPorContato
                      ? t("Desligue “rodar no máximo uma vez por contato” para usar um intervalo.")
                      : t("Deixe vazio para não ter intervalo. Com um número, a automação não repete para o mesmo contato antes de passar esse tanto de horas (1 a 720, ou seja até 30 dias). O contador é por contato e por automação, e sobrevive a reinício.")}
                  </p>
                </div>
              </div>
            ) : null}

            {/* #3726 — o aniversário pode avisar ANTES do dia. O 0 é o
                comportamento histórico (no próprio dia, às 9h locais) e é o que
                toda regra gravada antes desta versão tem no banco. */}
            {ehGatilhoDoAniversario ? (
              <div className="space-y-2 rounded-sm border border-border p-3">
                <div className="w-40 space-y-1">
                  <Label htmlFor="dias-de-antecedencia">{t("Dias de antecedência")}</Label>
                  <Input
                    id="dias-de-antecedencia"
                    type="number"
                    inputMode="numeric"
                    value={antecedenciaDoAniversario}
                    min={0}
                    max={DIAS_DE_ANTECEDENCIA_MAX}
                    onChange={(e) => setAntecedenciaDoAniversario(e.target.value)}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "O aviso sai N dias antes da data de nascimento, sempre às 9h no fuso da organização. Deixe 0 para avisar no próprio dia. Cada contato recebe um aviso por ano, por automação.",
                  )}
                </p>
              </div>
            ) : null}

            {/* #4075 — o comentário num post do Instagram. O post é o RECORTE
                e a palavra é o GATILHO: posts vazios valem para o perfil
                inteiro (o caso do anúncio), palavra vazia é recusada pelo
                schema — uma regra sem palavra responderia até a reclamação. */}
            {ehGatilhoDoComentario ? (
              <div className="space-y-3 rounded-sm border border-border p-3">
                {temConexaoSocialDesatualizada ? (
                  <p
                    role="note"
                    className="rounded-md border border-destructive p-3 text-sm text-destructive"
                  >
                    <strong>{t("Ressincronize o webhook para receber comentários.")}</strong>{" "}
                    {t(
                      "Abra Conexões › Redes sociais e clique em “Ressincronizar webhook”.",
                    )}
                  </p>
                ) : null}
                <p className="text-sm text-muted-foreground">
                  {t(
                    "A automação roda quando alguém comentar um destes posts com uma destas palavras. Acentos e maiúsculas não importam.",
                  )}
                </p>
                <div className="space-y-1">
                  <Label htmlFor="posts-do-comentario">{t("Posts (opcional)")}</Label>
                  <Input
                    id="posts-do-comentario"
                    value={configDoComentarioNaTela.posts}
                    onChange={(e) =>
                      setConfigDoComentarioNaTela((prev) => ({ ...prev, posts: e.target.value }))
                    }
                    placeholder={t("Qualquer post do perfil")}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Cole o link do post (abra o post e copie o endereço). Separe por vírgula. Deixe vazio para valer em qualquer post do perfil.",
                    )}
                  </p>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="palavras-do-comentario">{t("Palavras-chave")}</Label>
                  <Input
                    id="palavras-do-comentario"
                    value={configDoComentarioNaTela.palavras}
                    onChange={(e) =>
                      setConfigDoComentarioNaTela((prev) => ({ ...prev, palavras: e.target.value }))
                    }
                    placeholder={t("ex.: QUERO")}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Separe por vírgula. O comentário dispara quando o texto contiver uma destas palavras.",
                    )}
                  </p>
                </div>
              </div>
            ) : null}

            {/* Hotelaria (T5): âncora e N dias. Sem eles a varredura não sabe
                que dia procurar — o schema da API também recusa. */}
            {ehGatilhoDaEstadia ? (
              <div className="rounded-sm border border-border p-3">
                <CamposDaEstadia
                  valor={configDaEstadiaNaTela}
                  onChange={setConfigDaEstadiaNaTela}
                  idDoCampo="dias-da-estadia"
                />
              </div>
            ) : null}

            {/* O gatilho de DATA só sabe onde olhar se a regra disser o funil e
                o campo: o campo de data pertence a UM funil. Sem esta escolha a
                regra é salva e nunca dispara — por isso o schema da API também
                a recusa. */}
            {ehGatilhoDeData ? (
              <div className="space-y-3 rounded-sm border border-border p-3">
                <p className="text-sm text-muted-foreground">
                  {t(
                    "O aviso sai no dia em que faltarem N dias para a data, uma vez por negócio. Para avisar DEPOIS da data, use N negativo — -60 confirma a entrega 60 dias após o casamento.",
                  )}
                </p>
                <div className="flex flex-wrap items-end gap-3">
                  <div className="flex-1 basis-52 space-y-1">
                    <Label>{t("Funil do campo")}</Label>
                    <Select
                      value={configDaData.pipeline_id}
                      onValueChange={(v) =>
                        // Trocar de funil zera o campo: a chave de um funil não
                        // existe no outro, e manter a antiga seria gravar uma
                        // regra que não acha o valor.
                        setConfigDaData((prev) => ({ ...prev, pipeline_id: v, campo: "" }))
                      }
                    >
                      <SelectTrigger>
                        <SelectValue placeholder={t("Escolha o funil")} />
                      </SelectTrigger>
                      <SelectContent>
                        {(pipelinesRes?.data ?? []).map((pipeline) => (
                          <SelectItem key={pipeline.id} value={pipeline.id}>
                            {pipeline.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex-1 basis-52 space-y-1">
                    <Label>{t("Campo de data")}</Label>
                    <Select
                      value={configDaData.campo}
                      onValueChange={(v) => setConfigDaData((prev) => ({ ...prev, campo: v }))}
                      disabled={camposDeData.length === 0}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder={t("Escolha o campo")} />
                      </SelectTrigger>
                      <SelectContent>
                        {camposDeData.map((campo) => (
                          <SelectItem key={campo.key} value={campo.key}>
                            {campo.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="w-40 space-y-1">
                    <Label htmlFor="dias-da-data">{t("Faltam N dias")}</Label>
                    <Input
                      id="dias-da-data"
                      type="number"
                      inputMode="numeric"
                      value={configDaData.dias}
                      min={DIAS_MIN}
                      max={DIAS_MAX}
                      onChange={(e) =>
                        setConfigDaData((prev) => ({ ...prev, dias: e.target.value }))
                      }
                    />
                  </div>
                </div>
                {configDaData.pipeline_id && camposDeData.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Este funil ainda não tem campo de data. Cadastre um em Funis → Campos personalizados para poder escolhê-lo aqui.",
                    )}
                  </p>
                ) : null}
              </div>
            ) : null}

            {/* #1540 — os gatilhos por TEMPO: N dias, de quem é o silêncio, e a
                proteção de agenda. Sem esta escolha a regra é salva e a
                varredura não sabe onde olhar — por isso o schema da API também
                a recusa. */}
            {ehGatilhoDeTempo ? (
              <div className="space-y-3 rounded-sm border border-border p-3">
                <p className="text-sm text-muted-foreground">
                  {triggerEvent === GATILHO_SILENCIO
                    ? t(
                        "O lembrete sai quando se passarem N dias sem mensagem na direção escolhida. Chegando mensagem nova, o relógio zera — e um novo silêncio de N dias gera outro lembrete. Nada é enviado ao cliente.",
                      )
                    : t(
                        "O lembrete sai quando se passarem N dias com o card na mesma etapa. Mudando a etapa, o relógio zera. Nada é enviado ao cliente.",
                      )}
                </p>
                <div className="flex flex-wrap items-end gap-3">
                  <div className="w-40 space-y-1">
                    <Label htmlFor="dias-do-tempo">{t("Depois de N dias")}</Label>
                    <Input
                      id="dias-do-tempo"
                      type="number"
                      inputMode="numeric"
                      value={configDoTempo.dias}
                      min={1}
                      max={3650}
                      onChange={(e) =>
                        setConfigDoTempo((prev) => ({ ...prev, dias: e.target.value }))
                      }
                    />
                  </div>

                  {triggerEvent === GATILHO_SILENCIO ? (
                    <div className="flex-1 basis-52 space-y-1">
                      <Label>{t("Silêncio de")}</Label>
                      <Select
                        value={configDoTempo.direcao}
                        onValueChange={(v) =>
                          setConfigDoTempo((prev) => ({
                            ...prev,
                            direcao: v as DirecaoDoSilencio,
                          }))
                        }
                      >
                        <SelectTrigger>
                          <SelectValue placeholder={t("De quem é o silêncio")} />
                        </SelectTrigger>
                        <SelectContent>
                          {DIRECOES_DO_SILENCIO.map((direcao) => (
                            <SelectItem key={direcao} value={direcao}>
                              {t(
                                direcao === "da_equipe"
                                  ? "Da equipe (nós não falamos)"
                                  : direcao === "do_cliente"
                                    ? "Do cliente (ele não respondeu)"
                                    : "De qualquer um",
                              )}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : null}
                </div>

                {/* #2483 — o recorte da varredura, agora DESENHADO. Antes
                    desta escolha a regra valia para todos os funis e a tela não
                    dizia isso; "Todos os funis"/"Qualquer etapa" voltam a esse
                    `null` que a API já grava. */}
                <div className="flex flex-wrap items-end gap-3">
                  <div className="flex-1 basis-52 space-y-1">
                    <Label>{t("Funil")}</Label>
                    <Select
                      value={configDoTempo.pipeline_id || TODOS_OS_FUNIS}
                      onValueChange={(v) =>
                        setConfigDoTempo((prev) => ({
                          ...prev,
                          pipeline_id: v === TODOS_OS_FUNIS ? "" : v,
                          // Trocar de funil (ou limpar) zera a etapa: uma etapa
                          // não existe no outro funil.
                          stage_id: "",
                        }))
                      }
                    >
                      <SelectTrigger aria-label={t("Funil")}>
                        <SelectValue placeholder={t("Todos os funis")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={TODOS_OS_FUNIS}>{t("Todos os funis")}</SelectItem>
                        {(pipelinesRes?.data ?? []).map((pipeline) => (
                          <SelectItem key={pipeline.id} value={pipeline.id}>
                            {pipeline.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {triggerEvent === GATILHO_ETAPA_PARADA ? (
                    <div className="flex-1 basis-52 space-y-1">
                      <Label>{t("Etapa")}</Label>
                      <Select
                        value={configDoTempo.stage_id || QUALQUER_ETAPA}
                        onValueChange={(v) =>
                          setConfigDoTempo((prev) => ({
                            ...prev,
                            stage_id: v === QUALQUER_ETAPA ? "" : v,
                          }))
                        }
                        disabled={!configDoTempo.pipeline_id}
                      >
                        <SelectTrigger aria-label={t("Etapa")}>
                          <SelectValue placeholder={t("Qualquer etapa")} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={QUALQUER_ETAPA}>{t("Qualquer etapa")}</SelectItem>
                          {etapasDoTempo.map((etapa) => (
                            <SelectItem key={etapa.id} value={etapa.id}>
                              {etapa.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : null}
                </div>

                {/* #4595 — QUANDO o aviso pode sair. Sem hora, ele sai na
                    primeira verificação depois do prazo, como sempre saiu; com
                    hora (e, se quiser, dias), só nesse dia da semana e hora do
                    fuso da empresa. Nada é enviado ao cliente por causa disto:
                    a janela só decide quando a REGRA é avaliada. */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="w-32 space-y-1">
                      <Label htmlFor="hora-do-tempo">{t("Hora do aviso")}</Label>
                      <Input
                        id="hora-do-tempo"
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={23}
                        placeholder={t("Qualquer hora")}
                        value={configDoTempo.hora_da_agenda}
                        onChange={(e) =>
                          setConfigDoTempo((prev) => ({ ...prev, hora_da_agenda: e.target.value }))
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>{t("Dia da semana")}</Label>
                      <div
                        className="flex flex-wrap gap-1"
                        role="group"
                        aria-label={t("Dia da semana")}
                      >
                        {DIAS_DA_SEMANA.map((dia) => (
                          <Button
                            key={dia}
                            type="button"
                            size="sm"
                            variant={
                              configDoTempo.dias_da_agenda.includes(dia) ? "primary" : "outline"
                            }
                            aria-pressed={configDoTempo.dias_da_agenda.includes(dia)}
                            disabled={configDoTempo.hora_da_agenda.trim() === ""}
                            onClick={() =>
                              setConfigDoTempo((prev) => ({
                                ...prev,
                                dias_da_agenda: prev.dias_da_agenda.includes(dia)
                                  ? prev.dias_da_agenda.filter((d) => d !== dia)
                                  : [...prev.dias_da_agenda, dia],
                              }))
                            }
                          >
                            {t(ROTULOS_DOS_DIAS[dia])}
                          </Button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Com a hora e sem dia, o aviso sai todo dia nessa hora. Marcando dias, sai só nesses dias. Sem hora, sai na primeira verificação depois do prazo, em qualquer dia e hora — sempre no fuso da empresa.",
                    )}
                  </p>
                </div>

                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={configDoTempo.proteger_pela_agenda}
                    onChange={(e) =>
                      setConfigDoTempo((prev) => ({
                        ...prev,
                        proteger_pela_agenda: e.target.checked,
                      }))
                    }
                  />
                  {t("Não gerar lembrete quando o cliente tiver compromisso marcado")}
                </label>
              </div>
            ) : null}
          </section>

          <section className="space-y-3">
            <h3 className="text-lg font-semibold text-text">{t("SE (opcional)")}</h3>
            {/* #2727 — o grupo do TOPO: "todas" combina por E (a lista simples,
                o formato de sempre) e "qualquer uma" grava `{any:[…]}`. */}
            {conditions.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <Label className="text-sm text-muted-foreground">
                  {t("Combinar as condições por")}
                </Label>
                <Select
                  value={modoDasCondicoes}
                  onValueChange={(v) => setModoDasCondicoes(v as ModoDoGrupo)}
                >
                  <SelectTrigger className="w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="todas">{t("Todas as condições")}</SelectItem>
                    <SelectItem value="qualquer">{t("Qualquer uma das condições")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {conditions.map((cond, idx) => {
              // Linha nova (campo vazio) começa no modo curado — o avançado é
              // escape p/ quem sabe o path; só cai nele sozinho ao EDITAR uma
              // regra cujo campo salvo não está na lista curada.
              const isAdvanced =
                advancedRows[idx] ??
                (cond.field !== "" && !curatedFields.some((f) => f.value === cond.field));
              const curated = curatedFields.find((f) => f.value === cond.field);
              return (
                <div key={idx} className="space-y-1 rounded-sm border border-border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {isAdvanced ? (
                      <Input
                        className="flex-1 basis-40"
                        value={cond.field}
                        onChange={(e) => updateCondition(idx, { field: e.target.value })}
                        placeholder={t("ex: lead.custom_fields.minha_chave")}
                      />
                    ) : (
                      <Select
                        value={cond.field}
                        onValueChange={(v) => {
                          const f = curatedFields.find((cf) => cf.value === v);
                          // Condição do contato nasce com um valor que a porta
                          // aceita ("sim"), senão a linha recém-escolhida seria
                          // recusada por "escolha sim ou não" antes de a pessoa
                          // tocar no campo de valor.
                          const padrao = valorPadraoDoCampo(v, cond.value);
                          updateCondition(idx, {
                            field: v,
                            op: f?.op ?? "eq",
                            ...(padrao === null ? {} : { value: padrao }),
                          });
                        }}
                      >
                        <SelectTrigger className="flex-1 basis-40">
                          <SelectValue placeholder={t("Campo")} />
                        </SelectTrigger>
                        <SelectContent>
                          {curatedFields.map((f) => (
                            <SelectItem key={f.value} value={f.value}>
                              {t(f.label)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    <Select
                      value={cond.op}
                      onValueChange={(v) => updateCondition(idx, { op: v as Op })}
                    >
                      <SelectTrigger className="w-40">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(OP_LABELS) as Op[])
                          .filter((op) => operadorCabeNoCampo(op, cond.field))
                          .map((op) => (
                          <SelectItem key={op} value={op}>
                            {/* Em campo de lista, `contains` é pertinência: o
                                rótulo diz o que o motor faz. No modo avançado
                                (path digitado à mão) não há campo curado, então
                                o rótulo genérico continua. */}
                            {t(curated?.lista && op === "contains" ? "tem a tag" : OP_LABELS[op])}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {OPS_SEM_VALOR.has(cond.op) ? null : curated?.kind === "stage" ? (
                      <EtapaDeQualquerFunil
                        value={cond.value}
                        onChange={(v) => updateCondition(idx, { value: v })}
                      />
                    ) : curated?.kind === "pipeline" ? (
                      <FunilDaCondicao
                        value={cond.value}
                        onChange={(v) => updateCondition(idx, { value: v })}
                      />
                    ) : curated?.kind === "hotel" ? (
                      <HotelDaCondicao
                        value={cond.value}
                        onChange={(v) => updateCondition(idx, { value: v })}
                      />
                    ) : curated?.kind === "sim_nao" ? (
                      <ValorDaCondicaoDoContato
                        campo={cond.field}
                        valor={cond.value}
                        onChange={(v) => updateCondition(idx, { value: v })}
                      />
                    ) : cond.op === "campo_alterado" ? (
                      <Select value={cond.value} onValueChange={(v) => updateCondition(idx, { value: v })}>
                        <SelectTrigger className="flex-1 basis-40" aria-label={t("Campo do negócio")}>
                          <SelectValue placeholder={t("Escolha o campo")} />
                        </SelectTrigger>
                        <SelectContent>
                          {Object.keys(CAMPOS_ALTERAVEIS_DO_NEGOCIO).map((nome) => (
                            <SelectItem key={nome} value={nome}>
                              {t(rotuloDoCampoAlterado(nome))}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        className="flex-1 basis-40"
                        value={cond.value}
                        onChange={(e) => updateCondition(idx, { value: e.target.value })}
                        placeholder={t("Valor")}
                      />
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => removeCondition(idx)}
                      aria-label={t("Remover condição")}
                    >
                      <Trash />
                    </Button>
                  </div>
                  <button
                    type="button"
                    className="text-xs text-muted-foreground underline underline-offset-4"
                    onClick={() =>
                      setAdvancedRows((prev) => ({ ...prev, [idx]: !isAdvanced }))
                    }
                  >
                    {isAdvanced ? t("usar campo da lista") : t("usar campo avançado")}
                  </button>
                </div>
              );
            })}
            <Button
              type="button"
              variant="secondary"
              onClick={addCondition}
              disabled={!triggerEvent || conditions.length >= 10}
            >
              <Plus /> {t("Adicionar condição")}
            </Button>
          </section>

          <section className="space-y-3">
            <h3 className="text-lg font-semibold text-text">{t("ENTÃO")}</h3>
            {actions.map((action, idx) => (
              <div key={idx} className="space-y-3 rounded-sm border border-border p-3">
                <div className="flex items-center justify-between">
                  <p className="font-medium text-text">{t(ACTION_LABELS[action.type])}</p>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={idx === 0}
                      onClick={() => moveAction(idx, -1)}
                      aria-label={t("Mover ação para cima")}
                    >
                      <CaretUp />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={idx === actions.length - 1}
                      onClick={() => moveAction(idx, 1)}
                      aria-label={t("Mover ação para baixo")}
                    >
                      <CaretDown />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => removeAction(idx)}
                      aria-label={t("Remover ação")}
                    >
                      <Trash />
                    </Button>
                  </div>
                </div>
                {/* `{{reserva.*}}` (hotelaria) só aparece no seletor com a capacidade. */}
                <CapacidadesDoSeletor.Provider value={capacidadesLigadas}>
                  <ActionConfigForm
                    action={action}
                    triggerEvent={triggerEvent}
                    onChange={(next) =>
                      setActions((prev) => prev.map((a, i) => (i === idx ? next : a)))
                    }
                  />
                </CapacidadesDoSeletor.Provider>
              </div>
            ))}
            <Select
              value=""
              onValueChange={(v) => addAction(v as ActionType)}
              disabled={actions.length >= 10}
            >
              <SelectTrigger>
                <SelectValue placeholder={t("Adicionar ação")} />
              </SelectTrigger>
              <SelectContent>
                {/* Os gatilhos de ganho/perda/reabertura/responsável não oferecem
                    as ações que regravam o lead: fechariam laço (#1528). */}
                {(Object.keys(ACTION_LABELS) as ActionType[])
                  .filter((actionType) => !acoesQueFechamLaco(triggerEvent, [{ type: actionType }]).length)
                  .filter((actionType) =>
                    acaoOferecida(actionType, modulosLigados, triggerEvent, capacidadesLigadas),
                  )
                  .map((actionType) => (
                    <SelectItem key={actionType} value={actionType}>
                      {t(ACTION_LABELS[actionType])}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </section>

          {!isEdit ? (
            <p className="rounded-sm border border-border bg-muted p-3 text-sm text-muted-foreground">
              {t("A automação nasce pausada. Revise e ligue quando estiver pronta.")}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t("Cancelar")}
            </Button>
            <Button type="button" onClick={onSubmit} disabled={saving}>
              {saving ? t("Salvando…") : isEdit ? t("Salvar alterações") : t("Criar automação")}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
