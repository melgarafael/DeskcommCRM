"use client";
import { NativeSelect } from "@/components/ui/native-select";
import { useRef, useState } from "react";
import Link from "next/link";
import { randomId } from "@/lib/random-id";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Paginacao } from "@/components/ui/paginacao";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Field, FieldRow, InputAction } from "@/components/ui/field";
import { CheckboxField } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { useT } from "@/hooks/i18n/useT";
import {
  problemaNoTextoDaSaidaNoIdioma,
  rodapeDeSaida,
  TAMANHO_MAXIMO_DO_TEXTO_DA_SAIDA,
  textoDaSaidaEfetivo,
} from "@/lib/prospecting/rodape-de-saida";
import {
  RAZAO_NAO_SELECIONADA,
  OFERTAS_DA_CAMPANHA,
  ROTULOS_DAS_OFERTAS,
  TAMANHO_MAXIMO_DO_BRIEFING,
  TAMANHO_MINIMO_DO_BRIEFING,
  campaignConfigSchema,
  etiquetasDoNicho,
  problemaNasEtiquetas,
  safePublicLink,
  type CampaignConfig,
  type FonteDaAbordagem,
  type Prospect,
} from "@/lib/prospecting/schema";
import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import { ProspectingAgentBuilder, type CreatedProspectingAgent } from "./_create-agent";
import { AuditoriaDoCandidato, type PreviaDaAbordagem } from "./_auditoria-site";
import { BaixarLista } from "./_baixar-lista";
import { MapaDaBusca, geocodificar, nomeDoPonto, type PontoDoMapa } from "./_mapa-da-busca";
import { RAIOS_DA_TELA } from "@/lib/prospecting/area-da-busca";
import {
  FILTROS_DA_LISTA,
  contagemPorFiltro,
  filtrarCandidatos,
  type FiltroDaLista,
} from "@/lib/prospecting/filtros-da-lista";
import { ArquivoDaAbordagem } from "@/components/prospecting/ArquivoDaAbordagem";
import type { ProspectingAgentSetupInput } from "@/lib/prospecting/agent-setup-schema";
import { TETO_DIARIO_DE_MIDIA_POR_NUMERO } from "@/lib/prospecting/midia-da-abordagem";
import type { PersonalizacaoProspeccao } from "@/lib/prospecting/personalizar";
import {
  pontuarCandidato,
  type OfertaDaCampanha,
} from "@/lib/prospecting/estrategia-site";
import { precisaDeRede, siteEfetivo } from "@/lib/prospecting/site-efetivo";
import { arquivadaEm, campanhasVisiveis } from "@/lib/prospecting/arquivamento";
import { agruparPorNicho } from "@/lib/prospecting/grupos-por-nicho";
import { opcoesDoPreparo } from "@/lib/prospecting/opcoes-do-preparo";
import { previaAprovadaDoAgente, previaPorGerar, previaValida } from "@/lib/prospecting/previa";

/** Uma linha que a importação recusou — o número é o da planilha (1 = cabeçalho). */
type RecusadaDaLinha = { linha: number; motivo: string; telefone?: string | null; detalhe?: string };

/** `planilha` é o nome que a 1.95.0 gravou nas campanhas importadas antes do #3724. */
const ehImportada = (origem: string | undefined) => origem === "importacao" || origem === "planilha";

type Campaign = {
  id: string;
  name: string;
  status: string;
  search_status: string;
  error: string | null;
  config: CampaignConfig | null;
  // `origem: "importacao"` marca a campanha importada de uma lista própria (sem busca no Maps).
  search: ({ niche: string; location?: string; origem?: string } & Record<string, unknown>) | null;
  result_count: number;
  skipped_count: number;
  cost_usd: string | null;
  next_send_at: string;
  /**
   * O NÚMERO desta campanha (#3896). Duas campanhas em conexões diferentes
   * rodam juntas, então a conexão deixa de ser dedutível: sem ela no cartão,
   * duas campanhas "Em andamento" parecem a mesma coisa repetida.
   */
  channel_session_id: string | null;
  /**
   * A pausa foi da JANELA (#4830)? O cartão oferece "Pausar abordagens" também
   * nesse estado (#4847): quem quer parar às 14h a campanha da manhã precisa
   * conseguir, senão ela volta sozinha na próxima abertura.
   */
  pausada_pela_janela?: boolean;
};
type Candidate = {
  id: string;
  campaign_id: string;
  data: Prospect;
  selected?: boolean;
  status?: string;
  /**
   * Quando a abordagem foi TENTADA (#4360). É o que separa "está na fila" de
   * "já foi abordada" quando o status voltou para `queued` depois de uma falha:
   * a empresa que já recebeu mensagem não entra no CSV da lista.
   */
  attempted_at?: string | null;
  phone?: string | null;
  lead_id?: string | null;
  progress: string;
  message_status: string | null;
  error: string | null;
  conversation_id: string | null;
  automatic_sends?: number;
  exit_offered_at?: string | null;
  is_blocked?: boolean | null;
};
type State = {
  configured: boolean;
  /** O provedor da organização busca por ponto e raio (`area-da-busca.ts`). Ausente = não. */
  aceita_area?: boolean;
  campaigns: Campaign[];
  candidates: Candidate[];
  agents: { id: string; name: string }[];
  /** Existe um agente padrão da organização para escrever a prévia de campanha sem agente. */
  previa_padrao?: boolean;
  personalizacao: PersonalizacaoProspeccao;
  channels: {
    id: string;
    display_name: string | null;
    phone_number: string | null;
    status: string;
  }[];
  stages: { id: string; name: string; pipeline_id: string; pipeline_name: string }[];
  organization_locale?: string | null;
};
const labels: Record<string, string> = {
  draft: "Preparar campanha",
  running: "Em andamento",
  paused: "Pausada",
  completed: "Abordagens concluídas",
  starting: "Iniciando busca",
  succeeded: "Busca concluída",
  failed: "Revisar falha",
  unknown: "Busca sem confirmação",
  new: "Encontrado",
  queued: "Na fila",
  sending: "Preparando abordagem",
  sent: "Abordado",
  skipped: "Não abordado",
  replied: "Respondeu",
  qualified: "Qualificado",
};
const selectClass = "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
/**
 * Dias da janela da campanha (#4830) na convenção do servidor: 0=domingo …
 * 6=sábado. Os rótulos passam por `t()` na tela; a ORDEM é a da semana.
 */
const NOMES_DOS_DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"] as const;
/**
 * Os sete dias traduzidos, na ordem da semana, em `t()` com LITERAL dia a dia
 * (#4847): é a mesma régua do formulário da janela — o leitor de i18n
 * (`tests/unit/i18n-espanhol-cobre-a-tela.test.ts`) só enxerga chave escrita
 * literal no argumento, e `t(nome)` por variável deixaria o espanhol do cartão
 * sem prova nenhuma.
 */
function diasTraduzidos(t: (texto: string) => string): string[] {
  return [t("Dom"), t("Seg"), t("Ter"), t("Qua"), t("Qui"), t("Sex"), t("Sáb")];
}
/** A janela em texto — o mesmo formato que o servidor descreve (`7h–12h`). */
function janelaEmTexto(
  janela: NonNullable<CampaignConfig["janela"]>,
  t: (texto: string) => string,
): string {
  const rotulos = diasTraduzidos(t);
  const dias = janela.dias.map((d) => rotulos[d] ?? NOMES_DOS_DIAS[d] ?? String(d)).join(", ");
  return `${dias}, ${janela.inicio}h–${janela.fim}h`;
}
const emptyConfig: CampaignConfig = {
  agent_id: "",
  channel_session_id: "",
  pipeline_id: "",
  stage_id: "",
  qualified_stage_id: "",
  instruction: "",
  qualification: "",
  ofertas: ["site"],
  daily_limit: 10,
  interval_minutes: 15,
  legal_basis_ref: "",
  // Campanha nova nasce no modo recomendado; a configuração já gravada manda no que existe.
  funnel_entry: "on_send",
  // A saída é oferecida na primeira mensagem por padrão; config gravada antes desta chave
  // segue igual.
  exit_offer: "first_message",
  // O interruptor da frase de saída (#5819) nasce LIGADO: campanha nova tem o mesmo
  // comportamento de sempre até alguém desligar de propósito.
  incluir_frase_de_saida: true,
  // O ângulo da primeira mensagem vem da estratégia do site por padrão (o de sempre).
  fonte_da_abordagem: "estrategia",
};
/** Campanhas que o preparo automático atende (`prepararCandidatos`). */
const STATUS_COM_PREPARO = new Set(["draft", "running", "paused"]);
const TRECHO_DA_PREVIA = 140;

/**
 * A campanha tem agente configurado a ponto de o servidor gerar prévia? É o MESMO
 * `safeParse` que `gerarPreviaDoCandidato` faz: a tela só promete "Gerando
 * prévia…" onde o servidor de fato vai gerar: com agente na campanha, ou com o agente padrão da organização.
 */
function campanhaGeraPrevia(c: Campaign, previaPadrao: boolean): boolean {
  if (!opcoesDoPreparo(c.search).gerarPrevia) return false;
  return campanhaPodeGerarPrevia(c, previaPadrao);
}

/**
 * Há agente com que gerar a prévia À MÃO (botão "Prévia da abordagem")? É o que
 * `prever_abordagem` exige no servidor: o agente da campanha ou o padrão da
 * organização. O interruptor "Gerar a prévia" decide só o automático — desligado,
 * o botão continua valendo (doc 163, B: quem quiser a prévia a gera por ele).
 */
function campanhaPodeGerarPrevia(c: Campaign, previaPadrao: boolean): boolean {
  // Campanha sem agente (busca nova) também gera: o servidor usa o agente PADRÃO
  // da organização (`config-padrao.ts`) — se existe um (`previa_padrao`).
  return previaPadrao || (!!c.config && campaignConfigSchema.safeParse(c.config).success);
}

/** Campanha em que o servidor ainda trabalha: busca no provedor ou envio em curso (o mesmo corte do worker). */
function campanhaEmAndamento(c: Campaign): boolean {
  return c.status === "running" || c.search_status === "starting" || c.search_status === "running";
}

/**
 * Ainda há o que o preparo automático faz — site por verificar ou prévia por
 * gerar? Governa o recarregamento: enquanto houver, a lista se completa sozinha;
 * quando os dois zeram, o polling PARA (recarregar a cada 10 s para sempre seria
 * tráfego sem leitor). Só entram as empresas marcadas de campanhas que o servidor
 * atende — desmarcada e campanha concluída nunca zerariam.
 */
function algoPorPreparar(estado: State, agoraIso: string): boolean {
  const atendidas = new Map(
    estado.campaigns
      .filter((c) => STATUS_COM_PREPARO.has(c.status))
      .map(
        (c) =>
          [
            c.id,
            {
              avalia: opcoesDoPreparo(c.search).avaliarSite,
              gera: campanhaGeraPrevia(c, estado.previa_padrao === true),
            },
          ] as const,
      ),
  );
  return estado.candidates.some((c) => {
    const campanha = atendidas.get(c.campaign_id);
    if (campanha === undefined || c.selected === false) return false;
    if (campanha.avalia && precisaDeRede(c.data, agoraIso)) return true;
    return (
      campanha.gera &&
      previaPorGerar({ data: c.data, status: c.status ?? c.progress, selected: c.selected }, agoraIso)
    );
  });
}

/** O resultado do preparo na linha: o trecho da prévia, ou o que falta para ela sair. */
function PreviaNaLinha({
  candidato,
  temAgente,
  previaDesligada,
  agoraIso,
  fonte = "estrategia",
}: {
  candidato: Candidate;
  temAgente: boolean;
  /** O interruptor "Gerar a prévia" desta busca está desligado: ninguém a gera sozinho. */
  previaDesligada: boolean;
  agoraIso: string;
  /** A fonte da abordagem da campanha: a prévia de outra fonte não vale. */
  fonte?: FonteDaAbordagem;
}) {
  const t = useT();
  const pronta = previaValida(candidato.data, fonte);
  if (pronta) {
    const trecho =
      pronta.texto.length > TRECHO_DA_PREVIA
        ? `${pronta.texto.slice(0, TRECHO_DA_PREVIA).trimEnd()}…`
        : pronta.texto;
    return (
      <p className="mt-2 text-xs text-muted-foreground" title={pronta.texto}>
        {trecho}
      </p>
    );
  }
  if (candidato.selected === false) return null;
  if (previaDesligada)
    return (
      <p className="mt-2 text-xs text-muted-foreground">
        {t("Prévia desligada nesta busca: o agente escreve a mensagem na hora do envio.")}
      </p>
    );
  if (!temAgente)
    return (
      <p className="mt-2 text-xs text-muted-foreground">
        {t("Prévia: escolha o agente na etapa 2")}
      </p>
    );
  // Guardada, mas a auditoria em que se apoiava mudou: o servidor não a refaz
  // sozinho (custa IA), então avisar é melhor que parecer "gerando" para sempre.
  if (candidato.data.previa)
    return (
      <p className="mt-2 text-xs text-muted-foreground">
        {(candidato.data.previa.fonte ?? "estrategia") !== fonte
          ? t("Prévia de outra abordagem: a campanha mudou a fonte. Abra Ver detalhes e gere outra.")
          : t("Prévia desatualizada: o site foi verificado de novo. Abra Ver detalhes e gere outra.")}
      </p>
    );
  const status = candidato.status ?? candidato.progress;
  if (previaPorGerar({ data: candidato.data, status, selected: candidato.selected }, agoraIso))
    return <p className="mt-2 text-xs text-muted-foreground">{t("Gerando prévia…")}</p>;
  return null;
}

export function ProspectingClient() {
  const t = useT();
  // A régua da leitura (contador, score, veredito da linha) usa o MESMO relógio
  // desta renderização: o veredito efetivo é puro, não faz sentido calcular com
  // instantes diferentes na mesma tela.
  const agora = new Date().toISOString();
  // Ordenação da fila: recentes (padrão) ou score (spec 24). Antes da query:
  // o `queryKey` lê o valor no render.
  const [ordenar, setOrdenar] = useState<"" | "score">("");
  const query = useQuery({
    queryKey: ["prospecting", ordenar],
    queryFn: async () =>
      (
        await apiClient.get<{ data: State }>(
          `/api/v1/prospecting${ordenar === "score" ? "?ordenar=score" : ""}`,
        )
      ).data,
    // A fila se completa sozinha enquanto o preparo automático tiver o que fazer
    // (site por verificar OU prévia por gerar); com os dois zerados, o polling
    // para — recarregar a cada 10s para sempre seria tráfego sem leitor.
    // Busca ou envio em andamento também recarrega: a busca nova começa com a
    // lista VAZIA, e sem isto a tela ficava em "0 empresas" até o F5.
    refetchInterval: (consulta) => {
      const estado = consulta.state.data as State | undefined;
      if (!estado) return false;
      return estado.campaigns.some(campanhaEmAndamento) ||
        algoPorPreparar(estado, new Date().toISOString())
        ? 10000
        : false;
    },
  });
  const data = query.data;
  const searchAttempt = useRef<{ fingerprint: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A campanha que ocupa o número (409 `prospecting_channel_busy`, #3896). Só
  // aparece enquanto o aviso na tela for o DELA — `aviso` amarra os dois, e
  // qualquer outro `setError` a esconde sem precisar limpá-la em cada caminho.
  const [ocupante, setOcupante] = useState<{ id: string; aviso: string } | null>(null);
  // O AGENTE a corrigir quando a recusa é dele (issue #4118). Mesmo contrato do
  // `ocupante`: `aviso` amarra o botão à frase, e qualquer outro `setError` o
  // esconde sem limpar estado em cada caminho. Antes, o aviso mandava publicar o
  // agente "com a ferramenta e acesso ao funil" e deixava a pessoa procurando o
  // agente na lista.
  const [agenteDoAviso, setAgenteDoAviso] = useState<{ id: string; aviso: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [settings, setSettings] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [niche, setNiche] = useState("");
  const [location, setLocation] = useState("");
  // Busca por ponto e raio no mapa (`area-da-busca.ts`). Desligada: a busca é pelo texto.
  const [usarMapa, setUsarMapa] = useState(false);
  const [centro, setCentro] = useState<PontoDoMapa | null>(null);
  const [raioKm, setRaioKm] = useState<number>(5);
  const [achandoNoMapa, setAchandoNoMapa] = useState(false);
  // Both lookup directions may finish after a newer map or location edit.
  const consultaDoMapa = useRef(0);
  function invalidarConsultaDoMapa() {
    setAchandoNoMapa(false);
    return ++consultaDoMapa.current;
  }
  const [limit, setLimit] = useState(20);
  const [budget, setBudget] = useState(1);
  const [enrich, setEnrich] = useState(true);
  const [avaliarSite, setAvaliarSite] = useState(true);
  const [gerarPrevia, setGerarPrevia] = useState(true);
  // Segunda porta de entrada: a lista própria do operador (planilha .csv/.xlsx).
  const [aba, setAba] = useState<"maps" | "csv">("maps");
  const importAttempt = useRef<{ fingerprint: string; id: string } | null>(null);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [arquivoKey, setArquivoKey] = useState(0);
  const [nomeDaLista, setNomeDaLista] = useState("");
  const [nichoDaLista, setNichoDaLista] = useState("");
  const [origemDaLista, setOrigemDaLista] = useState("");
  const [avaliarSiteLista, setAvaliarSiteLista] = useState(true);
  const [gerarPreviaLista, setGerarPreviaLista] = useState(true);
  const [resumoDaImportacao, setResumoDaImportacao] = useState<string | null>(null);
  // A prévia (conferir antes de importar) e o resultado da importação compartilham a lista de
  // recusadas: as duas mostram a mesma coisa, linha e motivo.
  const [previaDaLista, setPreviaDaLista] = useState<{
    entram: number;
    fora: number;
    total: number;
  } | null>(null);
  const [recusadasDaImportacao, setRecusadasDaImportacao] = useState<RecusadaDaLinha[]>([]);
  // O texto digitado no campo de etiquetas, cru: a lista normalizada não pode ser o valor do
  // campo, senão a vírgula que o operador acabou de digitar some e ele não consegue pôr a segunda.
  // Um texto por campanha: guardar um só apagaria o aviso de A ao digitar em B e voltar.
  const [tagsDigitadas, setTagsDigitadas] = useState<Record<string, string>>({});
  const [campaignDrafts, setCampaignDrafts] = useState<Record<string, CampaignConfig>>({});
  const [manualCampaigns, setManualCampaigns] = useState<Record<string, boolean>>({});
  const [createdAgents, setCreatedAgents] = useState<{ id: string; name: string }[]>([]);
  // As desmarcadas ficam escondidas por padrão; este botão só decide se aparecem.
  const [mostrarDesmarcadas, setMostrarDesmarcadas] = useState(false);
  // A lista de empresas da campanha vem inteira; a página é um recorte na tela.
  // A seleção do cabeçalho continua valendo para TODAS as empresas, não só a página.
  const [paginaDaLista, setPaginaDaLista] = useState(1);
  const [tamanhoDaLista, setTamanhoDaLista] = useState(20);
  // Filtros da lista (`filtros-da-lista.ts`): só escondem da vista, não mudam a fila.
  const [filtros, setFiltros] = useState<ReadonlySet<FiltroDaLista>>(new Set());
  // #4359: a lista principal esconde as arquivadas; este interruptor as traz de
  // volta — sem ele, "arquivar" viraria "perder de vista".
  const [verArquivadas, setVerArquivadas] = useState(false);
  const [confirmandoExclusao, setConfirmandoExclusao] = useState(false);
  // Revisão do formulário de personalização: remonta com os valores gravados
  // a cada save (sem effect e sem sobrescrever o que está digitado no refetch).
  const [formRev, setFormRev] = useState(0);
  const personalizacaoInicial = data?.personalizacao ?? null;
  // #5179: o interruptor da pausa da IA é da ORGANIZAÇÃO (mesma fatia
  // `settings.prospeccao`), e o valor da tela vem do servidor até alguém mexer
  // nele. `null` = ainda não mexido, então mostra o gravado.
  const [naoPausarAntesDaResposta, setNaoPausarAntesDaResposta] = useState<boolean | null>(null);
  const pausaAntesDaRespostaLigada =
    naoPausarAntesDaResposta ??
    personalizacaoInicial?.nao_pausar_antes_da_primeira_resposta === true;
  // Edição do ritmo de uma campanha PAUSADA; vale para uma campanha por vez.
  const [ritmo, setRitmo] = useState<{
    campaignId: string;
    daily_limit: number;
    interval_minutes: number;
  } | null>(null);
  // Edição da instrução e dos critérios de uma campanha PAUSADA (#4570). Uma campanha por
  // vez, e a confirmação é da TELA porque o texto vale para as próximas abordagens.
  const [briefing, setBriefing] = useState<{
    campaignId: string;
    instruction: string;
    qualification: string;
    ofertas: OfertaDaCampanha[];
    /** #4829: `false` = a abertura não cita a ficha digital. */
    usar_ficha_digital: boolean;
    /** De onde vem a primeira mensagem: estratégia do site ou prompt do agente. */
    fonte_da_abordagem: FonteDaAbordagem;
    /** A fonte que a campanha tinha ao abrir o formulário: o pedido só leva a fonte se ela mudou. */
    fonte_gravada: FonteDaAbordagem;
  } | null>(null);
  const [confirmandoBriefing, setConfirmandoBriefing] = useState(false);
  // Levar a lista para outra campanha: confirmação + recibo (repetir não cria outra).
  const [confirmandoMover, setConfirmandoMover] = useState<string | null>(null);
  const moverAttempt = useRef<{ campaignId: string; id: string } | null>(null);
  // Adicionar empresas a uma campanha PAUSADA (#4359, item 2): uma campanha por
  // vez, e o arquivo é daquele formulário — trocar de campanha não reaproveita o
  // arquivo da outra.
  const [adicionando, setAdicionando] = useState<string | null>(null);
  const [arquivoAdicionar, setArquivoAdicionar] = useState<File | null>(null);
  const [arquivoAdicionarKey, setArquivoAdicionarKey] = useState(0);
  // O recibo mora NO CARTÃO, onde o formulário estava: o aviso do topo da página
  // fica fora da vista depois do envio (medido na prova de tela do #5730).
  const [reciboAdicionar, setReciboAdicionar] = useState<{
    campaignId: string;
    texto: string;
  } | null>(null);
  const campaign = data?.campaigns.find((c) => c.id === selected) ?? data?.campaigns[0];
  // #4359: a lista principal e o filtro das arquivadas são as duas metades do MESMO
  // conjunto. Uma campanha arquivada sai da principal e aparece no filtro — nunca
  // some das duas. A seleção acima continua olhando TODAS: quem arquivou com o
  // cartão aberto vê o próprio cartão, com o aviso de que ele saiu da lista.
  const campanhasDaLista = campanhasVisiveis(data?.campaigns ?? [], verArquivadas);
  // #4956 (PR9): a lista é AGRUPADA por nicho — só apresentação. A ordem continua
  // sendo a do servidor: cada grupo aparece onde a primeira campanha dele apareceria,
  // e nenhuma contagem do cartão é recalculada aqui. Campanha sem nicho (jsonb antigo,
  // busca que nunca gravou `niche`) ganha o grupo "Sem nicho" e não some da lista.
  const gruposDaLista = agruparPorNicho(campanhasDaLista);
  const quantasArquivadas = (data?.campaigns ?? []).filter(
    (c) => arquivadaEm(c.config) !== null,
  ).length;
  // A stored config is frozen by activation; unsaved choices belong to one campaign.
  const configGuardada =
    campaign?.config ?? (campaign && campaignDrafts[campaign.id]) ?? emptyConfig;
  // Campanha ainda sem configuração gravada: as etiquetas do contato vêm pré-preenchidas com o
  // nicho da busca (spec 27), e é esse valor que o "Iniciar" manda. Campanha já gravada fica
  // como está, e um rascunho que o operador já mexeu também.
  const config: CampaignConfig =
    campaign && !campaign.config && configGuardada.contact_tags === undefined
      ? {
          ...configGuardada,
          contact_tags: etiquetasDoNicho(campaign.search?.niche ?? ""),
        }
      : configGuardada;
  const textoDasEtiquetas =
    (campaign && tagsDigitadas[campaign.id]) ?? (config.contact_tags ?? []).join(", ");
  const etiquetasComProblema = problemaNasEtiquetas(textoDasEtiquetas);
  // O texto da saída (#4370) é validado no IDIOMA da instalação: o schema recusa
  // o texto sem NENHUMA palavra de saída, mas só aqui se sabe qual palavra a
  // pessoa daqui responde (PARAR em pt-BR, BAJA em espanhol). Recusar antes de
  // enviar é o que impede a tela de prometer uma saída que o detector não pega.
  const problemaDoTextoDaSaida = problemaNoTextoDaSaidaNoIdioma(
    config.texto_da_saida,
    data?.organization_locale,
  );
  // #5133: a janela invertida (início chegando ao fim) é a MESMA régua do aviso
  // embaixo das horas — uma régua só. Sem ela no `disabled`, o clique passava e o
  // erro genérico subia para o topo, longe do campo que o causou.
  const janelaInvalida = config.janela != null && config.janela.inicio >= config.janela.fim;
  // "Configurada" é a campanha que TEM agente escolhido. Config parcial salva
  // pelo meio (instrução/qualificação sem agente) NÃO trava a etapa 2: medido na
  // VPS, 3 rascunhos assim ficavam sem como ser iniciados.
  const configCompleta = campaign?.config?.agent_id ? campaign.config : null;
  const funil = config.pipeline_id;
  const manual = !!campaign && (manualCampaigns[campaign.id] || !!configCompleta);
  const agents = [
    ...new Map(
      [...(data?.agents ?? []), ...createdAgents].map((agent) => [agent.id, agent]),
    ).values(),
  ];
  function setConfig(update: CampaignConfig | ((previous: CampaignConfig) => CampaignConfig)) {
    if (!campaign || configCompleta) return;
    setCampaignDrafts((drafts) => ({
      ...drafts,
      [campaign.id]:
        typeof update === "function" ? update(drafts[campaign.id] ?? emptyConfig) : update,
    }));
  }
  async function selectCreatedAgent(
    campaignId: string,
    result: CreatedProspectingAgent,
    setup: Omit<
      ProspectingAgentSetupInput,
      "request_id" | "campaign_id" | "enable_router_continuity"
    >,
  ) {
    setCreatedAgents((current) => [
      ...current.filter((agent) => agent.id !== result.agent.id),
      result.agent,
    ]);
    setCampaignDrafts((drafts) => ({
      ...drafts,
      [campaignId]: {
        ...(drafts[campaignId] ?? emptyConfig),
        agent_id: result.agent.id,
        channel_session_id: setup.channel_session_id,
        pipeline_id: setup.pipeline_id,
        stage_id: setup.stage_id,
        qualified_stage_id: setup.qualified_stage_id,
        instruction: setup.instruction,
        qualification: setup.qualification,
      },
    }));
    setManualCampaigns((current) => ({ ...current, [campaignId]: false }));
    await query.refetch();
    setNotice(
      `${t("Agente publicado e selecionado.")} ${result.model_label}. ${t("Revise o ritmo e inicie a campanha quando estiver pronto.")}`,
    );
  }
  const candidates = data?.candidates.filter((c) => c.campaign_id === campaign?.id) ?? [];
  // `message` pode ser uma função que lê a resposta (o envelope `{ data }`): só o
  // "Completar fichas" precisa dela. Texto fixo segue igual para os outros botões.
  async function perform(body: unknown, message: string | ((resposta: unknown) => string)) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const resposta = await apiClient.post("/api/v1/prospecting", body);
      await query.refetch();
      setNotice(typeof message === "function" ? message(resposta) : message);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === "prospecting_channel_busy") {
        const quem = e.details as { campaign_id?: unknown; campaign_name?: unknown } | undefined;
        const nome = typeof quem?.campaign_name === "string" ? quem.campaign_name : null;
        const aviso = nome
          ? `${t("Este número já está em outra campanha em andamento.")} ${t("Em uso por")} "${nome}".`
          : t("Este número já está em outra campanha em andamento.");
        setError(aviso);
        if (typeof quem?.campaign_id === "string") setOcupante({ id: quem.campaign_id, aviso });
        return false;
      }
      // A recusa do AGENTE (issue #4118): `details.agent_id` é o agente que o
      // servidor leu na versão publicada, não o que está escolhido no formulário
      // agora — se a pessoa trocou o campo depois de iniciar, o link continua
      // certo. Sem `agent_id`, o aviso é só texto, como antes.
      if (e instanceof ApiError && e.code === "prospecting_agent_incompleto") {
        const aviso = e.message;
        setError(aviso);
        const agente = (e.details as { agent_id?: unknown } | undefined)?.agent_id;
        if (typeof agente === "string") setAgenteDoAviso({ id: agente, aviso });
        return false;
      }
      setError(e instanceof Error ? e.message : t("Não foi possível concluir a operação."));
      return false;
    } finally {
      setBusy(false);
    }
  }
  function abrirCampanha(id: string) {
    setSelected(id);
    setNotice(null);
    // O aviso geral não pertence a uma campanha: trocar de
    // campanha limpa o que era da anterior.
    setError(null);
    // A confirmação de exclusão vale para UMA campanha: ao trocar, ela some.
    setConfirmandoExclusao(false);
    setMostrarDesmarcadas(false);
  }
  /**
   * #4359 — ARQUIVAR/ DESARQUIVAR. Sem confirmação e sem apagar nada: é um clique
   * reversível, então o aviso basta. A frase diz o que aconteceu com o que a pessoa
   * já construiu — "arquivada" sozinho daria a impressão de exclusão, que é
   * justamente o que este gesto não é.
   */
  async function alternarArquivamento(c: Campaign) {
    const arquivada = arquivadaEm(c.config) !== null;
    await perform(
      { action: arquivada ? "desarquivar" : "arquivar", id: c.id },
      arquivada
        ? t("Campanha de volta à lista. Nada do que ela criou mudou.")
        : t("Campanha arquivada. Negócios, conversas e custo continuam lá."),
    );
  }
  const update = <K extends keyof CampaignConfig>(field: K, value: CampaignConfig[K]) =>
    setConfig((c) => ({ ...c, [field]: value }));
  function alternarEdicaoDoRitmo(c: Campaign) {
    if (!c.config) return;
    const { daily_limit, interval_minutes } = c.config;
    setRitmo((atual) =>
      atual?.campaignId === c.id ? null : { campaignId: c.id, daily_limit, interval_minutes },
    );
  }
  const ritmoValido =
    !!ritmo &&
    Number.isInteger(ritmo.daily_limit) &&
    ritmo.daily_limit >= 1 &&
    ritmo.daily_limit <= 50 &&
    Number.isInteger(ritmo.interval_minutes) &&
    ritmo.interval_minutes >= 5 &&
    ritmo.interval_minutes <= 1440;
  async function salvarRitmo() {
    if (!ritmo || !ritmoValido) return;
    const salvou = await perform(
      {
        action: "adjust_pace",
        id: ritmo.campaignId,
        daily_limit: ritmo.daily_limit,
        interval_minutes: ritmo.interval_minutes,
      },
      t("Ritmo atualizado. A campanha continua pausada."),
    );
    if (salvou) setRitmo(null);
  }
  function alternarEdicaoDaInstrucao(c: Campaign) {
    if (!c.config) return;
    setConfirmandoBriefing(false);
    setBriefing((atual) =>
      atual?.campaignId === c.id
        ? null
        : {
            campaignId: c.id,
            instruction: c.config?.instruction ?? "",
            qualification: c.config?.qualification ?? "",
            ofertas: c.config?.ofertas ?? ["site"],
            usar_ficha_digital: c.config?.usar_ficha_digital !== false,
            fonte_da_abordagem: c.config?.fonte_da_abordagem ?? "estrategia",
            fonte_gravada: c.config?.fonte_da_abordagem ?? "estrategia",
          },
    );
  }
  // O mesmo piso do `start` — o servidor recusa abaixo disso, e a tela não deve
  // deixar a pessoa descobrir isso por um 422 depois de digitar.
  const briefingValido =
    !!briefing &&
    briefing.instruction.trim().length >= TAMANHO_MINIMO_DO_BRIEFING &&
    briefing.instruction.trim().length <= TAMANHO_MAXIMO_DO_BRIEFING &&
    briefing.qualification.trim().length >= TAMANHO_MINIMO_DO_BRIEFING &&
    briefing.qualification.trim().length <= TAMANHO_MAXIMO_DO_BRIEFING &&
    briefing.ofertas.length >= 1;
  async function salvarBriefing() {
    if (!briefing || !briefingValido) return;
    const salvou = await perform(
      {
        action: "edit_briefing",
        id: briefing.campaignId,
        instruction: briefing.instruction.trim(),
        qualification: briefing.qualification.trim(),
        ofertas: briefing.ofertas,
        usar_ficha_digital: briefing.usar_ficha_digital,
        // A fonte só vai quando muda: o servidor só a grava (e a audita) quando ela
        // vem no pedido, e salvar o texto não deve registrar uma troca que não houve.
        ...(briefing.fonte_da_abordagem !== briefing.fonte_gravada
          ? { fonte_da_abordagem: briefing.fonte_da_abordagem }
          : {}),
      },
      t("Instrução e critérios atualizados. A campanha continua pausada."),
    );
    if (salvou) {
      setBriefing(null);
      setConfirmandoBriefing(false);
    }
  }
  async function moverLista(campaignId: string) {
    if (moverAttempt.current?.campaignId !== campaignId)
      moverAttempt.current = { campaignId, id: randomId() };
    const destino: { id: string | null } = { id: null };
    const moveu = await perform(
      { action: "move_list", id: campaignId, request_id: moverAttempt.current.id },
      (resposta) => {
        const r = (resposta as { data: { campaign_id: string; moved: number } }).data;
        destino.id = r.campaign_id;
        return `${t("Lista levada para uma campanha nova:")} ${r.moved} ${t("empresas. Escolha a conexão e o agente nela.")}`;
      },
    );
    if (moveu) {
      moverAttempt.current = null;
      setConfirmandoMover(null);
      if (destino.id) setSelected(destino.id);
    }
  }
  // #4359, item 2: a planilha nova entra na campanha que já existe, PAUSADA.
  // A triagem e a escrita são do servidor (`/api/v1/prospecting/adicionar`); a
  // tela só manda o arquivo e a campanha de destino.
  async function adicionarEmpresas(campaignId: string) {
    if (!arquivoAdicionar) {
      setError(t("Escolha o arquivo da planilha."));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    setReciboAdicionar(null);
    try {
      const form = new FormData();
      form.set("campanha_id", campaignId);
      form.set("file", arquivoAdicionar);
      const res = await fetch("/api/v1/prospecting/adicionar", {
        method: "POST",
        body: form,
        credentials: "same-origin",
      });
      const corpo = (await res.json().catch(() => null)) as {
        data?: { campaign_id: string; inseridos: number; total_recusadas: number };
        error?: { message?: string };
      } | null;
      if (!res.ok || !corpo?.data) {
        setError(corpo?.error?.message ?? t("Não foi possível adicionar as empresas."));
        return;
      }
      const r = corpo.data;
      // Sem empresa nova não há o que pôr na fila: o recibo não pede o Retomar.
      setReciboAdicionar({
        campaignId,
        texto: `${r.inseridos} ${t("empresas entraram nesta campanha.")}${
          r.total_recusadas > 0 ? ` ${r.total_recusadas} ${t("ficaram de fora.")}` : ""
        }${r.inseridos > 0 ? ` ${t("Retome a campanha para que elas entrem na fila.")}` : ""}`,
      });
      setArquivoAdicionar(null);
      setArquivoAdicionarKey((k) => k + 1);
      setAdicionando(null);
      await query.refetch();
    } catch {
      setError(t("Não foi possível adicionar as empresas."));
    } finally {
      setBusy(false);
    }
  }
  // O modelo é gerado aqui, no navegador: `;` e BOM UTF-8 para o Excel em português abrir
  // com acento e em colunas.
  function baixarModelo() {
    const modelo =
      "\uFEFFempresa;telefone;site;segmento;cidade;email;instagram;diagnostico;oferta;contexto\r\n" +
      "Padaria Exemplo;(11) 90000-0000;https://www.example.com;padaria;São Paulo;contato@example.com;https://instagram.com/exemplo;" +
      "O site não mostra o cardápio nem o horário de funcionamento;Site com cardápio e pedidos pelo WhatsApp;Indicação da Ana, nossa cliente, que compra na padaria\r\n";
    const url = URL.createObjectURL(new Blob([modelo], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "modelo-prospeccao.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  // Um formulário, dois destinos: `previa=true` só confere e devolve os motivos de cada linha
  // recusada; sem ela, importa de verdade. Reaproveitar o mesmo corpo é o que garante que a
  // prévia fala do MESMO arquivo e dos MESMOS campos que o botão de importar vai mandar.
  function formularioDaLista(somentePrevia: boolean): FormData | null {
    if (!arquivo) {
      setError(t("Escolha o arquivo da planilha."));
      return null;
    }
    // O mesmo arquivo com os mesmos campos reaproveita o `request_id`: reenviar depois de uma
    // falha de rede não cria uma segunda campanha.
    const fingerprint = JSON.stringify([
      arquivo.name,
      arquivo.size,
      nomeDaLista,
      nichoDaLista,
      origemDaLista,
      avaliarSiteLista,
      gerarPreviaLista,
    ]);
    if (importAttempt.current?.fingerprint !== fingerprint)
      importAttempt.current = { fingerprint, id: randomId() };
    const form = new FormData();
    form.set("request_id", importAttempt.current.id);
    form.set("name", nomeDaLista);
    form.set("niche", nichoDaLista);
    form.set("origem_da_lista", origemDaLista);
    form.set("avaliar_site", String(avaliarSiteLista));
    form.set("gerar_previa", String(avaliarSiteLista && gerarPreviaLista));
    form.set("previa", String(somentePrevia));
    form.set("file", arquivo);
    return form;
  }
  async function conferirLista() {
    const form = formularioDaLista(true);
    if (!form) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setPreviaDaLista(null);
    setRecusadasDaImportacao([]);
    try {
      const res = await fetch("/api/v1/prospecting/importar", {
        method: "POST",
        body: form,
        credentials: "same-origin",
      });
      const corpo = (await res.json().catch(() => null)) as {
        data?: {
          previa?: true;
          entram: number;
          recusadas: RecusadaDaLinha[];
          total_recusadas: number;
          total_linhas: number;
        };
        error?: { message?: string; details?: { recusadas?: RecusadaDaLinha[] } };
      } | null;
      if (!res.ok || !corpo?.data?.previa) {
        setError(corpo?.error?.message ?? t("Não foi possível conferir a planilha."));
        setRecusadasDaImportacao(corpo?.error?.details?.recusadas ?? []);
        return;
      }
      setPreviaDaLista({
        entram: corpo.data.entram,
        fora: corpo.data.total_recusadas,
        total: corpo.data.total_linhas,
      });
      setRecusadasDaImportacao(corpo.data.recusadas);
    } catch {
      setError(t("Não foi possível conferir a planilha."));
    } finally {
      setBusy(false);
    }
  }
  async function importarPlanilha() {
    const form = formularioDaLista(false);
    if (!form) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setResumoDaImportacao(null);
    setPreviaDaLista(null);
    setRecusadasDaImportacao([]);
    try {
      const res = await fetch("/api/v1/prospecting/importar", {
        method: "POST",
        body: form,
        credentials: "same-origin",
      });
      const corpo = (await res.json().catch(() => null)) as {
        data?: {
          campaign_id: string;
          inseridos: number;
          ja_na_base: number;
          recusadas: { linha: number; motivo: string }[];
          total_recusadas: number;
        };
        error?: {
          message?: string;
          details?: { recusadas?: { linha: number; motivo: string }[] };
        };
      } | null;
      if (!res.ok || !corpo?.data) {
        setError(corpo?.error?.message ?? t("Não foi possível importar a planilha."));
        setRecusadasDaImportacao(corpo?.error?.details?.recusadas ?? []);
        return;
      }
      const r = corpo.data;
      const linhas = r.inseridos + r.total_recusadas;
      // `ja_na_base` deixou de ser um saco único: cada linha que não entrou tem o motivo logo
      // abaixo, nesta mesma tela. O resumo só conta.
      setResumoDaImportacao(
        `${linhas} ${t("linhas")} · ${r.inseridos} ${t("entraram")} · ${r.total_recusadas} ${t("ficam de fora")}`,
      );
      setRecusadasDaImportacao(r.recusadas);
      setSelected(r.campaign_id);
      importAttempt.current = null;
      setArquivo(null);
      setArquivoKey((k) => k + 1);
      await query.refetch();
    } catch {
      setError(t("Não foi possível importar a planilha."));
    } finally {
      setBusy(false);
    }
  }
  const count = (states: string[]) => candidates.filter((c) => states.includes(c.progress)).length;
  // Ofertas e nicho da campanha para a estratégia (spec 24). Default = site.
  const ofertasDaCampanha: OfertaDaCampanha[] = campaign?.config?.ofertas ?? ["site"];
  const nichoDaCampanha = campaign?.search?.niche ?? "";
  function scoreMedio(): string {
    const valores = candidates.flatMap((c) => {
      const site = siteEfetivo(c.data, agora);
      return site
        ? [
            pontuarCandidato(
              c.data.rating,
              c.data.reviews,
              site.classe,
              ofertasDaCampanha[0] ?? "site",
              site.provisorio ?? false,
            ).valor,
          ]
        : [];
    });
    if (valores.length === 0) return "—";
    return String(Math.round(valores.reduce((a, b) => a + b, 0) / valores.length));
  }
  async function reanalisarSite(candidateId: string) {
    if (!campaign) return;
    await perform(
      { action: "reanalisar_site", id: campaign.id, candidate_ids: [candidateId] },
      t("Site reanalisado."),
    );
  }
  async function preverAbordagem(candidateId: string): Promise<PreviaDaAbordagem | null> {
    if (!campaign) return null;
    setBusy(true);
    try {
      const res = await apiClient.post<{ data: PreviaDaAbordagem }>("/api/v1/prospecting", {
        action: "prever_abordagem",
        id: campaign.id,
        candidate_id: candidateId,
        // Só com a aprovação ligada a prévia é gerada com a configuração do
        // formulário (é ela que a pessoa vai aprovar). Desligada, o pedido é o
        // de sempre: a configuração gravada, ou o agente padrão da organização.
        ...(config.exigir_aprovacao_da_previa ? { config } : {}),
      });
      return res.data;
    } finally {
      // A2: o erro SOBE para o modal (`_auditoria-site`) — a falha da prévia não
      // é aviso da página, e virava aviso preso quando o operador trocava de
      // campanha.
      setBusy(false);
    }
  }
  async function aprovarPrevia(candidateId: string, configAprovada: CampaignConfig): Promise<boolean> {
    if (!campaign) return false;
    return perform(
      { action: "aprovar_previa", id: campaign.id, candidate_id: candidateId, config: configAprovada },
      t("Prévia aprovada. A campanha só fará o primeiro contato após esta aprovação."),
    );
  }
  const buscaConcluida = !!campaign && campaign.search_status === "succeeded";
  const noRascunho = buscaConcluida && campaign?.status === "draft";
  // Depois de iniciada, a fila só se mexe com a campanha PAUSADA: o envio não está no meio
  // de uma abordagem. Quem já foi abordado, falhou ou está sendo preparado não muda.
  const naFilaPausada = buscaConcluida && campaign?.status === "paused";
  const canSelect = noRascunho || naFilaPausada;
  const criaSoNoEnvio = campaign?.config?.funnel_entry === "on_send";
  /** Linha que a caixa pode alterar agora. Espelha as regras do servidor (`selecionarNaFila`). */
  const marcavel = (c: Candidate) => {
    // Sem WhatsApp (`lib/prospecting/whatsapp.ts`): quem tirou foi o produto, não o
    // operador — a caixa não a devolve, e o servidor a recusaria ao iniciar.
    if (c.data.whatsapp?.existe === false) return false;
    if (noRascunho) return true;
    if (c.status === "queued") return true;
    return (
      c.status === "skipped" &&
      c.selected === false &&
      c.error === RAZAO_NAO_SELECIONADA &&
      (criaSoNoEnvio || !!c.conversation_id)
    );
  };
  const elegiveis = canSelect ? candidates.filter(marcavel) : [];
  const allSelected = elegiveis.length > 0 && elegiveis.every((c) => c.selected !== false);
  // Critério do #2048, medido sobre as linhas que a caixa pode alterar agora, não a fila inteira.
  const noneSelected = elegiveis.every((c) => c.selected === false);
  const desmarcadas = candidates.filter((c) => c.selected === false);
  /** Quantas empresas MARCADAS ainda esperam a auditoria (botão "Verificar agora").
   * Só conta quem PRECISA DE REDE: quem não tem site já tem veredito derivado
   * (`siteEfetivo`), não há o que buscar, e contá-lo dava um número que nunca
   * zerava. Desmarcada não entra: ela não vai ser abordada, e a auditoria existe
   * para decidir quem abordar. */
  const pendentesDeSite = candidates.filter(
    (c) => c.selected !== false && precisaDeRede(c.data, agora),
  ).length;
  // O andamento do preparo automático, só sobre as marcadas (a desmarcada não será
  // abordada, então não entra em nenhuma das duas contas). Mesmas funções puras
  // que o servidor e o recarregamento usam.
  const temAgenteNaCampanha = !!campaign && campanhaGeraPrevia(campaign, data?.previa_padrao === true);
  const podeGerarPreviaAMao = !!campaign && campanhaPodeGerarPrevia(campaign, data?.previa_padrao === true);
  const marcadas = candidates.filter((c) => c.selected !== false);
  const fonteDaCampanha: FonteDaAbordagem = config.fonte_da_abordagem ?? "estrategia";
  // A MESMA regra de `exigirAprovacaoAntesDoPrimeiroContato`: só conta com a
  // opção da campanha ligada.
  const aprovacoesPendentes =
    config.exigir_aprovacao_da_previa && config.agent_id
      ? marcadas.filter(
          (c) =>
            !!c.data.phone &&
            (c.status === "new" || c.status === "queued") &&
            (c.automatic_sends ?? 0) === 0 &&
            !previaAprovadaDoAgente(c.data, config.agent_id, config.briefing_editado_em, fonteDaCampanha),
        ).length
      : 0;
  const opcoes = opcoesDoPreparo(campaign?.search);
  const sitesVerificados = marcadas.length - pendentesDeSite;
  // WhatsApp (`lib/prospecting/whatsapp.ts`): sobre TODAS as que têm telefone — quem não
  // tem WhatsApp sai da seleção, e é justamente ela que a conta precisa mostrar. Só
  // aparece com algum veredito: sem conexão capaz, ou com o módulo `conferir_whatsapp`
  // desligado (o padrão), "0 de N" ficaria parado para sempre.
  const comTelefone = candidates.filter((c) => !!c.data.phone);
  const whatsappVerificados = comTelefone.filter((c) => c.data.whatsapp != null).length;
  const semWhatsapp = comTelefone.filter((c) => c.data.whatsapp?.existe === false).length;
  const previasProntas = marcadas.filter((c) => previaValida(c.data, fonteDaCampanha)).length;
  /**
   * O que o botão "Excluir desmarcadas" realmente apaga. Espelha o `where` do servidor: sem
   * negócio nem conversa (o que já virou registro do CRM não é daqui) e só o que o operador
   * tirou. Numa campanha que criou o contato ao iniciar, toda desmarcada da fila já tem
   * conversa — e o botão não aparece, em vez de dizer "excluído" sem ter excluído nada.
   * (A linha-tomba de LGPD tem `error` nulo, então também fica de fora.)
   */
  const descartaveis = desmarcadas.filter(
    (c) =>
      !c.conversation_id &&
      !c.lead_id &&
      (c.status === "new" || (c.status === "skipped" && c.error === RAZAO_NAO_SELECIONADA)),
  );
  const antesDosFiltros =
    canSelect && !mostrarDesmarcadas ? candidates.filter((c) => c.selected !== false) : candidates;
  const visiveis = filtrarCandidatos(antesDosFiltros, filtros);
  const contagemDosFiltros = contagemPorFiltro(antesDosFiltros);
  // Com filtro ligado, "marcar todas" age sobre o que está NA VISTA: quem filtra
  // "tem WhatsApp" e marca todas quer abordar essas, não as escondidas.
  const elegiveisNaVista = canSelect ? visiveis.filter(marcavel) : [];
  const todasNaVistaMarcadas =
    elegiveisNaVista.length > 0 && elegiveisNaVista.every((c) => c.selected !== false);
  const ROTULOS_DOS_FILTROS: Record<FiltroDaLista, string> = {
    whatsapp: t("Tem WhatsApp"),
    sem_site: t("Sem site"),
    so_rede_social: t("Só rede social"),
    com_email: t("Com e-mail"),
  };

  // Trocar de campanha ou de recorte volta à página 1; a lista que encolhe
  // (uma desmarcada sumiu) cai na última página que ainda existe.
  const chaveDaLista = `${campaign?.id ?? ""}|${mostrarDesmarcadas}|${tamanhoDaLista}|${[...filtros].sort().join(",")}`;
  const [chaveDaListaVista, setChaveDaListaVista] = useState(chaveDaLista);
  if (chaveDaListaVista !== chaveDaLista) {
    setChaveDaListaVista(chaveDaLista);
    setPaginaDaLista(1);
  }
  const paginasDaLista = Math.max(1, Math.ceil(visiveis.length / tamanhoDaLista));
  const paginaVistaDaLista = Math.min(paginaDaLista, paginasDaLista);
  const visiveisDaPagina = visiveis.slice(
    (paginaVistaDaLista - 1) * tamanhoDaLista,
    paginaVistaDaLista * tamanhoDaLista,
  );
  async function setSelection(candidateIds: string[], selected: boolean) {
    if (!campaign) return;
    await perform(
      {
        action: noRascunho ? "select" : "select_in_queue",
        id: campaign.id,
        candidate_ids: candidateIds,
        selected,
      },
      t("Seleção da fila atualizada."),
    );
  }
  async function excluirDesmarcadas() {
    if (!campaign) return;
    const excluiu = await perform(
      { action: "discard_unselected", id: campaign.id },
      t("Empresas desmarcadas excluídas."),
    );
    if (excluiu) setConfirmandoExclusao(false);
  }
  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-medium tracking-widest text-muted-foreground uppercase">CRM</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">{t("Prospecção")}</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
            {t("Encontre empresas, aborde aos poucos e acompanhe quem avança na conversa.")}
          </p>
        </div>
        <Button variant="outline" onClick={() => setSettings((s) => !s)}>
          {t("Configurar busca")}
        </Button>
      </header>
      {(error || query.error) && (
        <div
          role="alert"
          className="rounded-lg border border-destructive p-4 text-sm text-destructive"
        >
          {error ??
            (query.error instanceof Error
              ? query.error.message
              : t("Falha ao carregar a prospecção."))}
          {error && ocupante?.aviso === error && (
            <div className="mt-2">
              <Button variant="outline" size="sm" onClick={() => abrirCampanha(ocupante.id)}>
                {t("Abrir essa campanha")}
              </Button>
            </div>
          )}
          {error && agenteDoAviso?.aviso === error && (
            <div className="mt-2">
              {/* O CAMINHO, não só a frase: a correção fica na tela do agente, e
                  mandar "procure o agente" era metade do defeito do #4118. */}
              <Button variant="outline" size="sm" asChild>
                <Link href={`/app/ai/agents/${agenteDoAviso.id}`} data-testid="abrir-o-agente">
                  {t("Abrir o agente")}
                </Link>
              </Button>
            </div>
          )}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border bg-muted/30 p-3 text-sm">
          {notice}
        </div>
      )}
      {!data && !query.error && <p role="status">{t("Carregando campanhas…")}</p>}
      {(settings || data?.configured === false) && (
        <Card className="p-5">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                await perform({ action: "configure", api_key: key }, t("Chave de busca salva."))
              ) {
                setKey("");
                setSettings(false);
              }
            }}
          >
            <InputAction
              label={t("Chave da Apify")}
              description={t("A chave fica cifrada no servidor. Cada busca tem seu próprio limite de gasto.")}
              action={
                <Button disabled={busy || !key} type="submit">
                  {t("Salvar chave")}
                </Button>
              }
            >
              <Input
                id="prospecting-key"
                type="password"
                autoComplete="off"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                required
                minLength={10}
              />
            </InputAction>
          </form>
        </Card>
      )}
      {/*
        VOZ E VOCABULÁRIO À VISTA (issue #4360). O card é da ORGANIZAÇÃO
        (`organizations.settings.prospeccao`, o mesmo PATCH
        `/api/v1/settings/prospeccao` de sempre) e morava dentro do painel que
        "Configurar busca" abre — então quem nunca clicava ali achava que
        precisava reescrever a voz a cada prospecção. Saiu do painel; a chave da
        busca continua lá. Um segundo lugar para a mesma configuração (campo
        novo, estado local) faria a voz da tela divergir da que o envio usa.
        Só aparece com `data` carregado: o formulário grava o que está na tela, e
        abrir com os campos vazios apagaria a voz salva no primeiro "Salvar".
      */}
      {data && (
        <Card className="p-5">
          <details open={!personalizacaoInicial?.vendedor_nome}>
          <summary className="cursor-pointer list-none">
            <h2 className="inline text-lg font-semibold">{t("Voz e vocabulário")}</h2>
            <span className="ml-2 text-sm text-muted-foreground">
              {personalizacaoInicial?.vendedor_nome
                ? `${t("Voz:")} ${personalizacaoInicial.vendedor_nome}`
                : t("Sem voz definida")}
            </span>
          </summary>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("A voz assina as mensagens; o vocabulário traduz o nicho para a dor dele. Vale para todas as campanhas.")}
          </p>
          <form
            key={formRev}
            className="mt-4 space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError(null);
              setNotice(null);
              try {
                const fd = new FormData(e.currentTarget);
                const texto = (name: string) =>
                  String(fd.get(name) ?? "").trim() || undefined;
                const vocabulario: Record<string, string> = {};
                for (const linha of String(fd.get("vocabulario") ?? "").split("\n")) {
                  const corte = linha.indexOf(":");
                  if (corte <= 0) continue;
                  const termo = linha.slice(0, corte).trim();
                  const valor = linha.slice(corte + 1).trim();
                  if (termo && valor) vocabulario[termo] = valor;
                }
                await apiClient.patch("/api/v1/settings/prospeccao", {
                  vendedor_nome: texto("vendedor_nome"),
                  vendedor_apresentacao: texto("vendedor_apresentacao"),
                  vendedor_diferencial: texto("vendedor_diferencial"),
                  vocabulario,
                });
                await query.refetch();
                setFormRev((r) => r + 1);
                setNotice(t("Personalização salva."));
              } catch (err) {
                setError(err instanceof Error ? err.message : t("Não foi possível concluir a operação."));
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className="grid gap-4 md:grid-cols-3">
              <div>
                <Label htmlFor="prospecting-vendedor-nome">{t("Seu nome")}</Label>
                <Input
                  id="prospecting-vendedor-nome"
                  name="vendedor_nome"
                  defaultValue={personalizacaoInicial?.vendedor_nome ?? ""}
                  maxLength={80}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="prospecting-vendedor-apresentacao">{t("O que você faz")}</Label>
                <Input
                  id="prospecting-vendedor-apresentacao"
                  name="vendedor_apresentacao"
                  defaultValue={personalizacaoInicial?.vendedor_apresentacao ?? ""}
                  maxLength={300}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="prospecting-vendedor-diferencial">{t("Diferencial")}</Label>
                <Input
                  id="prospecting-vendedor-diferencial"
                  name="vendedor_diferencial"
                  defaultValue={personalizacaoInicial?.vendedor_diferencial ?? ""}
                  maxLength={300}
                  className="mt-1"
                />
              </div>
            </div>
            <div>
              <Label htmlFor="prospecting-vocabulario">{t("Vocabulário por nicho")}</Label>
              <Textarea
                id="prospecting-vocabulario"
                name="vocabulario"
                defaultValue={Object.entries(personalizacaoInicial?.vocabulario ?? {})
                  .map(([termo, valor]) => `${termo}: ${valor}`)
                  .join("\n")}
                rows={3}
                className="mt-1"
                placeholder={t("Um por linha — termo: valor")}
              />
            </div>
            <Button disabled={busy} type="submit">
              {t("Salvar personalização")}
            </Button>
          </form>
          </details>
        </Card>
      )}
      {/*
        #5179 — A PAUSA DA IA NA PROSPECÇÃO, ligada por organização.
        Mesma fatia (`settings.prospeccao`) e mesmo PATCH do card da voz: o
        pedido é a mensagem do vendedor pelo celular não calar a IA ANTES de o
        lead responder. A tela diz o limite em uma frase (depois da resposta a
        pausa continua) para o interruptor não prometer mais do que faz. O
        formulário manda o restante da fatia como está no servidor: a rota grava
        `prospeccao` inteira, e um save daqui não pode apagar a voz.
      */}
      {data && (
        <Card className="p-5">
          <h2 className="text-lg font-semibold">{t("Pausa da IA na prospecção")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(
              "Vale só na conversa que nasceu de uma campanha e só até o lead responder pela primeira vez. Depois da primeira resposta, cada mensagem que você mandar pelo celular pausa a IA como sempre.",
            )}
          </p>
          <form
            className="mt-4 space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError(null);
              setNotice(null);
              try {
                const p = personalizacaoInicial ?? {};
                await apiClient.patch("/api/v1/settings/prospeccao", {
                  vendedor_nome: p.vendedor_nome,
                  vendedor_apresentacao: p.vendedor_apresentacao,
                  vendedor_diferencial: p.vendedor_diferencial,
                  vocabulario: p.vocabulario ?? {},
                  nao_pausar_antes_da_primeira_resposta: pausaAntesDaRespostaLigada,
                });
                await query.refetch();
                setNaoPausarAntesDaResposta(null);
                setNotice(t("Pausa da IA atualizada."));
              } catch (err) {
                setError(err instanceof Error ? err.message : t("Não foi possível concluir a operação."));
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className="flex items-start gap-3">
              <Switch
                id="prospecting-nao-pausar-antes-da-resposta"
                checked={pausaAntesDaRespostaLigada}
                onCheckedChange={setNaoPausarAntesDaResposta}
                disabled={busy}
              />
              <div className="space-y-1">
                <Label htmlFor="prospecting-nao-pausar-antes-da-resposta">
                  {t("Não pausar a IA antes da primeira resposta do lead")}
                </Label>
                <p className="text-sm text-muted-foreground">
                  {t(
                    "Ligada, a mensagem que você manda do celular numa conversa de campanha não desliga a IA enquanto o lead não respondeu — a abordagem não fica sem resposta automática. Desligada (padrão), a IA pausa por 60 minutos a cada mensagem sua, como sempre.",
                  )}
                </p>
              </div>
            </div>
            <Button disabled={busy} type="submit">
              {t("Salvar pausa da IA")}
            </Button>
          </form>
        </Card>
      )}
      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <aside className="flex flex-col gap-5">
          <Card className="p-5">
            <h2 className="text-lg font-semibold">{t("1. Encontrar empresas")}</h2>
            <div
              role="tablist"
              aria-label={t("Como trazer as empresas")}
              className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-sm"
            >
              {(
                [
                  ["maps", t("Buscar no Google Maps")],
                  ["csv", t("Usar minha planilha")],
                ] as const
              ).map(([id, rotulo]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  id={`prospecting-aba-${id}`}
                  aria-selected={aba === id}
                  aria-controls={`prospecting-painel-${id}`}
                  onClick={() => setAba(id)}
                  className={`flex min-h-11 items-center justify-center rounded-md px-2 py-1.5 text-center leading-tight lg:min-h-0 ${aba === id ? "bg-background font-medium shadow-sm" : "text-muted-foreground"}`}
                >
                  {rotulo}
                </button>
              ))}
            </div>
            <form
              hidden={aba !== "maps"}
              id="prospecting-painel-maps"
              role="tabpanel"
              aria-labelledby="prospecting-aba-maps"
              className="mt-4 space-y-4"
              onSubmit={async (e) => {
                e.preventDefault();
                const area =
                  usarMapa && centro && data?.aceita_area
                    ? { lat: centro.lat, lon: centro.lon, raio_km: raioKm }
                    : undefined;
                const fingerprint = JSON.stringify([niche, location, area, limit, budget, enrich, avaliarSite, gerarPrevia]);
                if (searchAttempt.current?.fingerprint !== fingerprint)
                  searchAttempt.current = { fingerprint, id: randomId() };
                const success = await perform(
                  {
                    action: "search",
                    request_id: searchAttempt.current.id,
                    search: {
                      name: `${niche} · ${location}`.slice(0, 120),
                      niche,
                      location,
                      limit,
                      budget_usd: budget,
                      enrich,
                      avaliar_site: avaliarSite,
                      gerar_previa: avaliarSite && gerarPrevia,
                      ...(area ? { area } : {}),
                    },
                  },
                  t("Solicitação registrada. Acompanhe o estado da busca nesta tela."),
                );
                if (success) {
                  setSelected(null);
                  searchAttempt.current = null;
                }
              }}
            >
              <div>
                <Label htmlFor="prospecting-niche">{t("Público ou segmento")}</Label>
                <Input
                  id="prospecting-niche"
                  value={niche}
                  onChange={(e) => setNiche(e.target.value)}
                  placeholder={t("Ex.: clínicas de estética")}
                  minLength={2}
                  maxLength={120}
                  required
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="prospecting-location">{t("Cidade ou região")}</Label>
                <Input
                  id="prospecting-location"
                  value={location}
                  onChange={(e) => {
                    invalidarConsultaDoMapa();
                    setLocation(e.target.value);
                  }}
                  placeholder={t("Ex.: São Paulo, SP")}
                  minLength={2}
                  maxLength={160}
                  required
                  className="mt-1"
                />
              </div>
              {data?.aceita_area ? (
                <div className="space-y-2">
                  <CheckboxField
                    checked={usarMapa}
                    onChange={(e) => {
                      invalidarConsultaDoMapa();
                      setUsarMapa(e.target.checked);
                    }}
                    label={t("Buscar num raio em volta de um ponto do mapa")}
                  />
                  {usarMapa ? (
                    <>
                      <MapaDaBusca
                        centro={centro}
                        raioKm={raioKm}
                        aoEscolherPonto={async (ponto) => {
                          const consulta = invalidarConsultaDoMapa();
                          setCentro(ponto);
                          const nome = await nomeDoPonto(
                            ponto,
                            data?.organization_locale ?? "pt-BR",
                          ).catch(() => null);
                          if (consulta === consultaDoMapa.current && nome) {
                            setLocation(nome.slice(0, 160));
                          }
                        }}
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <Label htmlFor="prospecting-raio" className="text-sm">
                          {t("Raio")}
                        </Label>
                        <NativeSelect
                          id="prospecting-raio"
                          className="w-auto min-w-24"
                          value={raioKm}
                          onChange={(e) => setRaioKm(Number(e.target.value))}
                        >
                          {RAIOS_DA_TELA.map((r) => (
                            <option key={r} value={r}>
                              {r} km
                            </option>
                          ))}
                        </NativeSelect>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={achandoNoMapa || location.trim().length < 2}
                          onClick={async () => {
                            const consulta = ++consultaDoMapa.current;
                            setAchandoNoMapa(true);
                            const ponto = await geocodificar(
                              location.trim(),
                              data?.organization_locale ?? "pt-BR",
                            ).catch(() => null);
                            if (consulta !== consultaDoMapa.current) return;
                            setAchandoNoMapa(false);
                            if (ponto) setCentro(ponto);
                            else setError(t("Não achei esse local no mapa. Clique no mapa para marcar o ponto."));
                          }}
                        >
                          {achandoNoMapa ? t("Aguarde…") : t("Achar a cidade no mapa")}
                        </Button>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {centro
                          ? t("A busca fica no círculo marcado. O nome do lugar vira o nome da campanha.")
                          : t("Clique no mapa para marcar o centro da busca.")}
                      </p>
                    </>
                  ) : null}
                </div>
              ) : null}
              <FieldRow>
                <Field label={t("Até quantas empresas")}>
                  <Input
                    id="prospecting-limit"
                    type="number"
                    min={1}
                    max={100}
                    value={limit}
                    onChange={(e) => setLimit(Number(e.target.value))}
                    required
                  />
                </Field>
                <Field label={t("Teto da busca (US$)")}>
                  <Input
                    id="prospecting-budget"
                    type="number"
                    min={0.5}
                    max={10}
                    step={0.5}
                    value={budget}
                    onChange={(e) => setBudget(Number(e.target.value))}
                    required
                  />
                </Field>
              </FieldRow>
              <CheckboxField
                checked={enrich}
                onChange={(e) => setEnrich(e.target.checked)}
                label={t("Enriquecer com e-mails comerciais e redes encontradas no site")}
              />
              <CheckboxField
                checked={avaliarSite}
                onChange={(e) => setAvaliarSite(e.target.checked)}
                label={t("Avaliar o site de cada empresa automaticamente")}
              />
              <CheckboxField
                checked={avaliarSite && gerarPrevia}
                disabled={!avaliarSite}
                onChange={(e) => setGerarPrevia(e.target.checked)}
                label={t("Gerar a prévia da mensagem automaticamente (consome crédito de IA)")}
              />
              <p className="text-xs text-muted-foreground">
                {t(
                  "A pesquisa usa seu saldo da Apify. A quantidade encontrada pode ser menor que o limite. Nenhuma abordagem começa nesta etapa.",
                )}
              </p>
              <Button
                className="w-full"
                type="submit"
                disabled={busy || !data?.configured || (usarMapa && !!data?.aceita_area && !centro)}
              >
                {busy ? t("Aguarde…") : t("Buscar empresas")}
              </Button>
            </form>
            {aba === "csv" && (
            <form
              id="prospecting-painel-csv"
              role="tabpanel"
              aria-labelledby="prospecting-aba-csv"
              className="mt-4 space-y-4"
              onSubmit={async (e) => {
                e.preventDefault();
                await importarPlanilha();
              }}
            >
              <div>
                <Label htmlFor="prospecting-arquivo">{t("Arquivo da planilha")}</Label>
                <input
                  key={arquivoKey}
                  id="prospecting-arquivo"
                  type="file"
                  accept=".csv,.xlsx"
                  onChange={(e) => setArquivo(e.target.files?.[0] ?? null)}
                  required
                  className="mt-1 block w-full text-sm"
                />
              </div>
              <div>
                <Label htmlFor="prospecting-lista-nome">{t("Nome da campanha")}</Label>
                <Input
                  id="prospecting-lista-nome"
                  value={nomeDaLista}
                  onChange={(e) => setNomeDaLista(e.target.value)}
                  placeholder={t("Ex.: Lista da feira de março")}
                  minLength={2}
                  maxLength={120}
                  required
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="prospecting-lista-nicho">{t("Público ou segmento")}</Label>
                <Input
                  id="prospecting-lista-nicho"
                  value={nichoDaLista}
                  onChange={(e) => setNichoDaLista(e.target.value)}
                  placeholder={t("Ex.: clínicas de estética")}
                  minLength={2}
                  maxLength={120}
                  required
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="prospecting-lista-origem">{t("De onde veio esta lista?")}</Label>
                <Input
                  id="prospecting-lista-origem"
                  value={origemDaLista}
                  onChange={(e) => setOrigemDaLista(e.target.value)}
                  placeholder={t("Ex.: clientes da feira X, lista da associação Y")}
                  minLength={3}
                  maxLength={500}
                  required
                  className="mt-1"
                />
              </div>
              <CheckboxField
                checked={avaliarSiteLista}
                onChange={(e) => setAvaliarSiteLista(e.target.checked)}
                label={t("Avaliar o site de cada empresa automaticamente")}
              />
              <CheckboxField
                checked={avaliarSiteLista && gerarPreviaLista}
                disabled={!avaliarSiteLista}
                onChange={(e) => setGerarPreviaLista(e.target.checked)}
                label={t("Gerar a prévia da mensagem automaticamente (consome crédito de IA)")}
              />
              <p className="text-xs text-muted-foreground">
                {t(
                  "Aceita .csv ou .xlsx (primeira aba), até 500 empresas. Colunas obrigatórias: nome da empresa e telefone. Quem já é contato do CRM não é abordado. Nenhuma abordagem começa nesta etapa.",
                )}{" "}
                <button type="button" className="underline" onClick={baixarModelo}>
                  {t("Baixar modelo")}
                </button>
              </p>
              {/* As três colunas opcionais viram dado da 1ª mensagem e a aba Diagnóstico do
                  contato (lib/prospecting/contexto-da-equipe.ts): o aviso diz o que pode virar fato. */}
              <p className="text-xs text-muted-foreground">
                {t("Colunas opcionais, com o que a sua equipe já sabe de cada empresa: Diagnóstico, Oferta (o que oferecer) e Contexto.")}{" "}
                {t(
                  'O que você escrever em Contexto (uma indicação, um encontro, uma conversa) e em Diagnóstico (o que qualquer um vê de fora, como site, Google e redes) pode aparecer na primeira mensagem como fato. Escreva só o que é verdade. Recados para a equipe, como "falar com calma", não aparecem na mensagem. Não escreva CPF nem telefone de pessoas.',
                )}
              </p>
              {/* Não depende da chave do provedor: a planilha não faz busca paga.
                  Lado a lado só entre sm e lg: a partir de lg o formulário mora na
                  coluna de 320px e os dois botões juntos passam da borda do cartão. */}
              <div className="flex flex-col gap-2 sm:flex-row lg:flex-col">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={conferirLista}
                  disabled={busy}
                >
                  {t("Conferir a lista antes de importar")}
                </Button>
                <Button className="w-full" type="submit" disabled={busy}>
                  {busy ? t("Aguarde…") : t("Importar planilha")}
                </Button>
              </div>
              {previaDaLista && (
                <div role="status" className="rounded-md bg-muted/40 p-3 text-sm">
                  <p className="font-medium">
                    {`${previaDaLista.entram} ${t("entram")} · ${previaDaLista.fora} ${t("ficam de fora")}`}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("Nada foi importado ainda: a conferência não cria campanha.")}
                  </p>
                </div>
              )}
              {resumoDaImportacao && (
                <p role="status" className="rounded-md bg-muted/40 p-3 text-sm">
                  {resumoDaImportacao}
                </p>
              )}
              {recusadasDaImportacao.length > 0 && (
                <div className="text-sm">
                  <p className="font-medium">{t("Linhas que ficam de fora")}</p>
                  <ul className="mt-1 max-h-48 list-disc space-y-1 overflow-y-auto pl-5 text-xs text-muted-foreground">
                    {recusadasDaImportacao.map((r) => (
                      <li key={r.linha}>
                        {t("Linha")} {r.linha}: {t(r.motivo)}
                        {r.detalhe ? ` (${r.detalhe})` : ""}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </form>
            )}
          </Card>
          <section>
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">
                {verArquivadas ? t("Campanhas arquivadas") : t("Suas campanhas")}
              </h2>
              {/* #4359: o arquivamento só é seguro se houver caminho de volta para
                  VER a campanha. O filtro é esse caminho — e ele só aparece quando
                  existe algo arquivado (ou quando já se está olhando as arquivadas). */}
              {(quantasArquivadas > 0 || verArquivadas) && (
                <button
                  type="button"
                  onClick={() => setVerArquivadas((atual) => !atual)}
                  className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                >
                  {verArquivadas
                    ? t("Voltar para as ativas")
                    : `${t("Ver arquivadas")} (${quantasArquivadas})`}
                </button>
              )}
            </div>
            <div className="space-y-3">
              {campanhasDaLista.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  {verArquivadas ? t("Nenhuma campanha arquivada.") : t("Nenhuma campanha aqui.")}
                </p>
              )}
              {gruposDaLista.map((grupo) => {
                const rotuloDoGrupo = grupo.nicho ?? t("Sem nicho");
                return (
                  // #4956 (PR9): um cabeçalho por nicho, e as campanhas embaixo. O
                  // `role="group"` com o mesmo rótulo dá ao leitor de tela o agrupamento
                  // que o olho vê. A chave não colide: nicho vazio vira `null` na régua,
                  // e nenhum nicho real é a string vazia.
                  <div
                    key={`nicho:${grupo.chave ?? ""}`}
                    role="group"
                    aria-label={rotuloDoGrupo}
                    className="space-y-2"
                  >
                    <h3 className="px-1 text-xs font-semibold text-muted-foreground">
                      {rotuloDoGrupo}
                    </h3>
                    {grupo.campanhas.map((c) => (
                      <div
                        key={c.id}
                        className={`flex items-stretch gap-2 rounded-lg border ${campaign?.id === c.id ? "border-primary bg-primary/5" : "bg-card"}`}
                      >
                        <button
                          type="button"
                          onClick={() => abrirCampanha(c.id)}
                          className="min-w-0 flex-1 p-3 text-left"
                        >
                          <span className="block text-sm font-medium">{c.name}</span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {ehImportada(c.search?.origem) && <>{t("Planilha")} · </>}
                            {t(labels[c.status] ?? c.status)} · {c.result_count}{" "}
                            {t("empresas")}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void alternarArquivamento(c)}
                          title={t("Some da lista sem apagar negócios nem conversas")}
                          className="shrink-0 px-3 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                        >
                          {arquivadaEm(c.config) !== null ? t("Desarquivar") : t("Arquivar")}
                        </button>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </section>
        </aside>
        <div className="min-w-0 space-y-5">
          {!campaign && (
            <Card className="flex min-h-80 flex-col items-center justify-center gap-3 p-8 text-center">
              <h2 className="text-xl font-semibold">{t("Sua próxima conversa começa aqui")}</h2>
              <p className="max-w-md text-sm text-muted-foreground">
                {t(
                  "Escolha um segmento e uma região. Depois da pesquisa, defina como a IA deve abordar e o que precisa confirmar para qualificar.",
                )}
              </p>
            </Card>
          )}
          {campaign && (
            <>
              <Card className="@container p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-semibold">{campaign.name}</h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {ehImportada(campaign.search?.origem)
                        ? t("Planilha")
                        : t(labels[campaign.search_status] ?? campaign.search_status)}
                      {campaign.cost_usd !== null
                        ? ` · US$ ${Number(campaign.cost_usd).toFixed(2)}`
                        : ""}
                      {(() => {
                        // A CONEXÃO no cartão (#3896): com uma campanha por
                        // número, "Em andamento" sozinho não diz por onde ela
                        // fala — e é a conexão que o operador escolhe na
                        // próxima.
                        if (!campaign.channel_session_id) return "";
                        const c = data?.channels.find((x) => x.id === campaign.channel_session_id);
                        return c
                          ? ` · ${c.display_name ?? c.phone_number ?? c.id}`
                          : ` · ${t("Conexão removida.")}`;
                      })()}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{t(labels[campaign.status] ?? campaign.status)}</Badge>
                    {/* #5819: quem desligou a frase de saída vê isso enquanto a
                        campanha existir, não só na hora de configurar. */}
                    {campaign.config?.incluir_frase_de_saida === false && (
                      <Badge variant="outline" className="text-destructive">
                        {t("Sem frase de saída")}
                      </Badge>
                    )}
                    {/*
                      A LISTA DE VOLTA (#4360), agora com as duas listas: só as
                      não abordadas ou a campanha inteira, com a situação de
                      cada empresa. Aparece em QUALQUER status — a campanha
                      concluída é a que mais se quer reaproveitar, e com a
                      lista só das não abordadas o botão sumia justamente nela.
                      A contagem é do servidor (`_baixar-lista.tsx`).
                    */}
                    {candidates.length > 0 && <BaixarLista campaignId={campaign.id} />}
                    {/* #4359: o cartão aberto de uma campanha arquivada continua
                        acessível (a lista principal é que a esconde). */}
                    {arquivadaEm(campaign.config) !== null && (
                      <Badge variant="outline">{t("Arquivada")}</Badge>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void alternarArquivamento(campaign)}
                    >
                      {arquivadaEm(campaign.config) !== null ? t("Desarquivar") : t("Arquivar")}
                    </Button>
                  </div>
                </div>
                {campaign.error && (
                  <p role="alert" className="mt-4 rounded-md bg-destructive/10 p-3 text-sm">
                    {/* O motivo da pausa é gravado em português pelo worker
                        (`lib/prospecting/motivo-da-pausa.ts`, #4170) e o
                        dicionário devolve o espanhol; texto fora do dicionário
                        volta como veio, então erro antigo não muda. */}
                    {t(campaign.error)}
                  </p>
                )}
                {/* A grade mede o CARD, não a janela: em 1024px o card divide a tela com a
                    lista de campanhas e colunas demais espremiam o rótulo. São 6 contadores
                    (o score médio é o 6º): 3 colunas ([3,3]) no card comum e 6 só no card
                    bem largo; 5 ou 4 colunas deixariam um contador sozinho na última linha. */}
                <div className="mt-5 grid grid-cols-3 gap-4 @3xl:grid-cols-6">
                  {[
                    [t("Encontrados"), candidates.length],
                    [t("Na fila"), count(["queued", "sending"])],
                    [t("Responderam"), count(["replied", "qualified"])],
                    [t("Pediram para parar"), candidates.filter((c) => c.is_blocked).length],
                    [t("Qualificados"), count(["qualified"])],
                    [t("Prioridade média"), scoreMedio()],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <p className="text-2xl font-semibold tabular-nums">{value}</p>
                      <p className="text-xs text-muted-foreground">{label}</p>
                    </div>
                  ))}
                </div>
                {campaign.skipped_count > 0 && (
                  <p className="mt-3 text-xs text-muted-foreground">
                    {campaign.skipped_count}{" "}
                    {t("resultados repetidos ou indisponíveis foram desconsiderados.")}
                  </p>
                )}
                {/* Doc 358 › 2A: o mesmo arquivo para muitos números frios pesa no
                    bloqueio. Quem configurou a mídia precisa ler isto na campanha. */}
                {configCompleta?.midia_da_abordagem && (
                  <p role="note" className="mt-3 rounded-md bg-muted/40 p-3 text-sm">
                    {t(
                      "Atenção: esta campanha manda o mesmo arquivo junto da primeira mensagem. Quando muita gente que não conhece você recebe o mesmo arquivo, aumenta o risco de o WhatsApp bloquear o seu número. Por segurança, cada número manda o arquivo em no máximo {teto} abordagens por dia; depois disso, as abordagens do dia saem só com o texto.",
                    ).replace("{teto}", String(TETO_DIARIO_DE_MIDIA_POR_NUMERO))}
                  </p>
                )}
                {candidates.length > 0 && (
                  <p className="mt-3 text-xs text-muted-foreground">
                    {t(
                      "Baixar lista tem duas opções: só as empresas que ainda não foram abordadas, ou todas, com a situação de cada uma. Quem pediu para parar, contatos pessoais e quem teve os dados apagados ficam fora das duas listas.",
                    )}
                  </p>
                )}
                {configCompleta && (
                  <>
                    <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                      <p className="text-sm text-muted-foreground">
                        {t("Ritmo:")} {configCompleta.daily_limit}{" "}
                        {t("abordagens em 24 horas, com pelo menos")}{" "}
                        {configCompleta.interval_minutes} {t("minutos entre elas.")}
                        <br />
                        {t("Primeira mensagem:")}{" "}
                        {(configCompleta.fonte_da_abordagem ?? "estrategia") === "agente"
                          ? t("prompt do agente")
                          : t("estratégia do site")}
                        {" · "}
                        {data?.personalizacao?.vendedor_nome
                          ? `${t("Voz:")} ${data.personalizacao.vendedor_nome}`
                          : t("Sem voz definida")}
                        {configCompleta.janela && (
                          <span className="block">
                            {t("Roda só em")} {janelaEmTexto(configCompleta.janela, t)}.
                          </span>
                        )}
                      </p>
                      {campaign.status === "running" ? (
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            perform(
                              { action: "pause", id: campaign.id },
                              t("Novas abordagens pausadas."),
                            )
                          }
                        >
                          {t("Pausar abordagens")}
                        </Button>
                      ) : campaign.status === "paused" ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {/* #4847: a campanha que a JANELA pausou continua
                              pausável pela pessoa. Sem este botão nesse estado,
                              quem quer parar às 14h a campanha da manhã não
                              consegue — ela volta a abordar às 7h do dia
                              seguinte, a menos que seja arquivada. A rota grava
                              `pausada_pela_janela=false`, e a pausa passa a ser
                              definitiva. */}
                          {campaign.pausada_pela_janela === true && (
                            <Button
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                perform(
                                  { action: "pause", id: campaign.id },
                                  t("Novas abordagens pausadas."),
                                )
                              }
                            >
                              {t("Pausar abordagens")}
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            disabled={busy}
                            onClick={() => alternarEdicaoDoRitmo(campaign)}
                          >
                            {t("Editar ritmo")}
                          </Button>
                          <Button
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                              setConfirmandoMover((atual) => (atual === campaign.id ? null : campaign.id))
                            }
                          >
                            {t("Usar lista em outra campanha")}
                          </Button>
                          {/* #4570: instrução, critérios e ofertas são lidos a cada
                              turno; com a campanha parada dá para corrigir o texto
                              (e de onde vem a primeira mensagem) sem criar outra
                              campanha e sem perder a lista. */}
                          <Button
                            variant="outline"
                            disabled={busy}
                            onClick={() => alternarEdicaoDaInstrucao(campaign)}
                          >
                            {t("Editar instrução e critérios")}
                          </Button>
                          {/* #4359, item 2: montar a lista de novo não precisa
                              virar campanha nova — a planilha entra AQUI, com a
                              mesma triagem. Some quando a campanha está
                              arquivada: quem saiu da lista não recebe empresa. */}
                          {arquivadaEm(campaign.config) === null && (
                            <Button
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                setAdicionando((atual) =>
                                  atual === campaign.id ? null : campaign.id,
                                )
                              }
                            >
                              {t("Adicionar empresas")}
                            </Button>
                          )}
                          {/* #4359: campanha arquivada NÃO retoma por aqui — retomar
                              a deixaria invisível e enviando, o pior desfecho. O
                              servidor recusa a retomada e a tela nem oferece. */}
                          {arquivadaEm(campaign.config) === null ? (
                            <Button
                              disabled={busy || aprovacoesPendentes > 0}
                              onClick={() =>
                                perform(
                                  { action: "resume", id: campaign.id },
                                  t("Campanha retomada."),
                                )
                              }
                            >
                              {t("Retomar fila")}
                            </Button>
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              {t("Desarquive a campanha para retomar os envios.")}
                            </p>
                          )}
                        </div>
                      ) : campaign.status === "completed" ? (
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            setConfirmandoMover((atual) => (atual === campaign.id ? null : campaign.id))
                          }
                        >
                          {t("Usar lista em outra campanha")}
                        </Button>
                      ) : null}
                    </div>
                    {campaign.status === "paused" && aprovacoesPendentes > 0 && (
                      <p className="mt-3 text-sm text-amber-700">
                        {t("Revise e aprove as prévias pendentes antes de retomar a fila.")} ({aprovacoesPendentes})
                      </p>
                    )}
                    {/* Só enquanto pausada: depois do Retomar, "retome" seria mentira. */}
                    {reciboAdicionar?.campaignId === campaign.id && campaign.status === "paused" && (
                      <p role="status" className="mt-4 rounded-md border bg-muted/30 p-3 text-sm">
                        {reciboAdicionar.texto}
                      </p>
                    )}
                    {adicionando === campaign.id &&
                      campaign.status === "paused" &&
                      arquivadaEm(campaign.config) === null && (
                        <div
                          role="region"
                          aria-label={t("Adicionar empresas")}
                          className="mt-4 space-y-3 rounded-md border p-4"
                        >
                          <p className="text-sm">
                            {t(
                              "As empresas da planilha entram nesta campanha, com a mesma triagem de uma campanha nova. Quem já é contato, quem pediu para não ser abordado e linhas repetidas ficam de fora.",
                            )}
                          </p>
                          <div>
                            <Label htmlFor="prospecting-adicionar-arquivo">
                              {t("Arquivo da planilha")}
                            </Label>
                            <Input
                              id="prospecting-adicionar-arquivo"
                              key={arquivoAdicionarKey}
                              type="file"
                              accept=".csv,.xlsx"
                              disabled={busy}
                              onChange={(e) => setArquivoAdicionar(e.target.files?.[0] ?? null)}
                            />
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Button disabled={busy} onClick={() => void adicionarEmpresas(campaign.id)}>
                              {t("Adicionar à campanha")}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              disabled={busy}
                              onClick={() => {
                                setAdicionando(null);
                                setArquivoAdicionar(null);
                              }}
                            >
                              {t("Cancelar")}
                            </Button>
                          </div>
                        </div>
                      )}
                    {confirmandoMover === campaign.id &&
                      (campaign.status === "paused" || campaign.status === "completed") && (
                        <div
                          role="region"
                          aria-label={t("Usar lista em outra campanha")}
                          className="mt-4 space-y-3 rounded-md border p-4"
                        >
                          <p className="text-sm">
                            {t(
                              "As empresas que ainda não foram abordadas vão para uma campanha nova, em preparação, onde você escolhe outra conexão, outro agente e outra abordagem. Nenhuma busca é paga de novo.",
                            )}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {t(
                              "Quem já recebeu mensagem, já é contato ou pediu para não ser abordado fica nesta campanha, com o histórico.",
                            )}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <Button disabled={busy} onClick={() => void moverLista(campaign.id)}>
                              {t("Levar a lista")}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              disabled={busy}
                              onClick={() => setConfirmandoMover(null)}
                            >
                              {t("Cancelar")}
                            </Button>
                          </div>
                        </div>
                      )}
                    {campaign.status === "paused" && ritmo?.campaignId === campaign.id && (
                      <form
                        className="mt-4 space-y-3 rounded-md border p-4"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void salvarRitmo();
                        }}
                      >
                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <Label htmlFor="prospecting-pace-daily">
                              {t("Máximo em 24 horas")}
                            </Label>
                            <Input
                              id="prospecting-pace-daily"
                              type="number"
                              min={1}
                              max={50}
                              required
                              value={ritmo.daily_limit}
                              onChange={(e) =>
                                setRitmo({ ...ritmo, daily_limit: Number(e.target.value) })
                              }
                              className="mt-1"
                            />
                          </div>
                          <div>
                            <Label htmlFor="prospecting-pace-spacing">
                              {t("Intervalo mínimo (minutos)")}
                            </Label>
                            <Input
                              id="prospecting-pace-spacing"
                              type="number"
                              min={5}
                              max={1440}
                              required
                              value={ritmo.interval_minutes}
                              onChange={(e) =>
                                setRitmo({ ...ritmo, interval_minutes: Number(e.target.value) })
                              }
                              className="mt-1"
                            />
                          </div>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {t(
                            "Só dá para ajustar com a campanha pausada. Ao retomar, o próximo envio já usa o ritmo novo. Limite de 1 a 50 por dia e intervalo de 5 a 1440 minutos.",
                          )}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <Button type="submit" disabled={busy || !ritmoValido}>
                            {t("Salvar ritmo")}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={busy}
                            onClick={() => setRitmo(null)}
                          >
                            {t("Cancelar")}
                          </Button>
                        </div>
                      </form>
                    )}
                    {campaign.status === "paused" && briefing?.campaignId === campaign.id && (
                      <form
                        className="mt-4 space-y-3 rounded-md border p-4"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!confirmandoBriefing) return;
                          void salvarBriefing();
                        }}
                      >
                        <div>
                          <Label htmlFor="prospecting-edit-instruction">
                            {t("O que a IA deve oferecer e como iniciar")}
                          </Label>
                          <Textarea
                            id="prospecting-edit-instruction"
                            value={briefing.instruction}
                            onChange={(e) =>
                              setBriefing({ ...briefing, instruction: e.target.value })
                            }
                            required
                            minLength={TAMANHO_MINIMO_DO_BRIEFING}
                            maxLength={TAMANHO_MAXIMO_DO_BRIEFING}
                            className="mt-1"
                          />
                        </div>
                        <div>
                          <Label htmlFor="prospecting-edit-qualification">
                            {t("Quando considerar o cliente qualificado")}
                          </Label>
                          <Textarea
                            id="prospecting-edit-qualification"
                            value={briefing.qualification}
                            onChange={(e) =>
                              setBriefing({ ...briefing, qualification: e.target.value })
                            }
                            required
                            minLength={TAMANHO_MINIMO_DO_BRIEFING}
                            maxLength={TAMANHO_MAXIMO_DO_BRIEFING}
                            className="mt-1"
                          />
                        </div>
                        <fieldset className="space-y-2">
                          <legend className="text-sm font-medium">
                            {t("O que esta campanha vende")}
                          </legend>
                          {OFERTAS_DA_CAMPANHA.map(
                            (valor) => [valor, t(ROTULOS_DAS_OFERTAS[valor])] as const,
                          ).map(([valor, rotulo]) => (
                            <label key={valor} className="flex items-start gap-2 text-sm">
                              <input
                                type="checkbox"
                                className="mt-1"
                                checked={briefing.ofertas.includes(valor)}
                                disabled={busy || !briefing.usar_ficha_digital}
                                onChange={() => {
                                  const ligadas = briefing.ofertas.includes(valor)
                                    ? briefing.ofertas.filter((o) => o !== valor)
                                    : [...briefing.ofertas, valor];
                                  // Pelo menos uma: desmarcar a última não vale.
                                  if (ligadas.length === 0) return;
                                  setBriefing({ ...briefing, ofertas: ligadas });
                                }}
                              />
                              <span>{rotulo}</span>
                            </label>
                          ))}
                        </fieldset>
                        {/* #4829: o interruptor da ficha digital, editável com a campanha
                            pausada — é o modo de quem vende consórcio, crédito, seguro,
                            contabilidade ou consultoria. */}
                        <label className="flex items-start gap-2 text-sm">
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={briefing.usar_ficha_digital}
                            disabled={busy}
                            onChange={(e) =>
                              setBriefing({ ...briefing, usar_ficha_digital: e.target.checked })
                            }
                          />
                          <span>
                            {t(
                              "Usar a ficha digital (site, avaliações, redes) como motivo do contato",
                            )}
                          </span>
                        </label>
                        {!briefing.usar_ficha_digital ? (
                          <p className="text-xs text-muted-foreground">
                            {t(
                              "Desligada, a primeira mensagem abre pelo ramo e pela região da empresa, e não cita nota, avaliações, redes nem auditoria do site. A oferta é a que você escreveu na instrução.",
                            )}
                          </p>
                        ) : null}
                        <fieldset className="space-y-2">
                          <legend className="text-sm font-medium">
                            {t("De onde vem a primeira mensagem")}
                          </legend>
                          {(
                            [
                              ["estrategia", t("Estratégia do site (ângulo pela auditoria)")],
                              ["agente", t("Prompt do agente (sem ângulo de auditoria)")],
                            ] as const
                          ).map(([valor, rotulo]) => (
                            <label key={valor} className="flex items-center gap-2 text-sm">
                              <input
                                type="radio"
                                name="prospecting-fonte-edicao"
                                checked={briefing.fonte_da_abordagem === valor}
                                disabled={busy}
                                onChange={() => setBriefing({ ...briefing, fonte_da_abordagem: valor })}
                              />
                              {rotulo}
                            </label>
                          ))}
                        </fieldset>
                        <p className="text-xs text-muted-foreground">
                          {t(
                            "Vale só para as empresas que ainda não foram abordadas. Quem já recebeu a primeira mensagem continua a conversa com o texto com que ela começou, e as prévias de quem está na fila são refeitas com o texto novo.",
                          )}
                        </p>
                        {confirmandoBriefing ? (
                          <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted p-3">
                            <span className="text-xs">
                              {t(
                                "Confirmar a troca do texto desta campanha? Quem já foi abordado não recebe nada de novo por causa disso.",
                              )}
                            </span>
                            <Button type="submit" disabled={busy || !briefingValido}>
                              {t("Confirmar alteração")}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              disabled={busy}
                              onClick={() => setConfirmandoBriefing(false)}
                            >
                              {t("Cancelar")}
                            </Button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              disabled={busy || !briefingValido}
                              onClick={() => setConfirmandoBriefing(true)}
                            >
                              {t("Salvar instrução e critérios")}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              disabled={busy}
                              onClick={() => {
                                setBriefing(null);
                                setConfirmandoBriefing(false);
                              }}
                            >
                              {t("Cancelar")}
                            </Button>
                          </div>
                        )}
                      </form>
                    )}
                  </>
                )}
              </Card>
              {/* #4430: rascunho ARQUIVADO não inicia — iniciar o deixaria invisível e
                  enviando. O servidor recusa (409), e a tela troca o formulário pelo aviso. */}
              {campaign.status === "draft" &&
                campaign.search_status === "succeeded" &&
                candidates.length > 0 &&
                arquivadaEm(campaign.config) !== null && (
                  <Card className="p-5">
                    <p className="text-sm text-muted-foreground">
                      {t("Desarquive a campanha para iniciar os envios.")}
                    </p>
                  </Card>
                )}
              {campaign.status === "draft" &&
                campaign.search_status === "succeeded" &&
                candidates.length > 0 &&
                arquivadaEm(campaign.config) === null && (
                  <Card className="p-5">
                    <h2 className="text-lg font-semibold">{t("2. Preparar a abordagem")}</h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {t(
                        "A IA usa o agente escolhido para abrir a conversa e atender as respostas. As proteções do canal continuam valendo.",
                      )}
                    </p>
                    {!configCompleta && (
                      <div className="mt-4 space-y-4">
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant={!manual ? "secondary" : "outline"}
                            onClick={() =>
                              setManualCampaigns((current) => ({
                                ...current,
                                [campaign.id]: false,
                              }))
                            }
                          >
                            {t("Configurar por conversa")}
                          </Button>
                          <Button
                            type="button"
                            variant={manual ? "secondary" : "outline"}
                            onClick={() =>
                              setManualCampaigns((current) => ({ ...current, [campaign.id]: true }))
                            }
                          >
                            {t("Usar agente existente / configurar manualmente")}
                          </Button>
                        </div>
                        {!manual && !config.agent_id && data && (
                          <ProspectingAgentBuilder
                            key={campaign.id}
                            campaign={campaign}
                            config={config}
                            channels={data.channels}
                            stages={data.stages}
                            onCreated={selectCreatedAgent}
                          />
                        )}
                        {!manual && config.agent_id && (
                          <section
                            aria-label={t("Agente selecionado")}
                            className="space-y-2 rounded-xl border bg-muted/20 p-4 text-sm"
                          >
                            <p className="font-semibold">
                              {agents.find((agent) => agent.id === config.agent_id)?.name ??
                                t("Agente selecionado")}
                            </p>
                            <p className="whitespace-pre-wrap text-muted-foreground">
                              {config.instruction}
                            </p>
                            <div className="flex flex-wrap gap-4">
                              <Link
                                className="underline"
                                href={`/app/ai/agents/${config.agent_id}`}
                              >
                                {t("Configurações avançadas do agente")}
                              </Link>
                              <Link
                                className="underline"
                                href={`/app/ai/agents/${config.agent_id}#voice-assistant`}
                              >
                                {t("Configurar assistente de voz")}
                              </Link>
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {t(
                                "Agente pronto. Escolha o ritmo abaixo e inicie quando estiver preparado.",
                              )}
                            </p>
                          </section>
                        )}
                      </div>
                    )}
                    {(manual || config.agent_id) && (
                      <form
                        className="mt-5 space-y-4"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void perform({ action: "start", id: campaign.id, config }, (resposta) => {
                            // Entrou pausada esperando a janela (#4830, saída 2):
                            // o aviso é o mesmo motivo do cartão, não a promessa
                            // de abordagem em um minuto.
                            const motivo = (resposta as { data?: { motivo?: unknown } }).data
                              ?.motivo;
                            // Uma chave literal por ramo: `t(motivo)` não teria espanhol
                            // conferido (cerca i18n-espanhol-cobre-a-tela). As frases são
                            // MOTIVO_DA_PAUSA_PELA_JANELA e MOTIVO_DA_ESPERA_PELO_NUMERO de
                            // lib/prospecting/janela-da-campanha.ts, que não pode vir para o
                            // navegador (puxa o código do canal).
                            if (motivo === "Fora do horário da campanha. Ela volta sozinha na próxima abertura.") {
                              return t("Fora do horário da campanha. Ela volta sozinha na próxima abertura.");
                            }
                            if (
                              motivo ===
                              "O horário da campanha abriu, mas o número está com outra campanha em andamento. Ela retoma sozinha quando o número ficar livre."
                            ) {
                              return t(
                                "O horário da campanha abriu, mas o número está com outra campanha em andamento. Ela retoma sozinha quando o número ficar livre.",
                              );
                            }
                            // Motivo que esta tela não conhece: mostra o texto do servidor,
                            // nunca a promessa de abordagem em um minuto.
                            return typeof motivo === "string"
                              ? motivo
                              : t(
                                  "Campanha iniciada. A primeira abordagem será preparada após um minuto.",
                                );
                          });
                        }}
                      >
                        {configCompleta && (
                          <p className="text-sm text-muted-foreground">
                            {t(
                              "Esta campanha já começou a preparar contatos. Sua configuração foi preservada para retomar com segurança.",
                            )}
                          </p>
                        )}
                        <fieldset disabled={!!configCompleta} className="space-y-4">
                          {manual && (
                            <div className="space-y-4">
                              <div className="grid gap-4 md:grid-cols-2">
                                <div>
                                  <Label htmlFor="prospecting-agent">{t("Agente de IA")}</Label>
                                  <select
                                    id="prospecting-agent"
                                    className={`${selectClass} mt-1`}
                                    value={config.agent_id}
                                    onChange={(e) => update("agent_id", e.target.value)}
                                    required
                                  >
                                    <option value="">{t("Escolha um agente publicado")}</option>
                                    {agents.map((a) => (
                                      <option key={a.id} value={a.id}>
                                        {a.name}
                                      </option>
                                    ))}
                                  </select>
                                  {config.agent_id && (
                                    <Link
                                      className="mt-2 block text-xs underline"
                                      href={`/app/ai/agents/${config.agent_id}`}
                                    >
                                      {t("Configurações avançadas do agente")}
                                    </Link>
                                  )}
                                </div>
                                <div>
                                  <Label htmlFor="prospecting-channel">
                                    {t("Conexão de saída")}
                                  </Label>
                                  <select
                                    id="prospecting-channel"
                                    className={`${selectClass} mt-1`}
                                    value={config.channel_session_id}
                                    onChange={(e) => update("channel_session_id", e.target.value)}
                                    required
                                  >
                                    <option value="">{t("Escolha uma conexão ativa")}</option>
                                    {data?.channels
                                      .filter((c) => c.status === "WORKING")
                                      .map((c) => (
                                        <option key={c.id} value={c.id}>
                                          {c.display_name ?? c.phone_number ?? c.id}
                                        </option>
                                      ))}
                                  </select>
                                  <Link className="text-xs underline" href="/app/connections">
                                    {t("Ver conexões e proteções de envio")}
                                  </Link>
                                </div>
                              </div>
                              <div>
                                <Label htmlFor="prospecting-pipeline">{t("Funil")}</Label>
                                <select
                                  id="prospecting-pipeline"
                                  className={`${selectClass} mt-1`}
                                  value={funil}
                                  required
                                  onChange={(e) => {
                                    setConfig((c) => ({
                                      ...c,
                                      pipeline_id: e.target.value,
                                      stage_id: "",
                                      qualified_stage_id: "",
                                    }));
                                  }}
                                >
                                  <option value="">{t("Escolha o funil")}</option>
                                  {[
                                    ...new Map(
                                      data?.stages.map((s) => [s.pipeline_id, s.pipeline_name]),
                                    ).entries(),
                                  ].map(([id, name]) => (
                                    <option key={id} value={id}>
                                      {name}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div className="grid gap-4 md:grid-cols-2">
                                {(
                                  [
                                    ["stage_id", "Etapa inicial"],
                                    ["qualified_stage_id", "Etapa de qualificados"],
                                  ] as const
                                ).map(([field, label]) => (
                                  <div key={field}>
                                    <Label htmlFor={`prospecting-${field}`}>{t(label)}</Label>
                                    <select
                                      id={`prospecting-${field}`}
                                      className={`${selectClass} mt-1`}
                                      required
                                      value={config[field]}
                                      onChange={(e) => update(field, e.target.value)}
                                    >
                                      <option value="">{t("Escolha a etapa")}</option>
                                      {data?.stages
                                        .filter((s) => s.pipeline_id === funil)
                                        .map((s) => (
                                          <option key={s.id} value={s.id}>
                                            {s.name}
                                          </option>
                                        ))}
                                    </select>
                                  </div>
                                ))}
                              </div>
                              <div>
                                <Label htmlFor="prospecting-instruction">
                                  {t("O que a IA deve oferecer e como iniciar")}
                                </Label>
                                <Textarea
                                  id="prospecting-instruction"
                                  value={config.instruction}
                                  onChange={(e) => update("instruction", e.target.value)}
                                  required
                                  minLength={10}
                                  maxLength={2000}
                                  className="mt-1"
                                  placeholder={t(
                                    "Descreva sua oferta e o objetivo da primeira conversa.",
                                  )}
                                />
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {t(
                                    "Este texto se soma ao prompt do agente nas conversas desta campanha. Se você mudar o prompt do agente, confira se os dois ainda dizem a mesma coisa.",
                                  )}
                                </p>
                              </div>
                              <div>
                                <Label htmlFor="prospecting-qualification">
                                  {t("Quando considerar o cliente qualificado")}
                                </Label>
                                <Textarea
                                  id="prospecting-qualification"
                                  value={config.qualification}
                                  onChange={(e) => update("qualification", e.target.value)}
                                  required
                                  minLength={10}
                                  maxLength={2000}
                                  className="mt-1"
                                  placeholder={t(
                                    "Ex.: confirmou a necessidade, participa da decisão e deseja conversar sobre a solução.",
                                  )}
                                />
                              </div>
                              <fieldset className="space-y-2">
                                <legend className="text-sm font-medium">
                                  {t("O que esta campanha vende")}
                                </legend>
                                <p className="text-xs text-muted-foreground">
                                  {t(
                                    "A auditoria do site escolhe o melhor argumento por empresa, nesta ordem.",
                                  )}
                                </p>
                                {OFERTAS_DA_CAMPANHA.map(
                                  (valor) => [valor, t(ROTULOS_DAS_OFERTAS[valor])] as const,
                                ).map(([valor, rotulo]) => (
                                  <label key={valor} className="flex items-start gap-2 text-sm">
                                    <input
                                      type="checkbox"
                                      className="mt-1"
                                      checked={(config.ofertas ?? ["site"]).includes(valor)}
                                      disabled={busy || config.usar_ficha_digital === false}
                                      onChange={() => {
                                        const atuais = config.ofertas ?? ["site"];
                                        const ligadas = atuais.includes(valor)
                                          ? atuais.filter((o) => o !== valor)
                                          : [...atuais, valor];
                                        // Pelo menos uma: desmarcar a última não vale.
                                        if (ligadas.length === 0) return;
                                        update("ofertas", ligadas);
                                      }}
                                    />
                                    <span>{rotulo}</span>
                                  </label>
                                ))}
                              </fieldset>
                              {/* #4829: campanha que NÃO vende presença digital. Desligada,
                                  a ficha digital (nota, avaliações, redes, auditoria) sai da
                                  primeira mensagem e a abertura passa a ser pelo que a empresa
                                  é; a oferta é a do texto da instrução. */}
                              <fieldset className="space-y-2">
                                <legend className="text-sm font-medium">
                                  {t("Motivo do primeiro contato")}
                                </legend>
                                <label className="flex items-start gap-2 text-sm">
                                  <input
                                    type="checkbox"
                                    className="mt-1"
                                    checked={config.usar_ficha_digital !== false}
                                    disabled={busy}
                                    onChange={(e) =>
                                      update("usar_ficha_digital", e.target.checked)
                                    }
                                  />
                                  <span>
                                    {t(
                                      "Usar a ficha digital (site, avaliações, redes) como motivo do contato",
                                    )}
                                  </span>
                                </label>
                                <p className="text-xs text-muted-foreground">
                                  {t(
                                    "Desligada, a primeira mensagem abre pelo ramo e pela região da empresa, e não cita nota, avaliações, redes nem auditoria do site. É o modo de quem vende consórcio, crédito, seguro, contabilidade ou consultoria: a oferta é a que você escreveu na instrução.",
                                  )}
                                </p>
                              </fieldset>
                            </div>
                          )}
                          <div className="grid grid-cols-2 gap-4">
                            <div>
                              <Label htmlFor="prospecting-daily">{t("Máximo em 24 horas")}</Label>
                              <Input
                                id="prospecting-daily"
                                type="number"
                                min={1}
                                max={50}
                                required
                                value={config.daily_limit}
                                onChange={(e) => update("daily_limit", Number(e.target.value))}
                                className="mt-1"
                              />
                            </div>
                            <div>
                              <Label htmlFor="prospecting-spacing">
                                {t("Intervalo mínimo (minutos)")}
                              </Label>
                              <Input
                                id="prospecting-spacing"
                                type="number"
                                min={5}
                                max={1440}
                                required
                                value={config.interval_minutes}
                                onChange={(e) => update("interval_minutes", Number(e.target.value))}
                                className="mt-1"
                              />
                            </div>
                          </div>
                          <fieldset className="space-y-2">
                            <legend className="text-sm font-medium">
                              {t("Rodar só em horário próprio")}
                            </legend>
                            <label className="flex items-start gap-2 text-sm">
                              <input
                                type="checkbox"
                                className="mt-1"
                                checked={!!config.janela}
                                disabled={busy}
                                onChange={(e) =>
                                  update(
                                    "janela",
                                    e.target.checked
                                      ? { dias: [1, 2, 3, 4, 5], inicio: 7, fim: 12 }
                                      : undefined,
                                  )
                                }
                              />
                              <span>
                                {t("Esta campanha só dispara nos dias e horas abaixo")}
                                <span className="block text-xs text-muted-foreground">
                                  {t(
                                    "Fora do horário ela pausa sozinha e volta na próxima abertura. A janela do número continua valendo: as duas precisam estar abertas. É assim que um número só atende dois nichos — um de manhã, outro à tarde.",
                                  )}
                                </span>
                              </span>
                            </label>
                            {config.janela && (
                              <div className="space-y-3 pl-6">
                                <div className="flex flex-wrap gap-3">
                                  {[
                                    t("Dom"),
                                    t("Seg"),
                                    t("Ter"),
                                    t("Qua"),
                                    t("Qui"),
                                    t("Sex"),
                                    t("Sáb"),
                                  ].map((rotulo, dia) => (
                                    <label key={dia} className="flex items-center gap-1 text-sm">
                                      <input
                                        type="checkbox"
                                        checked={config.janela!.dias.includes(dia)}
                                        disabled={busy}
                                        onChange={() => {
                                          const atuais = config.janela!.dias;
                                          const proximos = atuais.includes(dia)
                                            ? atuais.filter((d) => d !== dia)
                                            : [...atuais, dia].sort((a, b) => a - b);
                                          // Nenhum dia marcado = fila parada para
                                          // sempre; a tela não deixa desmarcar o último.
                                          if (proximos.length === 0) return;
                                          update("janela", { ...config.janela!, dias: proximos });
                                        }}
                                      />
                                      <span>{rotulo}</span>
                                    </label>
                                  ))}
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                  <div>
                                    <Label htmlFor="prospecting-window-start">
                                      {t("Começa às (hora cheia)")}
                                    </Label>
                                    <Input
                                      id="prospecting-window-start"
                                      type="number"
                                      min={0}
                                      max={23}
                                      value={config.janela.inicio}
                                      disabled={busy}
                                      aria-invalid={janelaInvalida}
                                      onChange={(e) =>
                                        update("janela", {
                                          ...config.janela!,
                                          inicio: Number(e.target.value),
                                        })
                                      }
                                      className="mt-1"
                                    />
                                  </div>
                                  <div>
                                    <Label htmlFor="prospecting-window-end">
                                      {t("Termina às (hora cheia)")}
                                    </Label>
                                    <Input
                                      id="prospecting-window-end"
                                      type="number"
                                      min={1}
                                      max={24}
                                      value={config.janela.fim}
                                      disabled={busy}
                                      aria-invalid={janelaInvalida}
                                      onChange={(e) =>
                                        update("janela", {
                                          ...config.janela!,
                                          fim: Number(e.target.value),
                                        })
                                      }
                                      className="mt-1"
                                    />
                                  </div>
                                </div>
                                {janelaInvalida && (
                                  <p className="text-xs text-destructive" role="alert">
                                    {t(
                                      "A janela precisa começar antes de terminar (ex.: 7h às 12h).",
                                    )}
                                  </p>
                                )}
                              </div>
                            )}
                          </fieldset>
                          <fieldset className="space-y-2">
                            <legend className="text-sm font-medium">
                              {t("Quando a empresa entra no funil")}
                            </legend>
                            <label className="flex items-start gap-2 text-sm">
                              <input
                                type="radio"
                                name="prospecting-funnel-entry"
                                checked={(config.funnel_entry ?? "on_start") === "on_send"}
                                onChange={() => update("funnel_entry", "on_send")}
                                className="mt-1"
                              />
                              <span>
                                {t("Só quando for abordada (recomendado)")}
                                <span className="block text-xs text-muted-foreground">
                                  {t("O funil mostra só quem já recebeu a primeira mensagem.")}
                                </span>
                              </span>
                            </label>
                            <label className="flex items-start gap-2 text-sm">
                              <input
                                type="radio"
                                name="prospecting-funnel-entry"
                                checked={(config.funnel_entry ?? "on_start") === "on_start"}
                                onChange={() => update("funnel_entry", "on_start")}
                                className="mt-1"
                              />
                              <span>
                                {t("Todas ao iniciar")}
                                <span className="block text-xs text-muted-foreground">
                                  {t(
                                    "Contato, negócio e conversa de toda a fila são criados na hora de iniciar.",
                                  )}
                                </span>
                              </span>
                            </label>
                          </fieldset>
                          <fieldset className="space-y-2">
                            <legend className="text-sm font-medium">
                              {t("Quando oferecer a opção de parar de receber")}
                            </legend>
                            <div className="flex items-start gap-3">
                              <Switch
                                id="prospecting-incluir-frase-de-saida"
                                checked={config.incluir_frase_de_saida !== false}
                                onCheckedChange={(ligada) =>
                                  update("incluir_frase_de_saida", ligada)
                                }
                                disabled={busy}
                              />
                              <div className="space-y-1">
                                <Label htmlFor="prospecting-incluir-frase-de-saida">
                                  {t("Incluir a frase de saída na mensagem")}
                                </Label>
                                <p className="text-sm text-muted-foreground">
                                  {t(
                                    "Ligada, a mensagem diz como a pessoa para de receber. Desligada, ela sai sem essa frase; o resto da campanha não muda.",
                                  )}
                                </p>
                              </div>
                            </div>
                            {config.incluir_frase_de_saida === false ? (
                              <p className="text-xs text-destructive" role="alert">
                                {t(
                                  "Sem a frase, quem não quiser mais receber pode denunciar a mensagem como spam — e a denúncia não chega ao sistema: o número que pode ser bloqueado é o seu. A resposta PARAR ou SAIR continua bloqueando o contato, e o limite diário, o intervalo e o anti-repetição seguem valendo.",
                                )}
                              </p>
                            ) : (
                              <>
                            <label className="flex items-start gap-2 text-sm">
                              <input
                                type="radio"
                                name="prospecting-exit-offer"
                                checked={(config.exit_offer ?? "first_message") === "first_message"}
                                onChange={() => update("exit_offer", "first_message")}
                                className="mt-1"
                              />
                              <span>
                                {t("Na primeira mensagem (recomendado)")}
                                <span className="block text-xs text-muted-foreground">
                                  {/* A frase é a ENVIADA: idioma da organização, não da interface. */}
                                  {t("A abertura já diz como parar:")}{" "}
                                  {textoDaSaidaEfetivo(config.texto_da_saida, data?.organization_locale)}
                                </span>
                              </span>
                            </label>
                            <label className="flex items-start gap-2 text-sm">
                              <input
                                type="radio"
                                name="prospecting-exit-offer"
                                checked={(config.exit_offer ?? "first_message") === "second_message"}
                                onChange={() => update("exit_offer", "second_message")}
                                className="mt-1"
                              />
                              <span>
                                {t("Atrasar para a 2ª mensagem")}
                                <span className="block text-xs text-muted-foreground">
                                  {t(
                                    "A abertura só cumprimenta e confirma se é a empresa certa, sem oferta. A instrução para parar vai na mensagem seguinte.",
                                  )}
                                </span>
                              </span>
                            </label>
                            {config.exit_offer === "second_message" && (
                              <p className="mt-1 text-xs text-muted-foreground">
                                {t(
                                  "Exemplo de instrução para os atrasados: na primeira mensagem, só cumprimente e pergunte se é da empresa. Quando a pessoa responder, apresente-se e peça permissão para mostrar o serviço.",
                                )}
                              </p>
                            )}
                            <div>
                              <Label htmlFor="prospecting-texto-da-saida">
                                {t("Texto da opção de parar")}
                              </Label>
                              <Input
                                id="prospecting-texto-da-saida"
                                value={config.texto_da_saida ?? ""}
                                maxLength={TAMANHO_MAXIMO_DO_TEXTO_DA_SAIDA}
                                aria-invalid={problemaDoTextoDaSaida !== null}
                                onChange={(e) => update("texto_da_saida", e.target.value)}
                                placeholder={rodapeDeSaida(data?.organization_locale)}
                                className="mt-1"
                              />
                              <p className="mt-1 text-xs text-muted-foreground">
                                {t(
                                  "Opcional. Em branco, sai a frase padrão. Até 160 caracteres, sem link, e precisa conter a palavra que a pessoa responde para sair.",
                                )}
                              </p>
                              {problemaDoTextoDaSaida && (
                                <p className="mt-1 text-xs text-destructive" role="alert">
                                  {problemaDoTextoDaSaida === "sem_palavra"
                                    ? t(
                                        "Inclua a palavra que a pessoa responde para sair; sem ela o pedido não é reconhecido.",
                                      )
                                    : problemaDoTextoDaSaida === "palavra_escondida"
                                      ? t(
                                          "A palavra está no texto, mas riscada, escondida ou em código. Tire a marcação de cima dela: é o que a pessoa vai responder.",
                                        )
                                      : t("Use até 160 caracteres e nenhum link.")}
                                </p>
                              )}
                            </div>
                              </>
                            )}
                          </fieldset>
                          <fieldset className="space-y-2">
                            <legend className="text-sm font-medium">
                              {t("De onde vem a primeira mensagem")}
                            </legend>
                            <label className="flex items-start gap-2 text-sm">
                              <input
                                type="radio"
                                name="prospecting-fonte-da-abordagem"
                                checked={(config.fonte_da_abordagem ?? "estrategia") === "estrategia"}
                                onChange={() => update("fonte_da_abordagem", "estrategia")}
                                className="mt-1"
                              />
                              <span>
                                {t("Estratégia do site (ângulo pela auditoria)")}
                                <span className="block text-xs text-muted-foreground">
                                  {t(
                                    "A mensagem parte do que a auditoria achou no site de cada empresa e das ofertas marcadas.",
                                  )}
                                </span>
                              </span>
                            </label>
                            <label className="flex items-start gap-2 text-sm">
                              <input
                                type="radio"
                                name="prospecting-fonte-da-abordagem"
                                checked={config.fonte_da_abordagem === "agente"}
                                onChange={() => update("fonte_da_abordagem", "agente")}
                                className="mt-1"
                              />
                              <span>
                                {t("Prompt do agente (sem ângulo de auditoria)")}
                                <span className="block text-xs text-muted-foreground">
                                  {t(
                                    "O roteiro do agente escolhido é a referência principal. A auditoria não entra na mensagem; as regras de transparência e a opção de parar continuam.",
                                  )}
                                </span>
                              </span>
                            </label>
                          </fieldset>
                          <ArquivoDaAbordagem
                            valor={config.midia_da_abordagem}
                            onChange={(midia) => update("midia_da_abordagem", midia)}
                            travado={!!configCompleta}
                          />
                          <div>
                            <Label htmlFor="prospecting-contact-tags">
                              {t("Etiquetas do contato")}
                            </Label>
                            <Input
                              id="prospecting-contact-tags"
                              value={textoDasEtiquetas}
                              aria-invalid={etiquetasComProblema !== null}
                              onChange={(e) => {
                                if (!campaign) return;
                                setTagsDigitadas((atuais) => ({
                                  ...atuais,
                                  [campaign.id]: e.target.value,
                                }));
                                update("contact_tags", normalizarTags(e.target.value.split(",")));
                              }}
                              className="mt-1"
                              placeholder={t("Ex.: estetica, clinicas")}
                            />
                            <p className="mt-1 text-xs text-muted-foreground">
                              {t(
                                "As skills com estas etiquetas entram desde a primeira resposta. Separe por vírgula, até 5. Vem preenchida com o nicho da busca quando ele cabe; pode trocar.",
                              )}
                            </p>
                            {etiquetasComProblema && (
                              <p className="mt-1 text-xs text-destructive" role="alert">
                                {etiquetasComProblema === "demais"
                                  ? t("São no máximo 5 etiquetas. Apague as que sobraram para iniciar.")
                                  : t("Cada etiqueta tem até 40 caracteres. Encurte a mais longa para iniciar.")}
                              </p>
                            )}
                          </div>
                          <div>
                            <Label htmlFor="prospecting-basis">
                              {t("Referência da avaliação de legítimo interesse")}
                            </Label>
                            <Input
                              id="prospecting-basis"
                              value={config.legal_basis_ref}
                              onChange={(e) => update("legal_basis_ref", e.target.value)}
                              minLength={3}
                              maxLength={500}
                              required
                              className="mt-1"
                            />
                            <p className="mt-1 text-xs text-muted-foreground">
                              {t(
                                "Informe a referência real da avaliação que fundamenta esta prospecção. Isso não registra consentimento dos contatos.",
                              )}
                            </p>
                          </div>
                          <div>
                            <label className="flex items-start gap-2 text-sm">
                              <input
                                type="checkbox"
                                className="mt-1"
                                checked={config.exigir_aprovacao_da_previa === true}
                                disabled={busy}
                                onChange={(e) =>
                                  update("exigir_aprovacao_da_previa", e.target.checked)
                                }
                              />
                              <span>{t("Aprovar a prévia de cada empresa antes do primeiro contato")}</span>
                            </label>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {t(
                                "Ligada, a campanha só inicia, retoma e envia a primeira mensagem de uma empresa depois que alguém da equipe revisar e aprovar a prévia dela. Desligada, o agente envia sozinho, como sempre.",
                              )}
                            </p>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {(config.funnel_entry ?? "on_start") === "on_send"
                              ? t(
                                  "Ao iniciar, as empresas com telefone entram na fila. Cada uma entra no funil só quando for abordada. Contatos já existentes são preservados. A fila faz uma primeira abordagem; respostas seguem no Inbox. Uma mensagem já em transmissão pode concluir após a pausa.",
                                )
                              : t(
                                  "Ao iniciar, os contatos novos com telefone entram no funil. Contatos já existentes são preservados. A fila faz uma primeira abordagem; respostas seguem no Inbox. Uma mensagem já em transmissão pode concluir após a pausa.",
                                )}
                          </p>
                          {aprovacoesPendentes > 0 && (
                            <p className="text-sm text-amber-700">
                              {t("Abra os detalhes de cada empresa selecionada, revise a prévia e aprove antes de iniciar.")} ({aprovacoesPendentes})
                            </p>
                          )}
                        </fieldset>
                        <Button
                          type="submit"
                          disabled={
                            busy ||
                            aprovacoesPendentes > 0 ||
                            !agents.length ||
                            !data?.channels.some((c) => c.status === "WORKING") ||
                            etiquetasComProblema !== null ||
                            (config.incluir_frase_de_saida !== false &&
                              problemaDoTextoDaSaida !== null) ||
                            janelaInvalida
                          }
                        >
                          {t("Iniciar abordagens com IA")}
                        </Button>
                      </form>
                    )}
                  </Card>
                )}
              {candidates.length > 0 && (
                <Card className="overflow-hidden">
                  <div className="border-b p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h2 className="text-lg font-semibold">{t("3. Acompanhar resultados")}</h2>
                        <p className="text-sm text-muted-foreground">
                          {t(
                            "Encontrado é diferente de qualificado. A qualificação depende do que for confirmado na conversa.",
                          )}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {opcoes.avaliarSite ? (
                            <>
                              {t("Sites verificados:")} {sitesVerificados} {t("de")} {marcadas.length}
                            </>
                          ) : (
                            t("Avaliação automática desligada nesta busca")
                          )}
                          {temAgenteNaCampanha && (
                            <>
                              {" · "}
                              {t("Prévias:")} {previasProntas} {t("de")} {marcadas.length}
                            </>
                          )}
                          {whatsappVerificados > 0 && (
                            <>
                              {" · "}
                              {t("WhatsApp verificado:")} {whatsappVerificados} {t("de")}{" "}
                              {comTelefone.length}
                              {semWhatsapp > 0 && (
                                <>
                                  {" ("}
                                  {semWhatsapp} {t("sem WhatsApp, fora da abordagem")}
                                  {")"}
                                </>
                              )}
                            </>
                          )}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Label htmlFor="prospecting-ordenar">{t("Ordenar")}</Label>
                        <select
                          id="prospecting-ordenar"
                          className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                          value={ordenar}
                          disabled={busy}
                          onChange={(e) => setOrdenar(e.target.value as "" | "score")}
                        >
                          <option value="">{t("Recentes")}</option>
                          <option value="score">{t("Prioridade")}</option>
                        </select>
                      </div>
                      {canSelect && (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs text-muted-foreground">
                            {noRascunho
                              ? t(
                                  "Somente as empresas marcadas entram na fila ao iniciar as abordagens.",
                                )
                              : t(
                                  "Com a campanha pausada, marque ou desmarque as empresas que ainda estão na fila. Quem já foi abordado não muda.",
                                )}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy || elegiveis.length === 0 || allSelected}
                            onClick={() =>
                              setSelection(
                                elegiveis.map((c) => c.id),
                                true,
                              )
                            }
                          >
                            {t("Marcar todas")}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy || noneSelected}
                            onClick={() =>
                              setSelection(
                                elegiveis.map((c) => c.id),
                                false,
                              )
                            }
                          >
                            {t("Desmarcar todas")}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy || pendentesDeSite === 0}
                            onClick={() =>
                              void perform(
                                { action: "verificar_sites", id: campaign!.id },
                                t("Verificação de sites rodou uma rodada."),
                              )
                            }
                          >
                            {t("Verificar agora")} ({pendentesDeSite})
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() =>
                              void perform(
                                { action: "completar_fichas", id: campaign!.id },
                                (resposta) => {
                                  const r = (
                                    resposta as {
                                      data: { completadas: number; faltam: number };
                                    }
                                  ).data;
                                  const feito = `${t("Fichas completadas:")} ${r.completadas}.`;
                                  return r.faltam > 0
                                    ? `${feito} ${t("Clique de novo para continuar.")}`
                                    : feito;
                                },
                              )
                            }
                          >
                            {t("Completar fichas")}
                          </Button>
                          {desmarcadas.length > 0 && (
                            <button
                              type="button"
                              className="text-xs underline"
                              onClick={() => setMostrarDesmarcadas((v) => !v)}
                            >
                              {mostrarDesmarcadas
                                ? t("Esconder desmarcadas")
                                : `${t("Mostrar desmarcadas")} (${desmarcadas.length})`}
                            </button>
                          )}
                          {descartaveis.length > 0 &&
                            (confirmandoExclusao ? (
                              <span className="flex flex-wrap items-center gap-2">
                                <span className="text-xs text-muted-foreground">
                                  {t(
                                    "Excluir tira essas empresas da lista. Em outra busca, elas podem aparecer de novo como novas.",
                                  )}
                                </span>
                                <Button
                                  type="button"
                                  variant="destructive"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => void excluirDesmarcadas()}
                                >
                                  {t("Confirmar exclusão")}
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => setConfirmandoExclusao(false)}
                                >
                                  {t("Cancelar")}
                                </Button>
                              </span>
                            ) : (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={busy}
                                onClick={() => setConfirmandoExclusao(true)}
                              >
                                {`${t("Excluir desmarcadas")} (${descartaveis.length})`}
                              </Button>
                            ))}
                          {naFilaPausada && !criaSoNoEnvio && (
                            <span className="basis-full text-xs text-muted-foreground">
                              {t(
                                "Esta campanha já criou o contato e o negócio dessas empresas ao iniciar. Desmarcar só impede o envio: elas continuam no funil.",
                              )}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  {candidates.length > 0 && (
                    <div
                      className="flex flex-wrap items-center gap-2 border-b px-4 py-3"
                      role="group"
                      aria-label={t("Filtrar a lista")}
                    >
                      <span className="text-xs text-muted-foreground">{t("Filtrar:")}</span>
                      {FILTROS_DA_LISTA.map((f) => {
                        const ligado = filtros.has(f);
                        return (
                          <button
                            key={f}
                            type="button"
                            aria-pressed={ligado}
                            onClick={() =>
                              setFiltros((atual) => {
                                const proximo = new Set(atual);
                                if (proximo.has(f)) proximo.delete(f);
                                else proximo.add(f);
                                return proximo;
                              })
                            }
                            className={`rounded-full border px-3 py-1 text-xs ${ligado ? "border-primary bg-primary text-primary-foreground" : "bg-background text-foreground"}`}
                          >
                            {ROTULOS_DOS_FILTROS[f]} ({contagemDosFiltros[f]})
                          </button>
                        );
                      })}
                      {filtros.size > 0 && (
                        <>
                          <span className="text-xs text-muted-foreground">
                            {`${visiveis.length}/${antesDosFiltros.length}`}
                          </span>
                          <button
                            type="button"
                            className="text-xs underline"
                            onClick={() => setFiltros(new Set())}
                          >
                            {t("Limpar filtros")}
                          </button>
                        </>
                      )}
                      {filtros.has("whatsapp") && whatsappVerificados === 0 && (
                        <span className="basis-full text-xs text-muted-foreground">
                          {t(
                            "Nenhum telefone desta lista foi conferido no WhatsApp ainda. A conferência roda com o módulo de conferir WhatsApp ligado.",
                          )}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b bg-muted/30 text-xs text-muted-foreground">
                        <tr>
                          {canSelect && (
                            <th className="p-4">
                              <label className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={filtros.size ? todasNaVistaMarcadas : allSelected}
                                  disabled={
                                    busy ||
                                    (filtros.size ? elegiveisNaVista : elegiveis).length === 0
                                  }
                                  onChange={() =>
                                    filtros.size
                                      ? setSelection(
                                          elegiveisNaVista.map((c) => c.id),
                                          !todasNaVistaMarcadas,
                                        )
                                      : setSelection(
                                          elegiveis.map((c) => c.id),
                                          !allSelected,
                                        )
                                  }
                                  aria-label={t("Alternar seleção de todas as empresas")}
                                />
                                <span>{t("Abordar")}</span>
                              </label>
                            </th>
                          )}
                          <th className="p-4">{t("Empresa")}</th>
                          <th className="p-4">{t("Informações")}</th>
                          <th className="p-4">{t("Progresso")}</th>
                          <th className="p-4">{t("Auditoria")}</th>
                          <th className="p-4">{t("Conversa")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visiveisDaPagina.map((c) => (
                          <tr key={c.id} className="border-b last:border-0">
                            {canSelect && (
                              <td className="p-4 align-top">
                                {marcavel(c) && (
                                  <input
                                    type="checkbox"
                                    checked={c.selected !== false}
                                    disabled={busy}
                                    onChange={() => setSelection([c.id], c.selected === false)}
                                    aria-label={t("Marcar empresa para abordagem")}
                                  />
                                )}
                              </td>
                            )}
                            <td className="p-4 align-top">
                              <p className="font-medium">{c.data.name}</p>
                              <p className="mt-1 text-xs text-muted-foreground">
                                {c.data.category}
                              </p>
                              <p className="mt-1 text-xs">{c.data.phone ?? t("Sem telefone")}</p>
                              {c.data.phone && c.data.whatsapp?.existe === true && (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {t("Tem WhatsApp")}
                                </p>
                              )}
                              {c.data.phone && c.data.whatsapp?.existe === false && (
                                <p className="mt-1 text-xs font-medium">{t("Sem WhatsApp")}</p>
                              )}
                            </td>
                            <td className="max-w-64 p-4 align-top">
                              <p className="text-xs text-muted-foreground">{c.data.address}</p>
                              {safePublicLink(c.data.website) && (
                                <a
                                  className="mt-1 block underline"
                                  href={safePublicLink(c.data.website)}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {t("Site da empresa")}
                                </a>
                              )}
                              <p className="mt-1 text-xs text-muted-foreground">
                                {c.data.rating ?? "—"} ★ · {c.data.reviews ?? 0} {t("avaliações")}
                              </p>
                              {c.data.emails.map((email) => (
                                <p key={email} className="mt-1 text-xs break-all">
                                  {email}
                                </p>
                              ))}
                            </td>
                            <td className="max-w-64 p-4 align-top">
                              <Badge variant="outline">{t(labels[c.progress] ?? c.progress)}</Badge>
                              {c.error && (
                                <p className="mt-2 text-xs text-muted-foreground">{t(c.error)}</p>
                              )}
                              {c.message_status && (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {t("Mensagem:")} {c.message_status}
                                </p>
                              )}
                              {/* Só quem já recebeu a 1ª mensagem: o worker grava automatic_sends=1 quando ela sai. */}
                              {campaign?.config?.exit_offer === "second_message" &&
                                campaign?.config?.incluir_frase_de_saida !== false &&
                                (c.automatic_sends ?? 0) > 0 && (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {c.exit_offered_at
                                    ? t("Saída oferecida")
                                    : t("Saída ainda não oferecida")}
                                </p>
                              )}
                            </td>
                            <td className="max-w-80 p-4 align-top">
                              <AuditoriaDoCandidato
                                candidateId={c.id}
                                data={c.data}
                                ofertas={ofertasDaCampanha}
                                nicho={nichoDaCampanha || c.data.category || ""}
                                status={c.status ?? c.progress}
                                disabled={busy}
                                temAgente={podeGerarPreviaAMao}
                                config={config}
                                podeAprovar={
                                  !!campaign &&
                                  config.exigir_aprovacao_da_previa === true &&
                                  !!config.agent_id &&
                                  ["draft", "paused"].includes(campaign.status) &&
                                  c.selected !== false &&
                                  ["new", "queued"].includes(c.status ?? "")
                                }
                                sobrescritaVocabulario={data?.personalizacao?.vocabulario ?? null}
                                onReanalisar={reanalisarSite}
                                onPrevia={preverAbordagem}
                                onAprovar={aprovarPrevia}
                                fonte={fonteDaCampanha}
                              />
                              <PreviaNaLinha
                                candidato={c}
                                temAgente={temAgenteNaCampanha}
                                previaDesligada={!opcoes.gerarPrevia}
                                agoraIso={agora}
                                fonte={fonteDaCampanha}
                              />
                            </td>
                            <td className="p-4 align-top">
                              {c.conversation_id && (
                                <Link
                                  className="underline"
                                  href={`/app/inbox?id=${c.conversation_id}`}
                                >
                                  {t("Abrir no Inbox")}
                                </Link>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {visiveis.length > 0 && (
                    <Paginacao
                      className="border-t p-4"
                      pagina={paginaVistaDaLista}
                      totalDePaginas={paginasDaLista}
                      total={visiveis.length}
                      tamanho={tamanhoDaLista}
                      onPagina={setPaginaDaLista}
                      onTamanho={setTamanhoDaLista}
                    />
                  )}
                </Card>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}
