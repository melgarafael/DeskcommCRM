/**
 * Reportar a venda à plataforma que trouxe o lead.
 *
 * ─── Por que um handler de evento, e não uma chamada em `encerramento.ts` ───
 *
 * `lib/leads/` não muda uma linha por causa deste arquivo, e isso não é
 * elegância: é o invariante 1 da doutrina de restrição de canal. Uma chamada
 * dentro de `encerraDemanda` obrigaria a feature a saber que conversões existem,
 * a lidar com a falha delas no meio do fechamento, e a decidir se uma venda deve
 * ou não ser bloqueada porque a Meta está fora do ar. A resposta a essa última
 * pergunta é óbvia — não deve — e o jeito de garanti-la é o fechamento nem ficar
 * sabendo. Ele já emite o evento; alguém escuta.
 *
 * ─── AS DUAS PORTAS (e por que o `status` do payload é ignorado) ────────────
 *
 * Fechar um negócio tem dois caminhos nesta casa, e um handler plugado só no
 * primeiro perderia a maioria das vendas em silêncio:
 *
 *   1. `encerraDemanda` (botão Ganhar, e a capacidade da IA)  → `lead.won`
 *   2. arrastar o card no kanban (`/leads/[id]/move`)         → `lead.stage_changed`
 *   3. mover em lote (`/leads/bulk`)                          → `lead.stage_changed`
 *
 * Nos dois últimos quem escreve `status` é o trigger do banco, não a rota. E as
 * duas rotas NÃO são iguais no que publicam: `/move` re-seleciona a linha depois
 * do update e manda `status` no payload; o `/bulk` faz `.select("id")` e não
 * manda. Um handler que confiasse em `payload.status === "won"` funcionaria numa
 * porta e falharia calado na outra — o pior modo de falha possível, porque some
 * sem erro e só aparece meses depois como "o Meta não recebe minhas vendas".
 *
 * Por isso o payload é DICA e o banco é VERDADE: o handler re-lê `crm_leads`.
 * A leitura não custa nada a mais — `value_cents`, `currency`, `closed_at` e
 * `contact_id` teriam de vir de lá de qualquer forma.
 *
 * ─── Quando uma linha vai para o livro-razão ────────────────────────────────
 *
 * Só quando HÁ atribuição de anúncio. Um lead orgânico que fecha não é uma
 * conversão que deixou de ser reportada — não havia nada a reportar. Gravar
 * `sem_atribuicao` para cada venda orgânica encheria a tabela e faria a tela,
 * que existe para mostrar pendência, mostrar sobretudo ruído. O veredito ainda
 * é registrado: ele volta no `HandlerResult` e o drain o persiste no `event_log`
 * (invariante 4 — não-aplicação é auditável, não invisível).
 */
import { canalQueReportaConversao } from "@/lib/channels/conversao-pelo-canal";
import type { ChannelConversionInput, ChannelConversionResult } from "@/lib/channels/types";
import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { lerCredencial, type DestinoGoogle } from "@/lib/plataformas-de-anuncio/credenciais";
import { transporteDe, ehPlataformaConhecida } from "@/lib/plataformas-de-anuncio/registry";
import type {
  ConversaoOffline,
  NomeDoEvento,
  ResultadoDeEnvio,
  ApiDeConversaoGoogle,
} from "@/lib/plataformas-de-anuncio/types";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  lerAtribuicao,
  lerAtribuicaoDaVenda,
  haOutraContaGoogle,
  motivoDeContaDaEtapaGoogle,
  type LeituraDeAtribuicao,
} from "./leitura-da-atribuicao";
import { lerValorDaConversa } from "./valor-da-conversa";
import { lerVendaPeloCanal } from "./venda-pelo-canal";
import { ehEventoDeEtapa } from "./regras-google";
import {
  EVENTOS_DE_ETAPA_NO_CANAL,
  ehEventoDeEtapaMeta,
  eventoMetaParaOrigem,
  rotuloDoEventoDaMeta,
  type EventoDaPagina,
} from "./regras-meta";
import {
  MOTIVO_EXIGIDOS_AUSENTES,
  identificadoresQueFaltam,
  rotuloDoIdentificador,
  valoresDosIdentificadores,
  type PlataformaDeConversao,
} from "./identificadores-da-conversao";
import { lerRegistro, registraEnvio } from "./registro-de-envio";
import { listarDestinosVendaGoogle, selecionarDestinoVendaGoogle } from "./destinos-venda-google";

const CONSUMER_KEY = "conversoes.venda";

/**
 * O `leadgen_id` do Instant Form que gerou o negócio, lido do carimbo
 * `source_metadata.meta_lead_ads` (gravado em `lib/leads/lead-ads/entrada.ts`).
 * É a MESMA origem de `ad_platform`/`ad_source_id` que `lerAtribuicao` lê —
 * sem este carimbo não há id do formulário e o campo sai nulo, nunca vazio
 * falsificado. Somente leads `meta_ads` carregam o bloco; os demais (clique,
 * Google, orgânico) devolvem `null` e o transporte omite o campo.
 */
function metaLeadIdDoNegocio(sourceMetadata: unknown): string | null {
  if (sourceMetadata == null || typeof sourceMetadata !== "object") return null;
  const bloco = (sourceMetadata as Record<string, unknown>).meta_lead_ads;
  if (bloco == null || typeof bloco !== "object") return null;
  const id = (bloco as Record<string, unknown>).leadgen_id;
  return typeof id === "string" && id.trim() !== "" ? id : null;
}

/** Backoff do transitório. O drain reagenda sem contar tentativa. */
const ESPERA_PADRAO_MS = 5 * 60 * 1000;

const ok = (status: HandlerResult["status"], detail?: string): HandlerResult => ({
  consumer_key: CONSUMER_KEY,
  status,
  detail,
});

/**
 * O evento de ETAPA que acompanha o envio, quando não é a compra. Do Google
 * vem a ação de conversão (`googleActionId`); da Meta, o nome padrão do evento
 * (`eventoMeta`, 0524). Um dos dois — é ele que diz a plataforma da regra.
 */
export interface EventoDeEtapa {
  ocorridoEm: string;
  evento?: NomeDoEvento;
  googleActionId?: string;
  eventoMeta?: string;
  /** Evento opcional desta etapa da Meta apenas para quem veio pela página (#5190). */
  eventoMetaDaPagina?: EventoDaPagina | null;
  destinoGoogle?: DestinoGoogle;
  googleDestinationExplicit?: boolean;
  /**
   * Os identificadores que a regra da etapa ESCOLHEU (#5391), no vocabulário
   * de `identificadores-do-envio.ts`. É a lista que diz o que o payload PODE
   * carregar — a escolha, não a obrigação. Ausente = padrão de hoje.
   */
  identificadores?: readonly string[];
  /**
   * O MÍNIMO da etapa (#5391): o que o evento PRECISA carregar para sair.
   * Vazio/ausente = sem mínimo, que é o comportamento de antes da coluna.
   *
   * NÃO é sinônimo de `identificadores`: a escolha diz o que a etapa manda; o
   * mínimo diz o subconjunto dela que não pode faltar no evento. Um evento pode
   * escolher `em` e não exigir nada — ou escolher vários e exigir só o `ph`.
   */
  identificadoresExigidos?: string[];
}

export async function processarConversao(
  row: EventRow,
  qualificacao?: EventoDeEtapa,
): Promise<HandlerResult> {
  const EVENTO: NomeDoEvento = qualificacao ? (qualificacao.evento ?? "QualifiedLead") : "Purchase";
  if (
    !qualificacao &&
    row.event_type === "ad_conversion.retry_requested" &&
    (ehEventoDeEtapa(row.payload.event_name) ||
      ehEventoDeEtapaMeta(row.payload.event_name) ||
      row.payload.event_name === "LeadSubmitted")
  )
    return ok("skipped", "outro_evento");
  if (!row.entity_id) return ok("skipped", "sem_entidade");

  const admin = createAdminClient();
  const etapaGoogle = qualificacao !== undefined && !qualificacao.eventoMeta;

  // ⚠️ Filtro de organização junto do id: o client é service-role e bypassa RLS.
  const campos = "id, status, value_cents, currency, closed_at, contact_id, source_metadata";
  const { data: lead, error } = await admin
    .from("crm_leads")
    .select(campos)
    .eq("id", row.entity_id)
    .eq("organization_id", row.organization_id)
    .maybeSingle<{
      id: string;
      status: string;
      value_cents: number | null;
      currency: string | null;
      closed_at: string | null;
      contact_id: string | null;
      source_metadata?: unknown;
    }>();

  if (error) {
    // Erro de leitura é transitório por natureza (rede/banco). Marcar `error`
    // aqui queimaria a tentativa de uma venda que ainda pode ser reportada.
    return {
      consumer_key: CONSUMER_KEY,
      status: "retry",
      retry_at: new Date(Date.now() + ESPERA_PADRAO_MS).toISOString(),
      detail: `leitura do lead falhou: ${error.message}`,
    };
  }
  if (!lead) return ok("skipped", "lead_inexistente");

  // O filtro que faz `lead.stage_changed` valer a pena escutar: a grande maioria
  // das mudanças de etapa não é fechamento, e sai por aqui sem tocar no banco de
  // novo nem sujar o livro-razão.
  const registro = await lerRegistro(admin, row.organization_id, lead.id, EVENTO);
  if (!qualificacao && lead.status !== "won" && !registro?.remote_request_id)
    return ok("skipped", "nao_e_ganho");
  if (registro?.status === "sent") {
    return ok("skipped", "ja_enviada");
  }

  const leitura: LeituraDeAtribuicao =
    registro?.remote_request_id && ehPlataformaConhecida(registro.platform)
      ? {
          temAtribuicao: true,
          atribuicao: { plataforma: registro.platform, cliqueDeOrigem: "", telefone: null },
        }
      : !qualificacao
        ? await lerAtribuicaoDaVenda(admin, row.organization_id, lead.contact_id, lead)
        : await lerAtribuicao(
            admin,
            row.organization_id,
            lead.contact_id,
            etapaGoogle ? lead : undefined,
          );
  const origemGoogleAlterada =
    registro?.platform === "google_ads" &&
    Boolean(registro.google_customer_id) &&
    leitura.temAtribuicao &&
    leitura.atribuicao.plataforma !== "google_ads";
  if (!leitura.temAtribuicao || origemGoogleAlterada) {
    const motivo = leitura.temAtribuicao ? "origem_google_do_negocio_ausente" : leitura.motivo;
    if (motivo === "origem_google_do_negocio_ausente")
      await registraEnvio(admin, {
        organizationId: row.organization_id,
        leadId: lead.id,
        plataforma: "google_ads",
        evento: EVENTO,
        eventoId: `${lead.id}:${EVENTO}`,
        status: "skipped",
        motivo,
        valorCentavos: registro?.value_cents,
        moeda: registro?.currency,
      });
    return ok("skipped", motivo);
  }

  const {
    plataforma,
    cliqueDeOrigem,
    telefone,
    identidadeDoNavegador,
    dadosDoContato,
    identificadoresGoogle,
    contaGoogleDoClique,
    googleDoContatoLegado,
  } = leitura.atribuicao;
  const vendaGoogle = !qualificacao && plataforma === "google_ads";
  // A regra de etapa é de UMA plataforma: o lead que veio da outra não é dela.
  // Sai sem linha no livro-razão — não há pendência, havia nada a reportar.
  if (qualificacao && !qualificacao.eventoMeta && plataforma !== "google_ads")
    return ok("skipped", "qualificacao_sem_origem_google");
  if (qualificacao?.eventoMeta && plataforma !== "meta_ads")
    return ok("skipped", "etapa_sem_origem_meta");

  // Nome efetivo do evento de etapa da Meta (#5190): calculado UMA vez depois
  // de a origem ser conhecida. Com retrato gravado, vale o retrato; sem retrato,
  // escolhe `eventoMetaDaPagina` apenas para quem veio pela página (`cliqueDeOrigem === ""`).
  let eventoMetaEfetivo = qualificacao?.eventoMeta
    ? (registro?.meta_event_name ??
      eventoMetaParaOrigem(
        {
          metaEvent: qualificacao.eventoMeta,
          metaEventDaPagina: qualificacao.eventoMetaDaPagina ?? null,
        },
        plataforma === "meta_ads" && cliqueDeOrigem === "",
      ))
    : undefined;

  /** O valor que a compra leva — `null` quando sai sem valor (0436). */
  let valorDaVenda: number | null =
    lead.value_cents !== null && lead.value_cents > 0 ? lead.value_cents : null;
  let moedaDaVenda: string | null = lead.currency;
  /** De onde veio o valor (ou por que faltou), quando ele foi lido da conversa. */
  let detalheDoValor: string | null = null;
  // Credenciais são substituíveis; a identidade do envio não. Protocolos
  // antigos sem retrato continuam no destino global, sem inferir pela regra.
  let destinoGoogle = registro?.google_customer_id
    ? {
        customerId: registro.google_customer_id,
        loginCustomerId: registro.google_login_customer_id ?? null,
      }
    : qualificacao?.destinoGoogle;
  let apiGoogle: ApiDeConversaoGoogle | undefined = registro?.google_api ?? undefined;
  let destinoExplicito =
    registro?.google_destination_explicit ?? qualificacao?.googleDestinationExplicit ?? false;
  let acaoDoGoogle = registro?.google_action_id ?? qualificacao?.googleActionId;
  let ocorridoEmVenda =
    registro?.event_occurred_at ?? lead.closed_at ?? row.created_at ?? new Date().toISOString();
  let destinoVendaValidado = Boolean(registro?.google_customer_id);

  const registra = (
    status: "sent" | "skipped" | "error",
    motivo: string | null,
    detalhe?: string,
    protocolo?: string | null,
    solicitadoEm?: string | null,
  ) =>
    registraEnvio(admin, {
      organizationId: row.organization_id,
      leadId: lead.id,
      plataforma,
      evento: EVENTO,
      status,
      motivo,
      eventoId: `${lead.id}:${EVENTO}`,
      valorCentavos: qualificacao
        ? null
        : registro?.remote_request_id
          ? registro.value_cents
          : valorDaVenda,
      ...(qualificacao || (vendaGoogle && destinoVendaValidado)
        ? {
            ocorridoEm: qualificacao
              ? (registro?.event_occurred_at ?? qualificacao.ocorridoEm)
              : ocorridoEmVenda,
            googleActionId: acaoDoGoogle,
            // Etapa da Meta: o evento efetivo (o retrato, ou o que a regra manda para esta
            // origem). Venda e etapa do Google: o retrato, se houver — a coluna é anulável.
            metaEventName: eventoMetaEfetivo ?? registro?.meta_event_name ?? undefined,
            ...(!registro?.remote_request_id && destinoGoogle
              ? {
                  googleCustomerId: destinoGoogle.customerId,
                  googleLoginCustomerId: destinoGoogle.loginCustomerId,
                  googleApi: apiGoogle,
                  googleDestinationExplicit: destinoExplicito,
                }
              : {}),
          }
        : {}),
      moeda: registro?.remote_request_id ? registro.currency : moedaDaVenda,
      detalhe: detalhe ?? detalheDoValor,
      protocolo,
      solicitadoEm,
    });

  // ─── O MÍNIMO DA ETAPA (#5391) fica DEPOIS da montagem da conversão: a
  // conferência pergunta ao transporte o que ele vai de fato mandar, e para
  // isso precisa do mesmo objeto (`ConversaoOffline`) e da credencial já
  // resolvida que ele recebe no envio. Ver o bloco antes do `transporte.enviar`.


  if (vendaGoogle && !registro?.remote_request_id) {
    const destinos = await listarDestinosVendaGoogle(admin, row.organization_id);
    if (googleDoContatoLegado && destinos.length > 0) {
      await registra("skipped", "origem_google_do_negocio_ausente");
      return ok("skipped", "origem_google_do_negocio_ausente");
    }
    const conta = registro?.google_customer_id ?? contaGoogleDoClique;
    const configurado = destinos.find((destino) => destino.googleCustomerId === conta);
    if (
      (configurado && !configurado.enabled) ||
      (registro?.google_destination_explicit && !configurado)
    ) {
      await registra("skipped", "destino_google_venda_pausado");
      return ok("skipped", "destino_google_venda_pausado");
    }
    // O retrato de uma tentativa anterior vence a configuração atual.
    if (!registro?.google_customer_id) {
      const selecionado = selecionarDestinoVendaGoogle(destinos, contaGoogleDoClique);
      if (selecionado) {
        if (
          row.event_type !== "ad_conversion.retry_requested" &&
          Date.parse(ocorridoEmVenda) < Date.parse(selecionado.configuredAt)
        ) {
          await registra("skipped", "anterior_a_configuracao");
          return ok("skipped", "anterior_a_configuracao");
        }
        destinoGoogle = {
          customerId: selecionado.googleCustomerId,
          loginCustomerId: selecionado.googleLoginCustomerId,
        };
        acaoDoGoogle = selecionado.googleActionId;
        destinoExplicito = true;
      }
    }
  }

  const transporte = transporteDe(plataforma);
  if (!transporte) {
    // Plataforma do vocabulário declarada sem transporte no registro — o
    // desfecho CERTO, não um bug (invariante 4 da restrição de canal). Hoje
    // nenhuma cai aqui: `meta_ads` e `google_ads` têm transporte.
    await registra("skipped", "plataforma_sem_transporte");
    return ok("skipped", "plataforma_sem_transporte");
  }

  // `Purchase` exige valor E moeda na Meta. `crm_leads.value_cents` é
  // nullable e nada obriga a preenchê-lo no fechamento (baseline.sql:1452), então
  // esta é a pendência MAIS COMUM — e a razão de a tela existir. Mandar `0` para
  // "resolver" seria aceito e ensinaria ao otimizador que a venda não vale nada.
  //
  // No Google a organização escolhe (0436, `google_purchase_value_mode`): a
  // compra pode sair SEM valor — nunca com zero —, e o Google a conta como uma
  // conversão sem receita. Por isso a decisão do Google espera a credencial.
  //
  // Na Meta, antes de desistir, a conversa: quem opera pediu a venda sem passo
  // humano, então o valor DITO na conversa vale como valor da venda. Só o dito —
  // `valor-da-conversa.ts` recusa o que não consegue mostrar escrito, e aí a
  // pendência `sem_valor` segue, agora com o motivo no Histórico.
  //
  // Mas só DEPOIS de saber que a venda tem para onde ir — a conexão direta
  // ligada, ou o canal da conversa com a chave ligada. Ler antes gastava uma
  // chamada de IA e 80 mensagens em toda venda sem valor de contato atribuído à
  // Meta, inclusive na instalação que nunca conectou a Meta (o padrão), e fazia
  // a chave do canal, desligada, deixar de valer "nem as conversas são lidas".
  // Por isso a decisão da Meta sem valor também espera a credencial.
  const valorPodeVirDaConversa =
    !qualificacao &&
    !registro?.remote_request_id &&
    valorDaVenda === null &&
    plataforma === "meta_ads";
  let semValor = !qualificacao && !registro?.remote_request_id && valorDaVenda === null;
  const lerOValorNaConversa = async () => {
    const lido = await lerValorDaConversa(
      admin,
      row.organization_id,
      lead.contact_id,
      lead.currency ?? "BRL",
    );
    if (lido.ok) {
      valorDaVenda = lido.valorCentavos;
      moedaDaVenda = lido.moeda;
      // O produto fica no Histórico (banco da organização) e NÃO vai para a
      // Meta: é texto livre do modelo, ao lado do telefone em hash — numa
      // clínica, é dado de saúde.
      detalheDoValor = lido.produto
        ? `Valor lido da conversa (${lido.produto}): "${lido.trecho}"`
        : `Valor lido da conversa: "${lido.trecho}"`;
    } else {
      detalheDoValor = lido.motivo;
    }
    semValor = valorDaVenda === null;
  };
  if (semValor && plataforma !== "google_ads" && !valorPodeVirDaConversa) {
    await registra("skipped", "sem_valor");
    return ok("skipped", "sem_valor");
  }

  const credencial = await lerCredencial(admin, row.organization_id, plataforma, {
    exigirAcaoDeVenda: !qualificacao && !acaoDoGoogle,
    ...((etapaGoogle || vendaGoogle) && destinoGoogle ? { destinoGoogle } : {}),
  });
  if (!credencial.ok) {
    if (credencial.motivo === "leitura_indisponivel")
      throw new Error("Leitura da conexão indisponível.");

    // ─── SEM CONEXÃO DIRETA: O CANAL DA CONVERSA ────────────────────────────
    //
    // Quando a conversa do cliente passa por um canal intermediado que já tem
    // a ponte com o conjunto de dados da Meta (configurada na tela do
    // provedor), é o canal quem guardou o vínculo com o clique — e a venda pode
    // ir por ele, sem token nem dataset no CRM. Até aqui essa venda virava a
    // pendência `sem_conexao`, que ninguém resolvia porque não havia o que
    // preencher do lado do CRM.
    //
    // Só quando NÃO há conexão direta. Quem já configurou a Meta direta segue
    // exatamente como antes — inclusive com ela desligada ou incompleta, que é
    // decisão de quem opera e que o canal não atropela. Um caminho por venda:
    // mandar pelos dois contaria a mesma compra duas vezes se os ids de
    // deduplicação não casassem do outro lado.
    //
    // Protocolo pendente (`remote_request_id`) é do transporte direto, e só ele
    // sabe consultá-lo: fica fora. Sem valor no negócio, a conversa só é lida
    // depois que a chave está ligada E o canal existe — antes, não há destino.
    //
    // O evento de ETAPA da Meta (0524) vai pelo mesmo caminho e com o mesmo
    // retrato do transporte direto: o nome padrão da Meta, o instante da
    // entrada na etapa e nenhum valor. Sem isto, quem só tem o canal via toda
    // etapa virar `sem_conexao` — uma conexão direta que ali nunca vai existir.
    const eventoNoCanal = eventoParaOCanal(qualificacao, eventoMetaEfetivo);
    if (
      credencial.motivo === "sem_conexao" &&
      plataforma === "meta_ads" &&
      eventoNoCanal !== null &&
      !registro?.remote_request_id &&
      (qualificacao !== undefined || valorDaVenda !== null || valorPodeVirDaConversa)
    ) {
      // A chave vem ANTES de tudo (doc 76): desligada — o padrão —, nem as
      // conversas são lidas, e nada sai para o provedor.
      let canal = null;
      try {
        if (await lerVendaPeloCanal(admin, row.organization_id))
          canal = await canalQueReportaConversao(admin, row.organization_id, lead.contact_id);
      } catch (err) {
        // Instabilidade na leitura não pode virar a pendência `sem_conexao`
        // de uma venda que tem caminho: espera e tenta de novo.
        return {
          consumer_key: CONSUMER_KEY,
          status: "retry",
          retry_at: new Date(Date.now() + ESPERA_PADRAO_MS).toISOString(),
          detail: `leitura do canal falhou: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      if (canal && valorPodeVirDaConversa) await lerOValorNaConversa();
      if (canal && (qualificacao !== undefined || valorDaVenda !== null)) {
        const pelo = await canal.reportar({
          event: eventoNoCanal,
          eventId: `${lead.id}:${EVENTO}`,
          occurredAt: new Date(
            qualificacao
              ? (registro?.event_occurred_at ?? qualificacao.ocorridoEm)
              : (lead.closed_at ?? row.created_at ?? Date.now()),
          ),
          phone: telefone,
          valueCents: qualificacao ? null : valorDaVenda,
          currency: moedaDaVenda ?? "BRL",
        });
        return desfecho(doCanal(pelo), false);
      }
    }

    // ─── EVENTO DE ETAPA FORA DO VOCABULÁRIO DO CANAL (#2457) ──────────────
    //
    // `eventoNoCanal` é null quando o nome escolhido para a etapa não está em
    // `EVENTOS_DE_ETAPA_NO_CANAL`. Foi o caso de `QualifiedLead` e `ViewContent`
    // até 27/10/2026, quando o canal passou a repassá-los; hoje a lista do
    // canal cobre a da tela, e este ramo vale para um retrato gravado com um
    // nome que o canal não conhece (versão futura da tela, dado antigo). Sem
    // conexão direta não há CAMINHO nenhum para ele, e gravar `sem_conexao`
    // mandava a pessoa preencher um token que esta instalação só-com-canal
    // nunca vai ter.
    //
    // A decisão é PENDER COM MOTIVO VISÍVEL, não inventar um caminho: mandar
    // `QualifiedLead` renomeado como `LeadSubmitted` contaria à Meta um
    // acontecimento que não aconteceu, e o vocabulário do canal é contrato do
    // provedor, não lista nossa. O motivo novo diz o que fazer — escolher um
    // evento que o canal repassa, ou configurar a conexão direta.
    //
    // Vale mesmo com a chave do canal desligada: ligá-la não resolve, o nome
    // continua fora da lista. E só para etapa da Meta: sem `eventoMeta` não é
    // etapa desta plataforma e a pendência segue `sem_conexao` de sempre.
    const foraDoVocabularioDoCanal =
      credencial.motivo === "sem_conexao" &&
      plataforma === "meta_ads" &&
      Boolean(qualificacao?.eventoMeta) &&
      eventoNoCanal === null;
    const motivoDaPendencia = foraDoVocabularioDoCanal
      ? EVENTO_FORA_DO_CANAL
      : semValor
        ? "sem_valor"
        : credencial.motivo;
    await registra(
      "skipped",
      motivoDaPendencia,
      foraDoVocabularioDoCanal ? eventoForaDoCanal(eventoMetaEfetivo ?? "") : undefined,
    );
    return ok("skipped", motivoDaPendencia);
  }

  if (valorPodeVirDaConversa) await lerOValorNaConversa();
  if ((etapaGoogle || vendaGoogle) && credencial.credencial.google) {
    const google = credencial.credencial.google;
    if (apiGoogle) google.api = apiGoogle;
    else apiGoogle = google.api ?? "google_ads";
    destinoGoogle = { customerId: google.customerId, loginCustomerId: google.loginCustomerId };
    acaoDoGoogle ??= google.conversionActionId;
  }
  // O modo de valor é do Google (0436). A Meta exige valor na compra sempre —
  // agora que a decisão dela também passa por aqui, a plataforma é explícita.
  const modoDeValor =
    plataforma === "google_ads"
      ? (credencial.credencial.google?.modoDeValorDaVenda ?? "obrigatorio")
      : "obrigatorio";
  if (semValor && modoDeValor === "obrigatorio") {
    await registra("skipped", "sem_valor");
    return ok("skipped", "sem_valor");
  }
  if (!qualificacao && modoDeValor === "nunca") valorDaVenda = null;

  if (plataforma === "google_ads") {
    if (registro?.remote_request_id) {
      // O Data Manager confere a conta e a ação do protocolo. Nunca reenviar em seu lugar.
      if (!transporte.consultar) throw new Error("Consulta do protocolo do Google indisponível.");
    } else {
      if (
        googleDoContatoLegado &&
        (await haOutraContaGoogle(
          admin,
          row.organization_id,
          credencial.credencial.google!.customerId,
        ))
      ) {
        await registra("skipped", "origem_google_do_negocio_ausente");
        return ok("skipped", "origem_google_do_negocio_ausente");
      }
      const motivo = await motivoDeContaDaEtapaGoogle(
        admin,
        row.organization_id,
        contaGoogleDoClique,
        credencial.credencial.google?.customerId,
        destinoExplicito,
      );
      if (motivo) {
        await registra("skipped", motivo);
        return ok("skipped", motivo);
      }
      if (vendaGoogle) destinoVendaValidado = true;
    }
  }

  if (acaoDoGoogle && credencial.credencial.google) {
    credencial.credencial.google.conversionActionId = acaoDoGoogle;
  }
  if (
    (qualificacao && !registro?.event_occurred_at) ||
    (plataforma === "google_ads" &&
      (!registro?.event_occurred_at ||
        !registro?.google_action_id ||
        !registro?.google_customer_id ||
        !registro?.google_api) &&
      !registro?.remote_request_id)
  ) {
    await registra("skipped", "nova_tentativa_agendada");
    // O primeiro snapshot vence também quando dois movimentos concorrem.
    const salvo = await lerRegistro(admin, row.organization_id, lead.id, EVENTO);
    if (salvo?.status === "sent") return ok("skipped", "ja_enviada");
    if (salvo?.remote_request_id) {
      // Outra execução já fez o POST. A próxima rodada relê a credencial e
      // consulta o protocolo original, sem sobrescrever seu valor ou destino.
      return {
        consumer_key: CONSUMER_KEY,
        status: "retry",
        retry_at: new Date(Date.now() + ESPERA_PADRAO_MS).toISOString(),
        detail: "Protocolo recebido por outra execução. Consulta agendada.",
      };
    }
    if (qualificacao?.eventoMeta) {
      if (!salvo?.event_occurred_at || !salvo.meta_event_name)
        throw new Error("Snapshot do evento de etapa ausente.");
      // A escolha e o mínimo da etapa (#5391) que o consumidor passou seguem:
      // o retrato só repõe o evento e a hora.
      qualificacao = {
        ...qualificacao,
        ocorridoEm: salvo.event_occurred_at,
        eventoMeta: salvo.meta_event_name,
      };
      eventoMetaEfetivo = salvo.meta_event_name;
    } else {
      if (!salvo?.event_occurred_at || !salvo.google_action_id)
        throw new Error("Snapshot da qualificação ausente.");
      if (qualificacao)
        qualificacao = {
          ...qualificacao,
          ocorridoEm: salvo.event_occurred_at,
          googleActionId: salvo.google_action_id,
        };
      else ocorridoEmVenda = salvo.event_occurred_at;
      acaoDoGoogle = salvo.google_action_id;
      if (credencial.credencial.google)
        credencial.credencial.google.conversionActionId = salvo.google_action_id;
      if (
        credencial.credencial.google &&
        (!salvo.google_customer_id ||
          !salvo.google_api ||
          salvo.google_destination_explicit == null)
      )
        throw new Error("Destino da qualificação não persistido antes do envio.");
      if (salvo.google_customer_id && salvo.google_api && credencial.credencial.google) {
        destinoGoogle = {
          customerId: salvo.google_customer_id,
          loginCustomerId: salvo.google_login_customer_id ?? null,
        };
        apiGoogle = salvo.google_api;
        destinoExplicito = salvo.google_destination_explicit === true;
        Object.assign(credencial.credencial.google, destinoGoogle, { api: apiGoogle });
        credencial.credencial.datasetId = destinoGoogle.customerId;
        // Uma execução concorrente pode ter gravado primeiro outro retrato.
        const motivo = await motivoDeContaDaEtapaGoogle(
          admin,
          row.organization_id,
          contaGoogleDoClique,
          destinoGoogle.customerId,
          destinoExplicito,
        );
        if (motivo) {
          await registra("skipped", motivo);
          return ok("skipped", motivo);
        }
      }
    }
  }

  const conversao: ConversaoOffline = {
    organizationId: row.organization_id,
    leadId: lead.id,
    evento: EVENTO,
    eventoId: `${lead.id}:${EVENTO}`,
    // `closed_at` é escrito pelo trigger junto com o `status`, então em won ele
    // existe. O fallback é para a linha antiga de um banco que fechou por outro
    // caminho — e cair em `created_at` do evento é melhor que em `now()`, que
    // fingiria que a venda é de hoje.
    ocorridoEm: new Date(
      qualificacao
        ? (registro?.event_occurred_at ?? qualificacao.ocorridoEm)
        : (ocorridoEmVenda ?? Date.now()),
    ),
    cliqueDeOrigem,
    identidadeDoNavegador,
    dadosDoContato,
    identificadoresGoogle,
    // O lead_id EM CLARO do Instant Form (a Meta exige o `leadgen_id` da
    // entrega em `user_data.lead_id`); só caminho `meta_ads`, em claro.
    metaLeadId: metaLeadIdDoNegocio(lead.source_metadata),
    identificadores: qualificacao?.identificadores,
    telefone,
    // A coluna tem `DEFAULT 'BRL'` e um CHECK de ISO-4217; o fallback só cobre a
    // linha que teve a moeda apagada à mão.
    moeda: moedaDaVenda ?? "BRL",
    valorCentavos: qualificacao ? null : valorDaVenda,
    // O nome no fio do evento de etapa da Meta: o retrato, e só na falta dele o
    // evento efetivo da regra — mudar a regra depois não rebatiza uma conversão já registrada.
    eventoNaPlataforma: qualificacao?.eventoMeta ? (eventoMetaEfetivo ?? null) : null,
  };

  // ─── O MÍNIMO DA ETAPA (#5391) ─────────────────────────────────────────────
  //
  // A regra da etapa pode dizer o que o evento PRECISA levar para sair. Sem
  // esta trava, o evento saía como `sent` carregando só o telefone: a Meta
  // recebia, não casava o contato e o livro-razão mostrava sucesso — o defeito
  // que a issue aponta. `[]` (o padrão da coluna) não barra nada.
  //
  // Quais identificadores o evento leva NÃO é decidido aqui (CR da #5391): a
  // resposta vem de `transporte.identificadoresNoEvento`, que lê a MESMA
  // montagem do payload (`user_data` na Meta, `userIdentifiers` no Google).
  // Enquanto esta lista morava aqui, ela repetia `ph`/`fbc`/`fbp` à mão e
  // dizia "presente" para um dado que o transporte ainda não manda — um e-mail
  // torto contaria como mínimo cumprido e o evento sairia sem ele. Com a
  // fonte no transporte, o campo que ele passar a mandar (ou deixar de mandar)
  // muda a conferência no mesmo commit; o que ele não manda continua
  // respondendo "ausente", e a etapa que exige esse dado pula COM MOTIVO em
  // vez de marcar enviado.
  const exigidos = qualificacao?.identificadoresExigidos ?? [];
  if (exigidos.length > 0) {
    const vocabulario: PlataformaDeConversao = plataforma === "google_ads" ? "google" : "meta";
    const conhecidos = valoresDosIdentificadores(vocabulario);
    const disponiveis = transporte
      .identificadoresNoEvento(credencial.credencial, conversao)
      .filter((campo) => conhecidos.includes(campo));
    const faltando = identificadoresQueFaltam(exigidos, disponiveis);
    if (faltando.length > 0) {
      const detalhe = `Falta no evento: ${faltando
        .map((valor) => rotuloDoIdentificador(vocabulario, valor))
        .join(", ")}.`;
      await registra("skipped", MOTIVO_EXIGIDOS_AUSENTES, detalhe);
      return ok("skipped", MOTIVO_EXIGIDOS_AUSENTES);
    }
  }

  // Protocolo já recebido: consultar é a única operação permitida até concluir.
  const resultado =
    registro?.remote_request_id && transporte.consultar
      ? await transporte.consultar(credencial.credencial, registro.remote_request_id)
      : await transporte.enviar(credencial.credencial, conversao);

  return desfecho(resultado, Boolean(credencial.credencial.testEventCode));

  /**
   * O desfecho de UM envio, venha ele do transporte direto ou do canal — o
   * mesmo livro-razão e a mesma espera, para as duas vias não divergirem.
   */
  async function desfecho(
    resultado: ResultadoDeEnvio,
    modoDeTeste: boolean,
  ): Promise<HandlerResult> {
    if (resultado.tipo === "processando") {
      const solicitadoEm =
        registro?.remote_request_id === resultado.protocolo
          ? (registro.remote_requested_at ?? new Date().toISOString())
          : new Date().toISOString();
      const vencido = Date.now() - new Date(solicitadoEm).getTime() > 24 * 60 * 60 * 1000;
      await registra(
        "skipped",
        vencido ? "processamento_demorado" : "aguardando_processamento",
        resultado.detalhe,
        resultado.protocolo,
        solicitadoEm,
      );
      if (vencido) return ok("skipped", "processamento_demorado");
      return {
        consumer_key: CONSUMER_KEY,
        status: "retry",
        retry_at: new Date(Date.now() + ESPERA_PADRAO_MS).toISOString(),
        detail: resultado.detalhe,
      };
    }

    if (resultado.tipo === "ok") {
      if (modoDeTeste) {
        await registra(
          "skipped",
          "evento_de_teste",
          "Evento recebido em modo de teste. Desative o teste antes de reportar a venda real.",
        );
        return ok("skipped", "evento_de_teste");
      }
      await registra("sent", null, resultado.detalhe);
      return ok("ok", `conversão reportada (${plataforma})`);
    }

    if (resultado.tipo === "transitorio") {
      if (
        registro?.remote_requested_at &&
        Date.now() - new Date(registro.remote_requested_at).getTime() > 24 * 60 * 60 * 1000
      ) {
        await registra("skipped", "processamento_demorado", resultado.detalhe);
        return ok("skipped", "processamento_demorado");
      }
      await registra("skipped", "nova_tentativa_agendada", resultado.detalhe);
      // Transitório visível na mesma tela das pendências.
      return {
        consumer_key: CONSUMER_KEY,
        status: "retry",
        retry_at: new Date(Date.now() + (resultado.tentarEmMs ?? ESPERA_PADRAO_MS)).toISOString(),
        detail: resultado.detalhe,
      };
    }

    await registra(
      "error",
      "recusado_pela_plataforma",
      resultado.detalhe,
      resultado.rejeicaoConfirmada ? null : undefined,
    );
    return ok("skipped", "recusado_pela_plataforma");
  }
}

/**
 * O slug do motivo quando o nome da etapa não está em
 * `EVENTOS_DE_ETAPA_NO_CANAL`. Estável, como todos os outros: o banco guarda o
 * slug e `MOTIVO_LEGIVEL` (em `estado-da-conexao.ts`) traduz com o que fazer.
 */
const EVENTO_FORA_DO_CANAL = "evento_fora_do_canal";

/** O detalhe da pendência: o evento escolhido, pelo rótulo da tela e pelo nome da Meta. */
function eventoForaDoCanal(nome: string): string {
  return `Evento escolhido: ${rotuloDoEventoDaMeta(nome)} (${nome}).`;
}

/**
 * O nome que sai pelo canal: a compra, ou o evento padrão da Meta da etapa — o
 * do retrato gravado no primeiro envio e, só na falta dele, o da regra (a mesma
 * precedência do transporte direto). Etapa do Google, ou evento da Meta fora do
 * vocabulário do canal, não tem caminho por ele.
 */
function eventoParaOCanal(
  qualificacao: EventoDeEtapa | undefined,
  eventoMetaEfetivo: string | undefined,
): ChannelConversionInput["event"] | null {
  if (!qualificacao) return "Purchase";
  if (!qualificacao.eventoMeta) return null;
  const nome = eventoMetaEfetivo ?? qualificacao.eventoMeta;
  return EVENTOS_DE_ETAPA_NO_CANAL.find((e) => e === nome) ?? null;
}

/** O desfecho do canal, no vocabulário do transporte — um só caminho de registro. */
function doCanal(r: ChannelConversionResult): ResultadoDeEnvio {
  if (r.outcome === "ok") return { tipo: "ok", detalhe: r.detail };
  if (r.outcome === "retry")
    return { tipo: "transitorio", detalhe: r.detail, tentarEmMs: r.retryInMs };
  return { tipo: "permanente", detalhe: r.detail };
}

async function handle(row: EventRow): Promise<HandlerResult> {
  try {
    return await processarConversao(row);
  } catch {
    return {
      consumer_key: CONSUMER_KEY,
      status: "retry",
      retry_at: new Date(Date.now() + ESPERA_PADRAO_MS).toISOString(),
      detail: "Falha ao ler ou registrar a conversão. Nova tentativa agendada.",
    };
  }
}

export const conversaoDeVendaHandler: EventHandler = {
  key: CONSUMER_KEY,
  naOrgParada: "pula",
  // As duas portas. Ver o cabeçalho: `lead.stage_changed` cobre o arrasto no
  // kanban E o mover em lote, e o `status` do payload não é confiável em nenhum.
  events: ["lead.won", "lead.stage_changed", "ad_conversion.retry_requested"],
  handle,
};
