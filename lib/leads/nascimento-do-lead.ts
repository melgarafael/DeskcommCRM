/**
 * A CONVERSA VIRA LEAD — o elo que faltava (spec 17 §3).
 *
 * ═══ O PROBLEMA, MEDIDO ═══
 *
 * Na produção deste projeto, em 2026-08-06: **32 conversas para 15 leads**, e
 * **13 dos 15 leads sem contato vinculado**. Varredura no repo: nenhum código
 * inseria em `crm_leads` a partir de conversa. Quem escrevia no WhatsApp virava
 * contato e parava ali.
 *
 * O `crm_leads.contact_id` sempre existiu, e a UI já o usa (`LeadDossier` abre a
 * timeline por contato). O vínculo não estava quebrado — estava **vazio**.
 *
 * ═══ POR QUE ISTO É O ANTI-MORTE, E NÃO CONVENIÊNCIA ═══
 *
 * O invariante 4 do sistema vivo diz que nenhuma demanda fica sem próximo passo.
 * Hoje **conversa fora do funil não é cobrada por ninguém**: nem pelo Radar de
 * Risco, nem pelo motor de follow-up — os dois trabalham sobre `crm_leads`.
 *
 * Alguém que escreveu, não foi respondido e não estava no funil desaparecia sem
 * deixar rastro em lugar nenhum que alguém olhe. O lead nascendo é o que coloca
 * essa pessoa no radar.
 *
 * ═══ O SISTEMA CRIA, NÃO O MODELO ═══
 *
 * Determinístico, no ingest. É a mesma razão da spec 16 impor o checkpoint em
 * vez de confiar numa tool: entrada de funil que depende de o modelo lembrar é
 * entrada que falha justamente no turno atípico.
 *
 * ═══ NADA É FIXO ═══
 *
 * O funil de entrada é `crm_pipelines.is_default` — que já existe, já tem tela e
 * já tem regra de exclusividade (`lib/pipelines/pipeline-editing.ts`). A etapa é
 * a de menor `position` entre as não-arquivadas, SALVO quando o funil declara
 * outra (`settings.entrada_do_inbox`, issue #3011): a declarada vence, e a de
 * menor `position` continua sendo o destino de todo funil que não declara
 * nenhuma — que é toda instalação de hoje. Criar `is_entry_pipeline` ou uma
 * flag de primeira etapa seria um segundo lugar para uma verdade que já existe,
 * e é daí que a divergência nasce.
 *
 * ⚠️ ESTE CABEÇALHO DIZIA "nenhum campo novo", E DEIXOU DE SER VERDADE na
 * migration 0262, que criou `crm_pipelines.is_client_pipeline` — o funil de quem
 * JÁ é cliente. A regra acima não foi afrouxada, foi aplicada: `is_entry_pipeline`
 * foi recusado porque `is_default` já era a MESMA verdade com outro nome; "onde
 * entra quem já é cliente" não tem verdade equivalente no schema, e a alternativa
 * (deduzir pelo nome do funil, ou por uma chave em `settings` sem constraint
 * possível) é pior nos dois eixos. O que continua valendo sem exceção é a frase
 * seguinte.
 *
 * Isto vale para o produto inteiro, não para uma organização: uma clínica, uma
 * imobiliária e um infoprodutor montam funis diferentes, e nenhum nome de funil
 * aparece neste arquivo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { marcaDaOrigem, origemDeCampanhaDaConversa } from "@/lib/campanhas/origem-do-lead";
import { entradaDoInboxDeclarada } from "@/lib/leads/entrada-do-inbox";

import { logger } from "@/lib/logger";
import { conversaAbreNegocio } from "@/lib/channels/negocio-da-conversa";
import { desmarcarConversaIniciadaPeloCelular } from "@/lib/channels/conversa-iniciada-pelo-celular";
import { ORIGEM_DO_WHATSAPP, ORIGEM_DO_WHATSAPP_OPERADOR } from "@/lib/channels/origem-do-negocio";

import { lerRegrasDeCliente } from "@/lib/contacts/regras-de-cliente";
import { ehContatoInterno, lerTagsInternas } from "@/lib/contacts/tags-internas";
import { ehContatoDaEquipe, lerTagsDaEquipe } from "@/lib/contacts/tags-da-equipe";
import { campanhaDeProspeccaoDaConversa, recusaSemInteresseRecente } from "@/lib/lgpd/sem-interesse";
import {
  ehIdentificadorTecnico,
  rotuloDoContato,
  SEM_NOME,
} from "@/lib/contacts/rotulo-do-contato";

import { decidirPelaVenda, lerVendaAnterior } from "./cliente-pela-venda";
import { reabrirPerdidoRecente } from "./reabrir-perdido";
import { emitLeadActivity } from "./activity-emitter";
import { removerProvaMetaLeadSubmitted } from "./prova-meta-lead-submitted";
import { metadadosDaAtribuicao, type AtribuicaoDeAnuncio } from "./atribuicao-de-anuncio";

/**
 * O rótulo que aparece no card do funil quando o lead nasceu de um clique em
 * anúncio — pedido explícito do produto: "Meta_ads"/"Google_ads" visível,
 * não escondido atrás de hover. `crm_leads.tags` já é o mecanismo que o
 * Kanban usa para isso (`canonicalTag` em `lib/kanban/card-state.ts`, ponto
 * ao lado do título quando a tag está em `crm_pipelines.settings.canonical_tags`) —
 * reaproveitado aqui, não reinventado.
 */
const ROTULO_DE_ANUNCIO: Record<string, string> = {
  meta_ads: "Meta_ads",
  google_ads: "Google_ads",
  // #924: a origem de site/landing page. Sem esta linha o contato fica com
  // `source = "site"` e o CARD nasce sem rótulo nenhum — o dado sobrevive no
  // contato, que é justamente onde ninguém olha.
  site: "Site",
};

/**
 * De onde a conversa veio, para os dois pontos que precisam de um rotulo
 * legivel: o titulo de fallback do card (quando nao ha nome cadastrado) e o
 * `source` gravado em `crm_leads` (quando nao ha atribuicao de anuncio).
 *
 * Default preserva o comportamento de sempre (WhatsApp, unico canal ate a
 * chamada de voz existir) -- os chamadores atuais nao precisam informar isto.
 */
export interface OrigemDoNascimento {
  /** Nome do canal para o fallback do titulo ("Novo contato pelo X"). */
  rotulo: string;
  /** Valor de `crm_leads.source` quando nao ha atribuicao de anuncio. */
  source: string;
  /** Texto curto do "porque" na atividade da timeline. */
  motivo: string;
}

// Um texto só para a origem padrão: o mesmo objeto que a ingestão usa quando
// a conversa é de WhatsApp (`lib/channels/origem-do-negocio.ts`).
const ORIGEM_PADRAO: OrigemDoNascimento = ORIGEM_DO_WHATSAPP;

/**
 * Por que um lead NÃO nasceu. Cada motivo é registrado — silêncio não distingue
 * "não devia nascer" de "falhou ao nascer", e a segunda é a que custa caro.
 */
export type MotivoSemLead =
  | "ja_existe" // o contato já tem lead aberto: um por demanda, não um por mensagem
  // #4670: a CONEXÃO por onde a conversa entrou está com "conversas novas criam
  // negócio" desligada. Não é recusa da pessoa nem falha: a conversa, o contato,
  // o Inbox e a IA seguem iguais — só o card não nasce.
  | "conexao_nao_cria_negocio"
  // #6462: a conexão está em `quando_responder` e quem falou primeiro foi o
  // OPERADOR pelo celular. A conversa e o contato seguem; o card nasce quando o
  // contato responder, pelo caminho normal de entrada.
  | "aguardando_resposta_do_contato"
  | "contato_bloqueado" // pediu para sair; criar oportunidade seria desrespeito registrado
  | "contato_pessoal" // marcado como pessoal (spec 21): não é oportunidade, nunca nasce
  | "contato_interno" // #2353: equipe/sócio/família/fornecedor — tag interna, não é negócio
  | "contato_da_equipe" // #3534: equipe que CONTINUA sendo atendida — não é captação
  | "sem_interesse_na_prospeccao" // D3: acabou de dizer "não tenho interesse" na conversa da prospecção
  | "sem_funil_de_entrada" // a organização não tem funil padrão — falha de configuração, visível
  | "sem_etapa" // o funil existe e não tem etapa utilizável
  | "pos_venda" // #3644: comprou dentro da janela de pós-venda — a conversa não é demanda
  // #4076: o negócio PERDIDO recente voltou a aberto — a conversa é a MESMA
  // demanda, não uma nova. Não é "nenhum card": `leadId` vem preenchido.
  | "reaberto"
  | "erro"; // qualquer falha de escrita — e, desde a #4670, falha ao LER a conexão

export type NascimentoDoLead =
  | { criado: true; leadId: string; pipelineId: string; stageId: string }
  /**
   * `leadId` só vem em `motivo: "reaberto"` (#4076): o card existia e voltou a
   * estar aberto. Quem chama NÃO deve tratá-lo como criação — o `lead.created`
   * não é emitido, porque nada nasceu.
   */
  | { criado: false; motivo: MotivoSemLead; detalhe?: string; leadId?: string };

export interface DadosDoNascimento {
  organizationId: string;
  contactId: string;
  /** conversa que originou — vai ao vínculo e ao registro. */
  conversationId: string;
  /** O ingest de mensagem entrega a linha persistida; voz continua sem este ID. */
  messageId?: string | null;
  /** nome do contato, para o título do card. */
  nomeDoContato: string | null;
  /** Rotulo/source/motivo do canal de origem -- default preserva o WhatsApp. */
  origem?: OrigemDoNascimento;
  /** Clique provado desta mensagem; só afeta o card NOVO, nunca o primeiro toque. */
  atribuicaoDaMensagem?: AtribuicaoDeAnuncio;
  /**
   * O número (conexão) por onde a conversa chegou — o funil de entrada pode ser
   * escolhido por número (migration 9430). Ausente, o nascimento lê o da
   * própria conversa; sem nenhum dos dois, vale o funil padrão.
   */
  channelSessionId?: string | null;
}

/**
 * O FUNIL DE ENTRADA DO NÚMERO (migration 9430).
 *
 * `channel_sessions.entry_pipeline_id` diz onde nasce a conversa nova daquele
 * número — o número de atacado põe gente no funil de atacado. Nulo é o
 * comportamento de antes: o funil padrão da organização.
 *
 * A FK é composta com a organização (o banco recusa funil ou etapa de outra
 * empresa, e etapa de outro funil), mas arquivar o funil ou a etapa, ou virar
 * a etapa de ganho/perda, não passa por ela. Por isso a leitura confere de novo: o funil
 * tem de ser DESTA organização e não arquivado; a etapa, DESTE funil, aberta e
 * não de ganho/perda. Etapa que não serve cai na etapa de entrada do próprio
 * funil (`etapaDeEntrada`); funil que não serve devolve `null`, e quem chama
 * segue para o funil padrão — errar o funil é visível e corrigível, não nascer
 * é a pessoa sumir.
 *
 * ⚠️ O CAMINHO COMUM PAGA UMA CONSULTA, E SÓ QUANDO O CARD VAI NASCER. Quem
 * chama já saiu no passo 2 se havia negócio aberto; esta leitura acontece uma
 * vez por card novo, não por mensagem.
 */
export async function funilDoNumero(
  db: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
): Promise<{ pipelineId: string; stageId: string } | null> {
  const { data: numero } = await db
    .from("channel_sessions")
    .select("entry_pipeline_id, entry_stage_id")
    .eq("organization_id", organizationId)
    .eq("id", channelSessionId)
    .maybeSingle();
  const pipelineId = (numero as { entry_pipeline_id?: string | null } | null)?.entry_pipeline_id ?? null;
  if (!pipelineId) return null;

  const { data: funil } = await db
    .from("crm_pipelines")
    .select("id, settings")
    .eq("organization_id", organizationId)
    .eq("id", pipelineId)
    .eq("is_archived", false)
    .maybeSingle();
  if (!funil) {
    logger.warn("[nascimento-do-lead] funil de entrada do número não vale mais; usando o padrão", {
      organizationId,
      channel_session_id: channelSessionId,
      entry_pipeline_id: pipelineId,
    });
    return null;
  }

  const etapaEscolhida = (numero as { entry_stage_id?: string | null } | null)?.entry_stage_id ?? null;
  if (etapaEscolhida) {
    const { data: etapa } = await db
      .from("crm_stages")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("pipeline_id", pipelineId)
      .eq("id", etapaEscolhida)
      .eq("is_archived", false)
      .eq("is_won", false)
      .eq("is_lost", false)
      .maybeSingle();
    if (etapa?.id) return { pipelineId, stageId: etapa.id as string };
    logger.warn("[nascimento-do-lead] etapa de entrada do número não vale mais; usando a do funil", {
      organizationId,
      channel_session_id: channelSessionId,
      entry_stage_id: etapaEscolhida,
    });
  }

  const stageId = await etapaDeEntrada(db, organizationId, pipelineId, (funil as { settings?: unknown }).settings);
  return stageId ? { pipelineId, stageId } : null;
}

/** O número da conversa, quando quem chama não o trouxe. Falha de leitura = nenhum. */
async function numeroDaConversa(
  db: SupabaseClient,
  organizationId: string,
  conversationId: string,
): Promise<string | null> {
  const { data } = await db
    .from("conversations")
    .select("channel_session_id")
    .eq("organization_id", organizationId)
    .eq("id", conversationId)
    .maybeSingle();
  return (data as { channel_session_id?: string | null } | null)?.channel_session_id ?? null;
}

/**
 * A PRIMEIRA etapa de um funil — a de menor `position`, que é o que a ordem do
 * funil já diz. Etapas de ganho/perda ficam de fora: um lead não nasce fechado,
 * e um funil mal ordenado não pode fazer alguém entrar como "Perdido".
 *
 * Extraída porque os DOIS destinos possíveis (entrada e clientes) precisam da
 * mesma regra. Duplicá-la faria o funil de clientes divergir no primeiro
 * conserto — e divergir em silêncio, porque o card apareceria, só que no lugar
 * errado.
 */
async function primeiraEtapa(
  db: SupabaseClient,
  organizationId: string,
  pipelineId: string,
): Promise<string | null> {
  const { data: etapa } = await db
    .from("crm_stages")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("pipeline_id", pipelineId)
    .eq("is_archived", false)
    .eq("is_won", false)
    .eq("is_lost", false)
    .order("position", { ascending: true })
    .limit(1)
    .maybeSingle();

  return (etapa?.id as string | undefined) ?? null;
}

/**
 * A etapa de entrada DECLARADA nas configurações do funil (issue #3011, fatia 1).
 *
 * O valor bruto é jsonb, escrito por fora do zod que o PATCH usa — script,
 * seed, API antiga —, então a leitura é delegada a
 * `lib/leads/entrada-do-inbox.ts`, que a faz pela MESMA régua da gravação e é a
 * mesma que a TELA usa para abrir o seletor no valor escolhido. Uma leitura só:
 * duas divergiriam. Um `stage_id` que não passa lá não vira etapa nenhuma: quem
 * chama cai na primeira do funil, que é o comportamento de antes desta fatia.
 *
 * ⚠️ IDENTIFICADOR COM FORMA NÃO É ETAPA QUE EXISTE. O `safeParse` só diz que o
 * valor *parece* um uuid. Que ele seja etapa DESTE funil, desta organização e
 * aberta é conferido contra o banco em `etapaDeEntrada` — sem isso, uma
 * configuração apontando para o funil do vizinho, para uma etapa arquivada ou
 * para "Perdido" faria o card nascer no lugar errado, ou não nascer: é a falha
 * que este arquivo inteiro existe para impedir.
 */
export function stageDeEntradaDeclarado(settings: unknown): string | null {
  const lido = entradaDoInboxDeclarada(settings);
  // Só o `true` explícito liga — a régua de `settings.crm.cliente_pela_agenda`.
  return lido.ativa ? lido.stage_id : null;
}

/**
 * ONDE o lead nasce dentro de um funil: a etapa declarada nas configurações
 * dele, ou a primeira etapa aberta.
 *
 * A declarada vale **só se for uma etapa utilizável DESTE funil**: a consulta
 * repete os quatro filtros de `primeiraEtapa` (organização, funil, não
 * arquivada, não ganho, não perdido), e é ela que fecha a distância entre "o
 * valor que está gravado" e "o que o banco aceita". Falha de leitura, valor
 * ausente ou etapa inexistente caem na primeira etapa — a mesma escolha
 * silenciosa de `funilDeEntrada`: errar a etapa é visível e corrigível, não
 * nascer é a pessoa sumir.
 *
 * ⚠️ O CAMINHO COMUM NÃO PAGA CONSULTA A MAIS. A config só é consultada quando
 * a chave está ligada e há um identificador: sem configuração (o estado de toda
 * instalação hoje) a segunda ida ao banco não acontece.
 */
async function etapaDeEntrada(
  db: SupabaseClient,
  organizationId: string,
  pipelineId: string,
  settings: unknown,
): Promise<string | null> {
  const declarada = stageDeEntradaDeclarado(settings);
  if (declarada) {
    const { data: etapa } = await db
      .from("crm_stages")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("pipeline_id", pipelineId)
      .eq("id", declarada)
      .eq("is_archived", false)
      .eq("is_won", false)
      .eq("is_lost", false)
      .maybeSingle();
    if (etapa?.id) return etapa.id as string;
    // A etapa declarada NÃO VALE MAIS: arquivada, apagada, de outro funil, ou
    // fechada como ganho/perdido. O card entra na primeira etapa, como antes
    // deste ajuste — a decisão é a certa (errar a etapa é visível, não nascer é
    // a pessoa sumir), mas ela não pode ser SILENCIOSA: o log fica para quem
    // opera e a tela do funil mostra a escolha como indisponível, com o aviso
    // de que as conversas estão caindo na primeira etapa.
    logger.warn("[nascimento-do-lead] etapa de entrada do Inbox não vale mais", {
      organizationId,
      pipelineId,
      stage_id_declarado: declarada,
    });
  }
  return primeiraEtapa(db, organizationId, pipelineId);
}

/**
 * O funil de entrada da organização e a etapa onde o lead nasce.
 *
 * Exportada porque a decisão "onde entra" precisa ser inspecionável por quem
 * configura (spec 17 §7, invariante 6): uma tela que queira dizer "novos
 * contatos entram em X, etapa Y" pergunta aqui, em vez de reimplementar a regra
 * e divergir dela.
 */
export async function funilDeEntrada(
  db: SupabaseClient,
  organizationId: string,
  /**
   * Quem JÁ é cliente não entra pelo funil de captação.
   *
   * O destino é declarado por `crm_pipelines.is_client_pipeline`, irmão
   * exclusivo de `is_default` — nenhum NOME de funil aparece aqui, que é a
   * mesma regra do cabeçalho deste arquivo. E só vale quando o chamador diz que
   * a pessoa é cliente: quem passa `true` é `garantirLeadDaConversa`, com a
   * regra da agenda (`settings.crm.cliente_pela_agenda`, migration 0262) OU a
   * da venda (`settings.crm.cliente_pela_venda`, #3644) ligada. Este arquivo não
   * lê chave nenhuma — são duas regras, e quem sabe qual delas vale é quem tem
   * o contato na mão.
   *
   * ⚠️ TODA FALHA CAI NO FUNIL DE ENTRADA, e isso é o desenho, não descuido.
   * Sem funil de clientes marcado (o estado de toda instalação nova), ou com um
   * marcado que não tem etapa utilizável, o lead nasce onde nascia antes. A
   * classificação pode errar o funil; ela não pode impedir o lead de nascer —
   * errar o funil é visível e corrigível, não nascer é a pessoa sumir, que é a
   * doença que este arquivo inteiro existe para curar.
   */
  ehCliente = false,
): Promise<{ pipelineId: string; stageId: string } | { erro: MotivoSemLead }> {
  if (ehCliente) {
    const { data: funilDeClientes } = await db
      .from("crm_pipelines")
      .select("id, settings")
      .eq("organization_id", organizationId)
      .eq("is_client_pipeline", true)
      .eq("is_archived", false)
      .maybeSingle();

    if (funilDeClientes) {
      const stageId = await etapaDeEntrada(
        db,
        organizationId,
        funilDeClientes.id as string,
        (funilDeClientes as { settings?: unknown }).settings,
      );
      if (stageId) return { pipelineId: funilDeClientes.id as string, stageId };
    }
  }

  const { data: funil } = await db
    .from("crm_pipelines")
    .select("id, settings")
    .eq("organization_id", organizationId)
    .eq("is_default", true)
    .eq("is_archived", false)
    .maybeSingle();

  if (!funil) return { erro: "sem_funil_de_entrada" };

  const stageId = await etapaDeEntrada(
    db,
    organizationId,
    funil.id as string,
    (funil as { settings?: unknown }).settings,
  );
  if (!stageId) return { erro: "sem_etapa" };
  return { pipelineId: funil.id as string, stageId };
}

/**
 * O destino quando a CAMPANHA declara o funil.
 *
 * Etapa declarada vale como está. Sem etapa, cai na primeira do funil — a mesma
 * régua de `funilDeEntrada`, e pelo mesmo motivo: um card não nasce fechado.
 *
 * O funil da campanha pode ter sido arquivado depois de ela ser criada; nesse
 * caso não há etapa viável e o card não nasce ali. Devolver `sem_etapa` é
 * melhor que cair calado no funil do número, porque a campanha DISSE onde
 * queria — e o silêncio faria os cards dela aparecerem noutro lugar.
 */
async function destinoDaCampanha(
  db: SupabaseClient,
  organizationId: string,
  pipelineId: string,
  stageId: string | null,
): Promise<{ pipelineId: string; stageId: string } | { erro: MotivoSemLead }> {
  if (stageId) return { pipelineId, stageId };
  const { data: etapa } = await db
    .from("crm_stages")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("pipeline_id", pipelineId)
    .eq("is_archived", false)
    .eq("is_won", false)
    .eq("is_lost", false)
    .order("position", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!etapa) return { erro: "sem_etapa" };
  return { pipelineId, stageId: (etapa as { id: string }).id };
}

/**
 * Garante que a conversa tenha um lead. Idempotente por contato: chamar de novo
 * não cria um segundo card.
 *
 * **Um lead por DEMANDA, não por mensagem.** Enquanto houver lead aberto para o
 * contato, novas mensagens alimentam o que já existe. Quando ele fecha (ganho ou
 * perdido) e a pessoa volta a escrever, nasce outro — que é o comportamento
 * certo: é uma demanda nova.
 *
 * ⚠️ UMA EXCEÇÃO, e ela é opt-in (#4076): o perdido de MINUTOS atrás. O autor da
 * issue mediu 5 de 7 perdas virando card vazio em até 85 minutos, quase sempre
 * por uma mensagem de despedida — a demanda não morreu, a conversa é a mesma.
 * Com `settings.reabrir_perdido_dias` ligado no funil, o card PERDIDO dentro da
 * janela volta a `aberto` (mesmo `id`, histórico intacto) em vez de nascer
 * outro. Desligado — o padrão de todo funil de hoje —, nada muda aqui.
 */
export async function garantirLeadDaConversa(
  db: SupabaseClient,
  dados: DadosDoNascimento,
): Promise<NascimentoDoLead> {
  const { organizationId, contactId, conversationId } = dados;
  let origem = dados.origem ?? ORIGEM_PADRAO;

  // 1 · quem pediu para sair não vira oportunidade. O gate de envio já respeita
  // o opt-out; abrir um card para essa pessoa seria a mesma desatenção num
  // lugar onde ninguém olharia. Pessoal (spec 21) recusa igual: não é
  // oportunidade, e a recusa aqui é a segunda defesa — cobre o voice-agent,
  // que chama direto (`workers/voice-agent/index.ts`), e qualquer chamador
  // futuro que não passe pela pós-entrada.
  const { data: contato } = await db
    .from("contacts")
    // `first_service_at` viaja no select que JÁ existe: decidir o funil não custa
    // uma consulta a mais no caminho quente da ingestão. É por isso que o fato
    // mora numa coluna de `contacts`, e não é derivado da agenda a cada inbound.
    .select(
      "is_blocked,is_personal,display_name,name,phone_number,source,source_metadata,first_service_at,tags,consent",
    )
    .eq("organization_id", organizationId)
    .eq("id", contactId)
    .maybeSingle();

  if (contato?.is_blocked === true) return { criado: false, motivo: "contato_bloqueado" };
  if ((contato as { is_personal?: boolean } | null)?.is_personal === true)
    return { criado: false, motivo: "contato_pessoal" };

  // 1b · #2353 · contato INTERNO (equipe, sócio, família, fornecedor) não vira
  // card. A tag pode ter sido posta ANTES da primeira mensagem (cadastro ou
  // importação), que é o caso que a issue resolve. A leitura da lista da
  // organização só acontece quando o contato TEM etiqueta: o caminho comum
  // (contato sem tag) não paga consulta a mais no quente. Falha de leitura cai
  // em lista vazia — o card nasce, e o motivo do erro fica no log (fail-open,
  // como o resto do arquivo).
  const tagsDoContato = (contato as { tags?: string[] } | null)?.tags ?? [];
  if (tagsDoContato.length > 0) {
    const tagsInternas = await lerTagsInternas(db, organizationId);
    if (ehContatoInterno(tagsDoContato, tagsInternas))
      return { criado: false, motivo: "contato_interno" };
    // 1c · #3534 · contato da EQUIPE (lista separada: `team_contact_tags`)
    // também não vira card — o sócio que testa o agente não é oportunidade de
    // captação. A DIFERENÇA para o interno é o que acontece depois: aqui a IA
    // atende e a conversa segue o turno normal; lá a IA é vetada. Mesma leitura
    // condicional do bloco acima (só quem tem etiqueta paga a consulta) e o
    // mesmo fail-open: falha de leitura → lista vazia → o card nasce.
    const tagsDaEquipe = await lerTagsDaEquipe(db, organizationId);
    if (ehContatoDaEquipe(tagsDoContato, tagsDaEquipe))
      return { criado: false, motivo: "contato_da_equipe" };
  }

  // 1d · D3 · quem ACABOU de dizer "não tenho interesse" NA PROSPECÇÃO não ganha card
  // novo na mesma conversa. Sem isto, a mensagem que gravou a recusa (ou o "ok,
  // obrigado" que vem depois) faria nascer — ou reabrir, pelo passo 3c — o negócio que
  // a recusa acabou de encerrar. A trava vale só na janela da despedida
  // (`JANELA_SEM_CARD_DEPOIS_DA_RECUSA_MS`): a conversa do WhatsApp é a mesma para
  // sempre e o `prospecting_campaign_id` não sai dela, e uma trava sem prazo deixaria
  // sem card quem volta semanas depois para comprar. A conversa só é lida quando a
  // recusa é recente: o caminho comum não paga consulta a mais.
  if (recusaSemInteresseRecente((contato as { consent?: unknown } | null)?.consent, Date.now())) {
    const { data: conversa } = await db
      .from("conversations")
      .select("metadata")
      .eq("organization_id", organizationId)
      .eq("id", conversationId)
      .maybeSingle();
    if (campanhaDeProspeccaoDaConversa((conversa as { metadata?: unknown } | null)?.metadata))
      return { criado: false, motivo: "sem_interesse_na_prospeccao" };
  }

  // 2 · já existe demanda aberta?
  const { data: existente } = await db
    .from("crm_leads")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("contact_id", contactId)
    .eq("status", "open")
    .limit(1)
    .maybeSingle();

  if (existente) return { criado: false, motivo: "ja_existe" };

  // 2b · #4670 · A CONEXÃO decide se a conversa nova abre negócio.
  //
  // Vem logo depois do "já existe" e ANTES de tudo que decide destino (funil,
  // etapa, reabertura de perdido): se este número não abre negócio, nada abaixo
  // tem o que decidir. Vem depois do "já existe" porque o card que já existe é
  // um fato do contato — desligar a chave num número não fecha nem esconde o que
  // já nasceu ali, e o passo 2 responde antes com o motivo dele.
  //
  // A chave é POR CONEXÃO, e a conexão sai da conversa (`channel_session_id`).
  // Isso é o que faz este ponto único cobrir os quatro chamadores sem editá-los:
  // pós-entrada, mensagem do celular, ligação do voice-agent e conversa aberta
  // pelo CRM passam todos por aqui.
  //
  // ⚠️ FALHA DE LEITURA NÃO CRIA O CARD NESTA MENSAGEM. É a única recusa
  // `fail-closed` deste arquivo, e o motivo é o custo assimétrico: o card que a
  // chave mandou não criar não se desfaz sozinho (alguém teria de perceber e
  // apagar à mão), enquanto não criar agora se desfaz na próxima mensagem — o
  // nascimento já é idempotente por contato, pelo advisory lock da RPC do passo
  // 4. O erro fica no motivo, não no silêncio.
  //
  // Conversa ausente NÃO é falha de leitura (ver `conversaAbreNegocio`): o
  // voice-agent passa o id da linha da CHAMADA neste campo, e recusar ali faria
  // toda ligação de número novo parar de abrir demanda.
  //
  // #6462: a MESMA leitura traz a opção da porta do celular e a marca de que a
  // conversa começou pelo operador. Quem fala pelo aparelho chega aqui com a
  // origem `whatsapp_operador`; os demais caminhos são a porta de entrada.
  const porta = origem.source === ORIGEM_DO_WHATSAPP_OPERADOR.source ? "celular" : "entrada";
  const decisaoDaConexao = await conversaAbreNegocio(db, organizationId, conversationId, { porta });
  if ("erro" in decisaoDaConexao) {
    logger.warn("[nascimento-do-lead] não foi possível ler a conexão — o card NÃO nasce nesta mensagem", {
      organization_id: organizationId,
      contact_id: contactId,
      conversation_id: conversationId,
      error: decisaoDaConexao.erro,
    });
    return { criado: false, motivo: "erro", detalhe: `conexão: ${decisaoDaConexao.erro}` };
  }
  if (decisaoDaConexao.colunaAusente) {
    // Instalação que subiu o código sem rodar a migration: a chave não existe, e
    // ausência não é "desligado" — é o comportamento de sempre.
    logger.warn("[nascimento-do-lead] coluna da chave da conexão ausente — migration pendente?", {
      organization_id: organizationId,
      conversation_id: conversationId,
    });
  }
  if (!decisaoDaConexao.cria) {
    if (decisaoDaConexao.aguardandoResposta) {
      // #6462: `quando_responder` adia a fala do operador pelo celular. O card
      // nasce na resposta do contato, pelo caminho normal de entrada.
      logger.info("[nascimento-do-lead] a fala do celular aguarda a resposta do contato", {
        organization_id: organizationId,
        contact_id: contactId,
        conversation_id: conversationId,
      });
      return { criado: false, motivo: "aguardando_resposta_do_contato" };
    }
    // Registrado como as outras recusas: o log diz qual conexão recusou, para
    // quem procura "por que este contato não está no funil" achar a resposta
    // sem abrir o banco.
    logger.info("[nascimento-do-lead] a conexão não cria negócio para conversa nova", {
      organization_id: organizationId,
      contact_id: contactId,
      conversation_id: conversationId,
    });
    return { criado: false, motivo: "conexao_nao_cria_negocio" };
  }
  if (decisaoDaConexao.iniciadaPeloCelular) {
    // A conversa começou pelo operador e o card só está nascendo agora, na
    // resposta do contato: a origem diz isso em vez de fingir que a pessoa
    // chegou sozinha (#6462).
    origem = ORIGEM_DO_WHATSAPP_OPERADOR;
  }

  // 3 · onde entra
  //
  // Cliente que volta a escrever não é captação: ele tem histórico, e o funil de
  // entrada existe para medir quem é novo. Duas coisas fazem alguém ser cliente:
  //
  //   a) `first_service_at` (a COLUNA, carimbada pelo agendamento), e só com a
  //      regra `settings.crm.cliente_pela_agenda` ligada (migration 0262).
  //      Desligada, a coluna fica congelada no que era quando a regra estava
  //      ligada, e rotear por ela seria decidir o funil com um fato vencido.
  //   b) TER COMPRADO — negócio `won` e nenhum aberto (o aberto já saiu no passo
  //      2) —, com `settings.crm.cliente_pela_venda` ligada (#3644). É o caso que
  //      faltava: quem comprou sem nunca agendar nada tem a coluna nula e caía no
  //      funil de captação, como lead frio.
  //
  // Nunca a tag `cliente`: ela é removível à mão e pelo PATCH de contatos, e
  // âncora removível faria alguém voltar a ser lead por descuido de quem editou
  // etiquetas.
  //
  // ⚠️ AS TRÊS CHAVES DE `settings.crm` SÃO LIDAS DE UMA VEZ. Uma consulta por
  // chave seriam três `select` na mesma linha de `organizations`, no caminho
  // quente da ingestão. E a leitura da VENDA só acontece com a chave ligada.
  // A leitura das regras, porém, roda em todo nascimento de card, com a opção
  // desligada também: antes, o contato sem `first_service_at` não lia
  // `organizations` aqui; agora lê uma vez. É uma consulta por card que nasce
  // (o passo 2 já saiu quando há demanda aberta), não por mensagem.
  const regras = await lerRegrasDeCliente(db, organizationId);
  const venda = regras.pelaVenda ? await lerVendaAnterior(db, organizationId, contactId) : null;
  const pelaVenda = decidirPelaVenda({
    pelaVenda: regras.pelaVenda,
    posVendaDias: regras.posVendaDias,
    venda,
  });

  // 3b · pós-venda: quem comprou ontem e escreve hoje não abre demanda nova — é
  // o "chegou certinho?". Sem isso, a janela de `pos_venda_dias` prometeria na
  // tela o que o nascimento ignoraria. Só vale COM a chave ligada (o `decidir`
  // já devolve `posVenda: false` desligada).
  if (pelaVenda.posVenda) {
    logger.info("[nascimento-do-lead] pós-venda: a conversa não abre negócio", {
      organization_id: organizationId,
      contact_id: contactId,
      conversation_id: conversationId,
      venda_anterior_id: venda?.leadId,
      dias_desde_a_venda: pelaVenda.diasDesdeAVenda,
      pos_venda_dias: regras.posVendaDias,
    });
    return { criado: false, motivo: "pos_venda", detalhe: pelaVenda.motivo ?? undefined };
  }

  const ehCliente = (contato?.first_service_at != null && regras.pelaAgenda) || pelaVenda.cliente;
  // A CAMPANHA ganha do padrão quando declara funil (migration 0378): é a
  // escolha mais específica, e quem montou a campanha sabe onde quer medir o
  // resultado dela. Campanha sem funil declarado, ou conversa que não nasceu de
  // campanha, seguem a regra da 0262 sem diferença nenhuma.
  //
  // O NÚMERO vem logo abaixo da campanha (migration 9430): quem escreve para o
  // número de atacado entra no funil de atacado. Ele NÃO passa na frente do
  // funil de clientes — quem já é cliente segue a regra da 0262 —, e número
  // sem escolha (ou com escolha que não serve mais) cai no funil padrão.
  const origemDaCampanha = await origemDeCampanhaDaConversa(db, organizationId, conversationId);
  const numero =
    origemDaCampanha?.pipelineId || ehCliente
      ? null
      : (dados.channelSessionId ?? (await numeroDaConversa(db, organizationId, conversationId)));
  const doNumero = numero ? await funilDoNumero(db, organizationId, numero) : null;
  const destino = origemDaCampanha?.pipelineId
    ? await destinoDaCampanha(
        db,
        organizationId,
        origemDaCampanha.pipelineId,
        origemDaCampanha.stageId,
      )
    : (doNumero ?? (await funilDeEntrada(db, organizationId, ehCliente)));
  if ("erro" in destino) return { criado: false, motivo: destino.erro };

  // 3c · #4076 · o perdido de MINUTOS atrás não vira card vazio.
  //
  // Vem DEPOIS do pós-venda (3b) de propósito: aquela recusa é "a conversa não
  // abre negócio nenhum", e reabrir um card ali criaria justamente o card que a
  // regra de pós-venda acabou de recusar. Vem antes do insert (4), porque a
  // decisão é entre reabrir e criar — e é aqui que o histórico comercial fica
  // no card certo.
  //
  // `null` é "siga como hoje": opção desligada, nenhum perdido, perdido fora da
  // janela, etapa de volta indisponível ou falha de leitura. O card novo é o
  // desfecho seguro; não criar nada faria a pessoa sumir.
  const reaberto = await reabrirPerdidoRecente(db, {
    organizationId,
    contactId,
    conversationId,
    pipelineId: destino.pipelineId,
    stageIdDeEntrada: destino.stageId,
  });
  if (reaberto) {
    // #6462: o card que a marca do celular esperava é este, que voltou a
    // `aberto`. Sem tirar a marca aqui, a próxima demanda da conversa nasceria
    // como do operador.
    if (decisaoDaConexao.iniciadaPeloCelular) {
      await desmarcarConversaIniciadaPeloCelular(db, organizationId, conversationId);
    }
    logger.info("[nascimento-do-lead] negócio perdido reaberto — a conversa é a mesma demanda", {
      organization_id: organizationId,
      contact_id: contactId,
      conversation_id: conversationId,
      lead_id: reaberto.leadId,
      pipeline_id: destino.pipelineId,
      stage_id: reaberto.stageId,
      perdido_em: reaberto.perdidoEm,
      janela_dias: reaberto.dias,
    });
    return {
      criado: false,
      motivo: "reaberto",
      detalhe: `janela de ${reaberto.dias} dias`,
      leadId: reaberto.leadId,
    };
  }

  // 4 · o card.
  //
  // O nome vem do CADASTRO, não do payload — e a correção é do próprio passo 1.
  // A versão anterior usava `notifyNameOf(p)` cru, então um contato conhecido
  // que mandasse uma mensagem sem nome no pacote (acontece em 2 de cada
  // 271 inbounds, e em TODO ack) abria um card chamado "Novo contato pelo
  // WhatsApp" — para alguém que o CRM conhece pelo nome.
  //
  // ⚠️ E o comentário que estava aqui MENTIA: dizia que "o chamador garante" que
  // o nome não é identificador técnico. O chamador (a ingestão do canal) passava
  // o payload cru, sem guarda nenhuma. Typecheck e testes passavam com a
  // afirmação falsa gravada no código. Quem garante agora é `rotuloDoContato` —
  // a MESMA função que as telas usam, para que o título do card e o nome no
  // inbox não possam divergir.
  //
  // O payload entra só como reforço: o upsert do contato roda ANTES deste ponto,
  // então o cadastro já incorporou o `pushName` desta mensagem.
  const doCadastro = rotuloDoContato(contato);
  const doPayload = (dados.nomeDoContato ?? "").trim();
  const titulo =
    doCadastro !== SEM_NOME
      ? doCadastro
      : doPayload !== "" && !ehIdentificadorTecnico(doPayload)
        ? doPayload
        : // "Sem nome" serve para uma linha de lista; um card de kanban precisa
          // dizer de onde veio, senão o quadro vira uma coluna de anônimos iguais.
          `Novo contato pelo ${origem.rotulo}`;

  // De onde veio: o contato já carrega a atribuição de anúncio (gravada no
  // primeiro toque, por `fn_estampar_atribuicao_de_anuncio` — ver
  // `lib/leads/atribuicao-de-anuncio.ts`). O lead COPIA em vez de referenciar
  // (DIRC-D): a origem que importa é a de QUANDO O NEGÓCIO NASCEU, e o
  // contato pode ganhar conversas/leads futuros por outros canais sem que
  // isso reescreva a origem deste.
  const sourceDeOrigem = dados.atribuicaoDaMensagem?.plataforma ?? contato?.source;
  const metadataDeOrigem = dados.atribuicaoDaMensagem
    ? metadadosDaAtribuicao(dados.atribuicaoDaMensagem)
    : (contato?.source_metadata ?? {});
  const rotuloDeAnuncio = sourceDeOrigem ? ROTULO_DE_ANUNCIO[sourceDeOrigem] : undefined;

  // A origem da CAMPANHA vence a do anúncio: esta conversa nasceu porque NÓS
  // falamos com a pessoa. O anúncio que a trouxe meses atrás continua no
  // contato; o lead copia o que é verdade sobre o próprio nascimento.
  const marca = origemDaCampanha ? marcaDaOrigem(origemDaCampanha) : null;

  // ⚠️ PELA RPC, E NÃO POR INSERT DIRETO — a checagem do passo 2 não basta.
  //
  // Entre aquele `select` e este insert não havia nada, e duas mensagens que
  // chegam juntas passam as duas pela checagem antes de qualquer insert
  // concluir. Medido em produção: um contato mandou três mensagens seguidas
  // ("oi", "tudo bem?", "queria marcar") e nasceram TRÊS cards, os três às
  // 17:07, no mesmo funil e na mesma etapa.
  //
  // `fn_nascer_lead_da_conversa` serializa por (organização, contato) com
  // advisory lock e devolve NULL quando já existe um aberto. O passo 2 fica
  // onde está: ele evita a ida ao banco no caso comum, que é a mensagem número
  // dez de uma conversa que já tem card.
  const { data: novoId, error } = await db.rpc(
    dados.messageId ? "fn_nascer_lead_da_mensagem" : "fn_nascer_lead_da_conversa",
    {
      p_org: organizationId,
      p_contact: contactId,
      p_pipeline: destino.pipelineId,
      p_stage: destino.stageId,
      p_title: titulo,
      // A campanha ganha: quem montou a lista sabe de onde o card veio. Sem ela,
      // vale a regra do upstream — anúncio mantém a origem do contato, e o resto
      // usa `origem.source`.
      p_source: marca ? marca.source : rotuloDeAnuncio ? sourceDeOrigem : origem.source,
      p_source_metadata: removerProvaMetaLeadSubmitted(
        marca ? marca.source_metadata : rotuloDeAnuncio ? metadataDeOrigem : {},
      ),
      // O ponto ao lado do título só acende se a organização cadastrar este
      // rótulo em `crm_pipelines.settings.canonical_tags` (Configurações do
      // funil) — a tag sempre entra; o destaque visual é opt-in do operador.
      p_tags: rotuloDeAnuncio ? [rotuloDeAnuncio] : [],
      ...(dados.messageId ? { p_message: dados.messageId, p_conversation: conversationId } : {}),
    } as never,
  );

  if (error) {
    return { criado: false, motivo: "erro", detalhe: error.message.slice(0, 120) };
  }
  // NULL não é falha: é a segunda mensagem encontrando o card que a primeira
  // criou. Mesmo desfecho do passo 2, e o mesmo motivo.
  if (!novoId) {
    return { criado: false, motivo: "ja_existe" };
  }
  const lead = { id: novoId as string };
  // #6462: a marca da conversa iniciada pelo celular já serviu — este card é o
  // que ela esperava. Sai agora, para a próxima demanda da mesma conversa nascer
  // com a origem de quem chegar.
  if (decisaoDaConexao.iniciadaPeloCelular) {
    await desmarcarConversaIniciadaPeloCelular(db, organizationId, conversationId);
  }

  // 5 · o registro, pelo EMISSOR CANÔNICO — não por insert cru.
  //
  // `emitLeadActivity` existe porque há vários escritores da timeline e o tipo
  // solto foi como a tela e o banco divergiram antes. Ele também é
  // fire-and-forget por desenho: a timeline não derruba a operação que descreve.
  //
  // Sem esta linha o card aparece no kanban sem que ninguém saiba de onde veio —
  // e "apareceu sozinho" é como se perde a confiança num automatismo
  // (invariante 3 do sistema vivo).
  const registro = await emitLeadActivity(db, {
    organizationId,
    leadId: lead.id as string,
    contactId,
    type: "lead_created",
    // `canal.ingest`, e não o nome da tecnologia: a doutrina de restrição de
    // canal (invariante 1) proíbe feature nomear provider — quem sabe qual é o
    // provider é `lib/channels/`. Aqui o que importa é o QUE originou (a
    // ingestão de uma mensagem de canal), não POR ONDE ela entrou.
    sourceModule: "canal.ingest",
    sourceId: conversationId,
    // `webhook_source` e não um "system" inventado: `actorParaAtividade` já
    // traduz esta variante para `kind: "system"` na timeline, e ela descreve o
    // que de fato aconteceu — a mensagem chegou por webhook, o produto agiu.
    actor: { type: "webhook_source", id: "canal-inbound" },
    // A timeline é o ÚNICO lugar onde quem abre o card descobre por que ele
    // nasceu naquele funil. Sem esta distinção, o cliente antigo aparece num
    // quadro diferente do resto sem explicação nenhuma, e quem vê conclui que
    // alguém arrastou. Com a venda (#3644) o texto diz mais: há quanto tempo foi
    // a compra, em que funil e por quanto — o vendedor sabe que é recompra mesmo
    // quando o card caiu no funil padrão por falta de um funil de clientes.
    reason:
      pelaVenda.cliente && pelaVenda.motivo
        ? pelaVenda.motivo
        : ehCliente
          ? "cliente conhecido voltou a escrever"
          : origem.motivo,
    payload: {
      conversation_id: conversationId,
      cliente: ehCliente,
      // Só com a venda como fundamento: sem ela, o campo seria uma referência
      // falsa para uma "venda anterior" que não é a razão desta classificação.
      ...(pelaVenda.cliente && venda ? { venda_anterior_id: venda.leadId } : {}),
    },
  });
  if (!registro.ok) {
    // O lead existe e é o que importa; a linha da timeline falhou. Devolver erro
    // aqui faria o chamador achar que o card não nasceu — e ele nasceu.
    logger.warn("nascimento-do-lead: atividade não registrada", {
      organization_id: organizationId,
      lead_id: lead.id as string,
      error: registro.error?.slice(0, 120),
    });
  }

  // O mesmo fato que o cadastro manual já emitia (`createLeadHandler`). Sem
  // esta linha, o card nasce no funil e o gatilho "Lead criado" nunca vê a
  // conversa — o follow-up só existiria para formulário e API. `emit_event`
  // carimba a origem do atendimento quando o payload não traz uma; falha aqui
  // não desfaz o card.
  if (!dados.messageId) {
    const { error: erroEvento } = await db.rpc("emit_event", {
      p_event_type: "lead.created",
      p_entity_kind: "crm_lead",
      p_entity_id: lead.id,
      p_payload: {
        pipeline_id: destino.pipelineId,
        stage_id: destino.stageId,
        conversation_id: conversationId,
      },
      p_metadata: { source: "nascimento-da-conversa" },
      p_organization_id: organizationId,
    });
    if (erroEvento) {
      logger.warn("nascimento-do-lead: evento lead.created não emitido", {
        organization_id: organizationId,
        lead_id: lead.id as string,
        error: erroEvento.message.slice(0, 120),
      });
    }
  }

  return {
    criado: true,
    leadId: lead.id as string,
    pipelineId: destino.pipelineId,
    stageId: destino.stageId,
  };
}
