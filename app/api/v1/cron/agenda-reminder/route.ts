/**
 * O LEMBRETE DO COMPROMISSO — o consumidor que faltava.
 *
 * A migration 0177 declarou que `calendar_appointments.contact_id` é "quem
 * recebe o LEMBRETE", `calendar_event_types` ganhou `reminder_enabled` e
 * `reminder_minutes_before`, a tela oferece os dois — e nada nunca leu
 * `reminder_sent_at`. O comentário de `app/api/v1/agenda/agendamentos/_handler.ts`
 * fala desta rota no futuro do pretérito: "no dia em que o worker de lembrete
 * nascer". Este é o dia.
 *
 * Enquanto ele não existia, ligar o lembrete no tipo de agendamento não fazia
 * nada — e não fazia nada EM SILÊNCIO, que é o caro: quem configurou acreditou
 * que o paciente seria avisado. Coluna sem consumidor é o anti-pattern nº 3 do
 * CLAUDE.md deste repo, e este era um deles.
 *
 * ═══ O QUE ESTA ROTA DECIDE, E POR QUÊ ═══
 *
 * **Lembrete é transacional, não marketing.** Quem recusou receber campanha
 * continua recebendo aviso do próprio compromisso. `consent.marketing.declined_at`
 * NÃO barra: esconder de alguém que o pedido dele está pronto não é respeitar a
 * recusa, é perder a entrega. Bloqueio de contato (`is_blocked`) e ausência de
 * telefone barram, porque aí não há para onde mandar.
 *
 * **E-mail é a segunda porta, nunca a segunda mensagem.** Com `reminder_email_enabled`
 * no tipo (desligado de fábrica), o lembrete que não pode sair por mensagem vai ao
 * e-mail do contato, com o mesmo texto e o mesmo carimbo. Se há número que possa
 * enviar, é por ele que sai, e só por ele. O canal que só fala com quem está com a
 * conversa aberta (`avisaForaDaTela`) também cede ao e-mail: horas depois, a janela
 * provavelmente já foi fechada. Escolhido no tipo, ele vale, como todo canal escolhido.
 *
 * **A janela de envio vale.** Um lembrete que chega às 6h da manhã é o tipo de
 * mensagem que faz o número ser denunciado. Fora da janela do canal a rodada
 * simplesmente não marca `reminder_sent_at`, e a próxima tenta de novo — o
 * adiamento é o silêncio, não uma fila nova.
 *
 * **FORA DA JANELA DE 24 H DO CLIENTE NÃO VIRA "ENVIADO" (issue #2595).** O
 * cron escolhia o primeiro canal WORKING e carimbava antes de enviar — e num
 * canal com hetero-restrição (o canal social do parceiro: `freeformOutsideWindow:
 * false` em `lib/channels/capabilities.ts`, e o comentário do arquivo mede que
 * a API aceita com 200 e a Meta recusa a ENTREGA com 131047) o lembrete de quem
 * reservou dias antes cairia fora da janela de 24 h da última mensagem do
 * contato, seria carimbado como enviado e ninguém veria a recusa. A régua é a
 * mesma de todo o resto do sistema — `estadoDaJanela` sobre
 * `conversations.last_inbound_at`, o insumo que `before-send` e `followup-turn`
 * já usam. O canal que não pode texto livre com a janela fechada NÃO é
 * escolhido e o degrau NÃO carimba. Um remetente explícito ou vinculado não
 * libera outro número; no automático só um elegível permite envio. Sem
 * remetente seguro, o pulo sai registrado (Central de avisos, log do cron +
 * `motivos` da resposta) e a próxima rodada tenta de novo — quando o cliente
 * escrever, a janela abre e o lembrete sai. Para o canal que PODE, ou para o
 * contato dentro da janela, nada muda.
 *
 * **O carimbo é da TENTATIVA, não da entrega.** `sendMessageHandler` marca
 * `failed`/`queued` na própria mensagem e devolve normalmente; o estado da
 * entrega vive lá. Se este carimbo esperasse a entrega, um contato com número
 * permanentemente inválido receberia uma tentativa a cada 5 minutos até a hora
 * do compromisso.
 *
 * **Compromisso que já começou não gera lembrete.** Avisar às 15h de uma
 * retirada das 14h não é lembrete, é ruído — e o carimbo some com a linha da
 * varredura seguinte de qualquer jeito.
 *
 * **Degrau cuja hora já passou ANTES da marcação nunca sai** (issue #2223).
 * Reunião marcada às 18:30 para as 16h do dia seguinte tem a véspera (1440 min)
 * às 16:00 de HOJE — duas horas e meia antes de existir. `estaNaHora` respondia
 * "sim" e a primeira varredura mandava o lembrete um minuto depois de o agente
 * confirmar a reunião. A hora que passou antes da linha existir não é atraso de
 * cron, é a ocasião que nunca houve: quem marca para daqui a 21h30 não tem
 * "vespera" para avisar. `degrausPendentes` descarta esse degrau contra
 * `created_at`; o atraso LEGÍTIMO de cron continua saindo, porque ali a hora
 * venceu DEPOIS de a linha existir — e é a diferença que os dois casos têm.
 *
 * **REMARCAÇÃO REPOSIÇÃO A REGUA (issue #2230).** `created_at` não muda quando a
 * reunião é movida, e uma reunião criada dias antes remarcada para menos de 24h
 * mantinha a véspera "vencida" desde a marcação ORIGINAL: a varredura de
 * minutos depois da remarcação mandava o aviso, com a hora do degrau tendo
 * passado antes da NOVA data existir. A régua deixa de ser "quando a linha
 * nasceu" e passa a ser "quando ESTA data foi marcada" — `starts_at_marked_at`,
 * gravado pelo gatilho `trg_starts_at_marked_at` (migration 0536) a cada
 * remarcação, com fallback em `created_at` para a linha nunca movida. As duas
 * alternativas que a issue levantou foram medidas e recusadas lá: `updated_at`
 * reescreve com o link do Meet e com cada revisão (mataria degrau ARMADO) e
 * `revision_started_at` vira também com status e conversa (confirmar um
 * compromisso já dentro de 24h mataria a véspera armada).
 *
 * **REMARCAÇÃO PARA MAIS LONGE REARMA O DEGRAU DA DATA NOVA (issue #2243).**
 * `reminder_sent_offsets_minutes` responde "quais degraus já saíram", e a
 * resposta não tem data: a véspera que saiu para a reunião ANTIGA continuava
 * suprimida depois que a reunião era movida para a semana seguinte — a data
 * nova ficava sem lembrete nenhum, em silêncio, e a lista seguia "correta".
 * A limpeza mora AQUI, na leitura, e não na escrita da remarcação: sem
 * migration nova, sem mexer na 0536 (#2239), e a regra vira exercitável sem
 * banco. A régua é o ÚLTIMO CARIMBO — `reminder_sent_at`, gravado ANTES do
 * envio (#2226) — e não o instante da remarcação: uma ocasião já disparada tem
 * alvo <= carimbo (o carimbo é da mesma rodada do envio, com `agora >= alvo`),
 * logo `alvo > carimbo` só é verdadeiro para ocasião que ainda não saiu, e o
 * alvo de um degrau carimbado só ultrapassa o carimbo quando o horário andou
 * para além do último envio. Rearmar pelo instante da remarcação reenviaria
 * ocasião já disparada; pelo carimbo não consegue. Duas guardas da triagem
 * (#2249) estreitam o rearme: só linha com `starts_at_marked_at` (remarcada
 * depois da 0536), e só quando o alvo novo fica a meio intervalo do degrau
 * ou mais depois do último envio — ver `degrausPendentes`. `reminder_sent_at` NÃO volta a
 * ser filtro de quem recebe (a 0254 proíbe, e o teste do cron prende): ele só
 * dá o instante de comparação para uma lista que guarda "quais" sem "quando".
 *
 * **O carimbo vai ANTES do envio.** O caso medido mandou o lembrete às
 * 18:35:01 e a MESMA mensagem saiu de novo às 18:40:01 — para o mesmo
 * compromisso, o mesmo degrau. O carimbo não chegava à linha por nenhum dos
 * dois caminhos que existiam: exceção no percurso do envio caía no `catch` que
 * só escrevia DEPOIS de enviar, e o `error` do próprio update era ignorado.
 * Carimbar depois transforma qualquer falha dessas em REENVIO, e reenvio em
 * sequência é o que faz o número ser denunciado — "envio em dobro é pior que
 * não-envio", a mesma régua do cron `recover-stuck-messages`. O carimbo segue
 * sendo da TENTATIVA (a entrega vive na mensagem); só a ordem mudou: agora ele
 * GARANTE o direito de enviar antes de o envio acontecer, e se ele não grava a
 * rodada NÃO envia.
 *
 * ⚠️ **O contato é resolvido DENTRO da organização do compromisso.** É a
 * preocupação literal do handler de agendamentos: "esta linha vira a organização
 * A mandando WhatsApp para o cliente da B". Aqui `organization_id` sai sempre da
 * linha do compromisso e filtra a busca do contato, da conversa e do canal —
 * nunca de parâmetro. O `route.test.ts` ao lado prende isso.
 *
 * ⚠️ **ESTA ROTA NASCE DORMENTE, E ISSO É DE PROPÓSITO.** A migration 0194
 * (`lembrete_nasce_desligado`) pôs `calendar_event_types.reminder_enabled` em
 * `default false` e zerou o histórico, justamente porque não havia disparador —
 * e escreveu por extenso que "ligar lembrete por padrão fica com o dono do
 * produto NO DIA em que o disparador nascer". Este é o disparador; a decisão
 * segue sendo dele, e nada aqui a toma por ele.
 *
 * Medido na main 58dcb811: `reminder_enabled` não aparece no `criarSchema` nem
 * no `alterarSchema` de `app/api/v1/agenda/tipos/route.ts`, não é projetado no
 * GET dessa rota, e não existe em `app/app/settings/tenant/agenda/`. Ou seja:
 * hoje ninguém consegue LIGAR o lembrete pela tela nem pela API. Enquanto isso
 * for verdade, a consulta abaixo devolve zero linhas em toda instalação — a
 * varredura é barata e o envio é nenhum. A superfície de configuração é o outro
 * meio do par, e falta escrevê-la (invariante 6 do Sistema Vivo).
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { ensureConversation } from "@/lib/automation/start-conversation";
import { adiarAteAJanelaAbrir } from "@/lib/automation/janela-do-canal";
import { espacarEnvio } from "@/lib/automation/throttle";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO, normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";
import { ehContatoPessoal } from "@/lib/contacts/contato-pessoal";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { AUTORIDADE_LOCAL } from "@/lib/agenda/autoridade";
import { avisaForaDaTela } from "@/lib/channels/capabilities";
import { aplicarMolde } from "@/lib/agenda/molde";
import {
  resolverRemetenteDoLembrete,
  type CanalDoLembrete,
  type RemetenteDoLembrete,
} from "@/lib/agenda/remetente-do-lembrete";
import {
  lerModeloDoLembrete,
  valoresDoModeloDoLembrete,
  type ModeloDoLembrete,
} from "@/lib/agenda/lembrete-por-modelo";
import { atualizarAvisoDeRemetente, avisarFalhaDoLembretePorEmail } from "@/lib/agenda/aviso-de-remetente";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { marcaDaSaida } from "@/lib/branding/saida";
import {
  enderecoDeEmail,
  enviarEmailDaOrganizacao,
  organizacaoEnviaEmail,
} from "@/lib/email/envio-da-organizacao";
import { buildEmailDoLembrete } from "@/lib/email/templates/lembrete-da-agenda";
import { levaOLinkNoLembrete, moldeDoDegrau } from "@/lib/agenda/lembretes";
import {
  esperaPeloLink,
  estaNaHora,
  linkDaReuniao,
  vencidoNaMarcacao,
  type LinkDaReuniao,
} from "@/lib/agenda/degraus-do-lembrete";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { moduloLigado } from "@/lib/instalacao/modulos";
import {
  OrgNaoOperanteError,
  STATUS_OPERANTE,
  ehOperante,
  statusDaOrgEmbutida,
} from "@/lib/organizacao/operante";

// As réguas moraram aqui até o lembrete do dono nascer; quem as importava
// desta rota continua importando (ver `lib/agenda/degraus-do-lembrete.ts`).
export { estaNaHora, vencidoNaMarcacao };

export const dynamic = "force-dynamic";

/** Teto de compromissos examinados por rodada — a varredura roda a cada 5 min. */
const LIMITE_DA_VARREDURA = 200;

/**
 * Teto de lembretes por e-mail, por organização e por hora. O remetente pode ser o da
 * instalação, compartilhado entre empresas: uma só não pode queimar a reputação de todas.
 */
const LIMITE_DE_EMAILS_POR_HORA = 200;

/** Maior antecedência aceita pela coluna (43200 min = 30 dias). */
const MAIOR_ANTECEDENCIA_MS = 43_200 * 60_000;

interface TipoDoCompromisso {
  reminder_channel_session_id?: string | null;
  /** Modelo aprovado para quando a janela de 24 h do cliente fechou (`lib/agenda/lembrete-por-modelo.ts`). */
  reminder_meta_template_id?: string | null;
  name: string;
  reminder_enabled: boolean;
  /** Sem canal que alcance o contato (ver `paraEmail`): o lembrete vai por e-mail (migration 9800). */
  reminder_email_enabled?: boolean;
  reminder_minutes_before: number;
  reminder_extra_offsets_minutes: number[] | null;
  reminder_template_name: string | null;
  reminder_body: string | null;
  reminder_bodies: Record<string, string> | null;
  /** #5154: degraus (minutos) cujo lembrete sai SEM a linha do link. Vazio = todos levam. */
  reminder_sem_link_offsets_minutes: number[] | null;
  location_details: string | null;
}

interface CompromissoAVencer {
  authority?: string;
  external_connection_id?: string | null;
  /** Módulo `amigo`: o turno da ordem de chegada, lido no Amigo na conferência. */
  amigo_arrival_window?: string;
  conversation_id?: string | null;
  id: string;
  organization_id: string;
  contact_id: string;
  title: string;
  starts_at: string;
  /** Quando a reunião foi MARCADA — a régua do degrau vencido na marcação (#2223). */
  created_at: string | null;
  /**
   * Quando o `starts_at` ATUAL foi gravado — `null` = a linha nunca foi
   * remarcada (#2230). Com ela a régua vira "quando ESTA data foi marcada";
   * sem ela, vale `created_at`.
   */
  starts_at_marked_at: string | null;
  location_details: string | null;
  /** Onde acontece — `google_meet` é o que tem link a esperar (`lib/agenda/degraus-do-lembrete.ts`). */
  location_kind?: string | null;
  service_space_id?: string | null;
  calendar_resources?: { name: string } | { name: string }[] | null;
  meeting_state?: string | null;
  meeting_url?: string | null;
  reminder_sent_offsets_minutes: number[] | null;
  /**
   * `reminder_sent_at` — instante do ÚLTIMO carimbo de envio (#2243): a
   * referência contra a qual um degrau já carimbado volta a ser candidato
   * quando a remarcação leva o horário para além do último envio. Não é
   * filtro de quem recebe — a 0254 proíbe; é só o instante que a lista, que
   * guarda "quais" sem "quando", não tem. `null` = a limpeza fica de fora.
   */
  reminder_sent_at: string | null;
  calendar_event_types: TipoDoCompromisso | TipoDoCompromisso[] | null;
  /** Status da org embutido — quem decide é `ehOperante`, não uma lista de ids. */
  organizations?: { status?: string | null } | Array<{ status?: string | null }> | null;
}

/** O join do PostgREST devolve objeto ou array conforme a cardinalidade inferida. */
function tipoDe(linha: CompromissoAVencer): TipoDoCompromisso | null {
  const t = linha.calendar_event_types;
  if (!t) return null;
  return Array.isArray(t) ? (t[0] ?? null) : t;
}

/**
 * O texto do lembrete.
 *
 * Sem molde, sai a frase abaixo — o quê, quando e onde. Com molde, as
 * variáveis `{{nome}}`, `{{primeiro_nome}}`, `{{titulo}}`, `{{tipo}}`,
 * `{{dia}}`, `{{hora}}`, `{{endereco}}`, `{{quando}}` e `{{link}}` são preenchidas com
 * os mesmos dados; chave desconhecida fica no texto, para quem digitou
 * `{{foo}}` ver o erro em vez de uma mensagem manca.
 *
 * `reminder_body` / `reminder_bodies` do tipo vencem por degrau; senão
 * `reminder_template_name` aponta para um modelo da organização; senão, esta
 * frase.
 */
export function aplicarMoldeDoLembrete(molde: string, pecas: Record<string, string>): string {
  return aplicarMolde(molde, pecas);
}

/**
 * As peças do lembrete — as mesmas para o texto livre e para o modelo aprovado
 * (`lib/agenda/lembrete-por-modelo.ts`), para as duas saídas dizerem o mesmo dia
 * e a mesma hora.
 */
export function pecasDoLembrete(input: {
  nomeDoContato: string | null;
  titulo: string;
  quando: Date;
  timezone: string;
  local: string | null;
  /** O lugar (sala, mesa) do compromisso, quando houver. */
  lugar?: string | null;
  idioma?: Idioma;
  tipoNome?: string | null;
  /** O link da reunião, só quando PRONTO (`linkDaReuniao`). */
  link?: string | null;
  /** Ordem de chegada (módulo `amigo`): o turno no lugar da hora exata, que não existe. */
  horarioLivre?: string;
}): Record<string, string> {
  const idioma = input.idioma ?? IDIOMA_PADRAO;
  const t = (texto: string) => traduzir(texto, idioma);
  const etiqueta = tagDeIdioma(idioma);

  const dia = new Intl.DateTimeFormat(etiqueta, {
    timeZone: input.timezone,
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
  }).format(input.quando);
  const hora =
    input.horarioLivre ??
    new Intl.DateTimeFormat(etiqueta, {
      timeZone: input.timezone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(input.quando);

  const nome = input.nomeDoContato?.trim() ?? "";
  return {
    nome,
    primeiro_nome: nome.split(/\s+/)[0] ?? "",
    titulo: input.titulo,
    tipo: (input.tipoNome ?? input.titulo).trim() || input.titulo,
    dia,
    hora,
    endereco: input.local?.trim() ?? "",
    lugar: input.lugar?.trim() ?? "",
    quando: input.horarioLivre ? `${dia}, ${hora}` : `${dia} ${t("às")} ${hora}`,
    link: input.link?.trim() ?? "",
  };
}

/** As peças para o modelo aprovado: o `{{1}}` nunca sai vazio (a plataforma recusa parâmetro vazio). */
function pecasParaOModelo(input: Parameters<typeof pecasDoLembrete>[0]): Record<string, string> {
  const pecas = pecasDoLembrete(input);
  if (!pecas.primeiro_nome) pecas.primeiro_nome = traduzir("cliente", input.idioma ?? IDIOMA_PADRAO);
  return pecas;
}

export function montarLembrete(input: {
  nomeDoContato: string | null;
  titulo: string;
  quando: Date;
  timezone: string;
  local: string | null;
  /** O lugar (sala, mesa) do compromisso, quando houver. */
  lugar?: string | null;
  /**
   * O idioma da ORGANIZAÇÃO (`organizations.locale`), e não um literal.
   *
   * `tests/unit/i18n-a-data-segue-o-idioma.test.ts` proíbe `"pt-BR"` escrito à
   * mão em formatação de data fora de `lib/i18n/datas.ts` — e o motivo não é
   * estética: uma instalação em espanhol receberia o lembrete com "jueves, 03/09"
   * no meio de uma frase em português, que é a tela meio traduzida que aquele
   * guarda existe para impedir. Aqui vale em dobro, porque isto não é tela: é
   * mensagem que sai para o WhatsApp de um cliente e não dá para desfazer.
   *
   * Opcional com o padrão do produto para a função seguir pura e testável sem
   * banco — o mesmo desenho de `montarPares` em `lib/metrics/atrito.ts`.
   */
  idioma?: Idioma;
  /** Texto próprio do tipo. Vazio/nulo = a frase padrão. */
  molde?: string | null;
  /** Nome do tipo de atendimento, para `{{tipo}}`. Cai no título se faltar. */
  tipoNome?: string | null;
  /**
   * O estado do link da reunião (`linkDaReuniao`). Com link pronto ele SEMPRE
   * vai na mensagem — inclusive com texto próprio que não usou `{{link}}`:
   * quem escreveu o texto antes de o tipo virar Google Meet não pode fazer o
   * cliente receber um lembrete de reunião online sem como entrar nela. Com o
   * link ainda a caminho, a mensagem diz que ele chega pela conversa.
   */
  linkDaReuniao?: LinkDaReuniao | null;
  /**
   * A opção POR DEGRAU da issue #5154: este lembrete leva a linha automática do
   * link? Desligada, a mensagem sai sem a linha do link E sem a frase de que ele
   * chega pela conversa. Um `{{link}}` escrito no próprio texto continua sendo
   * substituído: o interruptor governa o que o sistema ACRESCENTA, não o que a
   * pessoa escreveu (ver `lib/agenda/lembretes.ts`).
   */
  incluirLink?: boolean;
  /** Ordem de chegada (módulo `amigo`); ver `pecasDoLembrete`. */
  horarioLivre?: string;
}): string {
  const idioma = input.idioma ?? IDIOMA_PADRAO;
  const t = (texto: string) => traduzir(texto, idioma);
  const link = input.linkDaReuniao ?? null;
  const pecas = pecasDoLembrete({ ...input, link: link?.url ?? null });
  const { nome = "", dia = "", hora = "" } = pecas;
  const incluirLink = input.incluirLink !== false;
  const linhaDoLink = !incluirLink
    ? ""
    : link?.url
      ? `${t("Link da reunião:")} ${link.url}`
      : link?.estado === "pendente"
        ? t("O link da reunião chega por aqui assim que estiver pronto.")
        : "";

  const molde = input.molde?.trim();
  if (molde) {
    const texto = aplicarMoldeDoLembrete(molde, pecas);
    const usouOLink = /\{\{\s*link\s*\}\}/i.test(molde);
    return linhaDoLink && !(usouOLink && link?.url) ? `${texto}\n${linhaDoLink}` : texto;
  }

  // Cada `t()` cobre só a parte FIXA da frase: nome, título, data e endereço
  // são dado do tenant e nunca passam por tradução.
  // A pontuação entra na CHAVE de propósito: em espanhol a exclamação abre a
  // frase ("¡Hola"), e um `t("Oi")` solto com o `!` colado do lado de fora
  // devolveria "Hola, Rose!" — meio traduzido, que é o defeito que o guarda de
  // i18n existe para impedir.
  const saudacao = nome ? `${t("Oi,")} ${nome}!` : t("Oi!");
  const onde = pecas.endereco ? ` ${t("Endereço")}: ${pecas.endereco}.` : "";
  const lugar = pecas.lugar ? ` ${t("Lugar")}: ${pecas.lugar}.` : "";
  const frase =
    `${saudacao} ${t("Passando pra lembrar do seu compromisso:")} ` +
    `${input.titulo}, ${dia}${input.horarioLivre ? "," : ` ${t("às")}`} ${hora}.${onde}${lugar}`;
  return linhaDoLink ? `${frase}\n${linhaDoLink}` : frase;
}



/**
 * Véspera que cairia no MESMO DIA da marcação, no fuso da organização.
 *
 * `vencidoNaMarcacao` pega quem marca DEPOIS da hora do degrau. Fica de fora
 * quem marca ANTES dela no mesmo dia: marcou hoje às 9h para amanhã às 14h, o
 * degrau de 1 dia vence hoje às 14h e o cliente recebe "lembrando do seu
 * compromisso amanhã" cinco horas depois de confirmar. Só degrau de 1 dia ou
 * mais: o aviso curto (1h antes) no dia da marcação continua útil — marcou às
 * 10h para as 18h, o aviso das 17h é lembrete de verdade.
 *
 * Sem `marcadoEm` ou sem fuso a guarda fica fora do caminho, pelo mesmo motivo
 * de `vencidoNaMarcacao`.
 */
export function vesperaNoDiaDaMarcacao(
  comeca: Date,
  degrauMin: number,
  marcadoEm: Date | null | undefined,
  timezone: string | null | undefined,
): boolean {
  if (!marcadoEm || !timezone || degrauMin < 1440) return false;
  // `organizations.timezone` é texto livre (Zod só limita o tamanho): um fuso
  // inválido faz o `Intl` lançar RangeError, e aqui isso derrubaria a rodada
  // inteira do cron, de TODAS as organizações. Sem fuso legível a guarda fica
  // fora do caminho — o mesmo de hoje sem ela.
  let dia: Intl.DateTimeFormat;
  try {
    dia = new Intl.DateTimeFormat("en-CA", { timeZone: timezone });
  } catch {
    return false;
  }
  return dia.format(new Date(comeca.getTime() - degrauMin * 60_000)) === dia.format(marcadoEm);
}

/**
 * Quais degraus de lembrete estão vencidos e ainda não saíram.
 *
 * Um tipo pode pedir mais de um aviso — um dia antes e de novo três horas antes,
 * por exemplo. O degrau principal é `reminder_minutes_before`; os demais vêm de
 * `reminder_extra_offsets_minutes`.
 *
 * ⚠️ **Devolve todos os vencidos, e quem chama manda UMA mensagem só.** Se o
 * cron ficou parado e dois degraus venceram no intervalo, o certo é avisar uma
 * vez e dar os dois por cumpridos: mandar dois textos em sequência — mesmo
 * diferentes — é o que faz a pessoa bloquear o número. O texto é o do degrau
 * mais próximo do compromisso (o "agora"); o mais antecipado já perdeu a
 * função quando o mais perto venceu.
 *
 * Pura e exportada pelo mesmo motivo que `estaNaHora`: é a regra que decide se
 * alguém recebe mensagem, e ela precisa ser exercitável sem banco.
 */
export function degrausPendentes(input: {
  agora: Date;
  comeca: Date;
  principal: number;
  extras: number[] | null;
  jaEnviados: number[] | null;
  /**
   * `created_at` da linha — QUANDO A REUNIÃO ORIGINALMENTE FOI MARCADA
   * (issue #2223).
   *
   * `null`/ausente = a linha não diz (registro anterior à coluna, ou dublê de
   * teste): a regra fica DESLIGADA e vale o comportamento antigo. Falha fechada
   * na direção de não perder lembrete legítimo — só o degrau que PROVA ter
   * vencido antes da marcação é descartado.
   */
  criadoEm?: Date | null;
  /**
   * `starts_at_marked_at` da linha — QUANDO ESTA DATA FOI MARCADA na última
   * remarcação (issue #2230).
   *
   * `created_at` não acompanha a remarcação, então uma reunião criada dias
   * antes e movida para menos de 24h mantinha a véspera "vencida" desde a
   * marcação ORIGINAL e saía minutos depois do agente confirmar o novo horário.
   * Com esta coluna a régua vira o instante da remarcação — que, por construção,
   * nunca é ANTERIOR a `criadoEm` (o gatilho só escreve em UPDATE), por isso
   * `??` escolhe a mais recente e não há o que comparar.
   *
   * `null`/ausente = a linha nunca foi remarcada; cai em `criadoEm`, que é o
   * comportamento de antes, sem mudança para dado legado.
   */
  remarcadoEm?: Date | null;
  /**
   * `reminder_sent_at` da linha — o instante do ÚLTIMO CARIMBO DE ENVIO
   * (issue #2243).
   *
   * A lista `jaEnviados` diz QUAIS degraus saíram, mas não QUANDO — e sem o
   * quando não há como distinguir "a véspera da data antiga já saiu" de "a da
   * data nova já saiu" depois que a remarcação move o horário. É o que a
   * #2243 reporta: remarcada para mais longe, a véspera que já tinha saído
   * seguia suprimida e a data nova ficava sem lembrete algum.
   *
   * A comparação é contra o carimbo, e não contra a remarcação: o carimbo é
   * gravado ANTES do envio (#2226), na mesma rodada, com `agora >= alvo` —
   * logo toda ocasião já disparada tem `alvo <= enviadoEm`, e `alvo >
   * enviadoEm` só é verdadeiro para ocasião que ainda não saiu. Rearmar pelo
   * instante da remarcação reenviaria ocasião disparada; pelo carimbo, não.
   *
   * `null`/ausente = a linha não diz quando saiu o último lembrete: a
   * limpeza fica de fora e vale o comportamento antigo (falha fechada na
   * direção de nunca reenviar).
   */
  enviadoEm?: Date | null;
  /** Fuso da organização — a régua de "mesmo dia" de `vesperaNoDiaDaMarcacao`. */
  timezone?: string | null;
}): number[] {
  const enviados = new Set(input.jaEnviados ?? []);
  // ─── REMARCAÇÃO PARA MAIS LONGE REARMA O DEGRAU DA DATA NOVA (#2243) ──────
  //
  // Um degrau carimbado só volta a ser candidato quando o horário NOVO dele
  // ficou DEPOIS do último carimbo: a remarcação andou para além do último
  // envio, então a ocasião que a lista suprimia é a da data antiga, e a da
  // data nova ainda não saiu. Sem isto a lista é eterna e a data nova nunca
  // ganha lembrete — o defeito da issue.
  //
  // A referência é o carimbo: "o alvo deste degrau já tinha passado quando o
  // último lembrete saiu?" — sim = saiu, mantém suprimido. A guarda 2 abaixo
  // aperta esse "depois" para "meio intervalo do degrau depois".
  // `enviados` é cópia em memória: a lista gravada continua sendo a
  // autoridade do que saiu, e o carimbo da rodada a regrava como sempre.
  //
  // Duas guardas da triagem (#2249):
  //
  // 1. Só rearma linha com `remarcadoEm`. A 0536 nasceu sem backfill: linha
  //    remarcada antes dela tem `starts_at_marked_at` NULL, a régua do #2239
  //    cai em `created_at` e não vê a remarcação — rearmar ali soltaria, na
  //    primeira rodada depois do update, uma véspera cuja hora já tinha
  //    passado. E a lista que o backfill da 0254 escreveu (`[principal
  //    ATUAL]`) não é envio do cron, então o carimbo não a data. Sem a
  //    coluna, vale o comportamento de antes: não rearma.
  // 2. Só rearma se o alvo novo ficou a pelo menos METADE DO INTERVALO do
  //    degrau depois do último envio. Empurrar a reunião 30 min depois de a
  //    véspera sair não pode gerar uma segunda véspera 30 min depois da
  //    primeira — mandar dois textos em sequência é o que faz a pessoa
  //    bloquear o número (a regra do cabeçalho desta função). A régua é o
  //    intervalo do próprio degrau: "há pouco" para a véspera é horas, para
  //    o aviso de 1h são minutos. Metade, e não o intervalo cheio: o envio
  //    sai minutos DEPOIS do alvo (o cron roda a cada 5 min), então
  //    "mesmo horário, no dia seguinte" — a remarcação mais comum — deixa o
  //    alvo novo a 24h MENOS esses minutos do último envio, e a régua cheia
  //    o recusaria, devolvendo a data nova ao silêncio da #2243.
  if (input.enviadoEm && input.remarcadoEm) {
    for (const degrau of [...enviados]) {
      const alvo = input.comeca.getTime() - degrau * 60_000;
      if (alvo - input.enviadoEm.getTime() >= (degrau * 60_000) / 2) {
        enviados.delete(degrau);
      }
    }
  }
  const todos = new Set([input.principal, ...(input.extras ?? [])]);
  // A régua de `vencidoNaMarcacao` é UM instante: o da última marcação DESTA
  // data. `remarcadoEm` vem antes de propósito — é ele que sabe do movimento.
  const marcadoEm = input.remarcadoEm ?? input.criadoEm ?? null;
  return [...todos]
    .filter(
      (degrau) =>
        !enviados.has(degrau) &&
        estaNaHora(input.agora, input.comeca, degrau) &&
        !vencidoNaMarcacao(input.comeca, degrau, marcadoEm) &&
        !vesperaNoDiaDaMarcacao(input.comeca, degrau, marcadoEm, input.timezone),
    )
    .sort((a, b) => b - a);
}

/**
 * As autoridades cujo compromisso esta rodada considera: o Amigo só com o
 * módulo ligado. Com ele desligado, o filtro é o mesmo `eq` de antes.
 */
function comAutoridadesDoLembrete<Q extends { eq(coluna: string, valor: string): Q; in(coluna: string, valores: string[]): Q }>(
  consulta: Q,
  amigoLigado: boolean,
): Q {
  return amigoLigado
    ? consulta.in("authority", [AUTORIDADE_LOCAL, "amigo"])
    : consulta.eq("authority", AUTORIDADE_LOCAL);
}

/**
 * O QUE RODA DEPOIS DO PORTÃO DO PISO OCIOSO (#3773), na ordem do arquivo.
 *
 * O portão abaixo é saída antecipada da ROTA INTEIRA: em instalação ociosa a
 * rota sai antes de tudo isto. `tests/unit/cron-passa-pelo-portao.test.ts` lê o
 * AST deste arquivo e reprova quando o que está de fato abaixo do portão diverge
 * desta lista — passo novo que não roda na instalação parada não pode nascer
 * sem alguém ver.
 */
const PASSOS_DEPOIS_DO_PORTAO = [
  "const admin",
  "const agora",
  "const {error}",
  "if (erroLimpeza)",
  "const {data, error}",
  "if (error)",
  "const linhas",
  "let enviados",
  "let enviadosPorModelo",
  "let enviadosPorEmail",
  "let pulados",
  "const motivos",
  "const pular",
  "const organizacoes",
  "const organizacaoDe",
  "const temEnvioDeEmail",
  "const enviaEmail",
  "for (linha of linhas)",
  "if (enviados > 0)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  // O PISO OCIOSO (#3731): Sem compromisso futuro não há lembrete de agenda a decidir.
  // A saída vem antes de qualquer consulta da rodada, e o portão responde de um
  // retrato em memória (`lib/cron/piso-ocioso.ts`): esta rota ia ao PostgREST a
  // cada batida só para descobrir que a fila está vazia.
  if (await recursoOcioso("lembrete_de_agenda")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  const admin = createAdminClient();
  const agora = new Date();
  const { error: erroLimpeza } = await admin.rpc("fn_resolver_avisos_de_lembrete_expirados");
  if (erroLimpeza)
    logger.error("[agenda-reminder] falha ao resolver avisos vencidos", {
      error: erroLimpeza.message,
      requestId,
    });

  // `!inner` no tipo: só interessa compromisso cujo TIPO pede lembrete. O corte
  // por `starts_at` usa a maior antecedência possível — o corte fino, que depende
  // do `reminder_minutes_before` de cada linha, é `estaNaHora` logo abaixo.
  const { data, error } = await comAutoridadesDoLembrete(
    admin
    .from("calendar_appointments")
    .select(
      "id, organization_id, contact_id, conversation_id, title, starts_at, created_at, starts_at_marked_at, location_details, location_kind, service_space_id, meeting_state, meeting_url, reminder_sent_offsets_minutes, reminder_sent_at, authority, external_connection_id, " +
        "calendar_event_types!inner(name, reminder_channel_session_id, reminder_meta_template_id, reminder_enabled, reminder_email_enabled, reminder_minutes_before, reminder_extra_offsets_minutes, reminder_template_name, reminder_body, reminder_bodies, reminder_sem_link_offsets_minutes, location_details), calendar_resources!calendar_appointments_service_space_fk(name), organizations:organization_id!inner(status)",
    )
    .eq("status", "confirmed"),
    // Compromisso de um sistema externo (9392) só recebe lembrete quando o
    // módulo dele está ligado E confere o estado lá antes do envio (abaixo,
    // `verifyAmigoReminder`). Sai no banco, antes do `limit`, para não ocupar a
    // janela da varredura com linha que nenhum módulo vai conferir.
    await moduloLigado(admin, "amigo"),
  )
    // Org parada sai no banco, ANTES do `limit`: filtrar só em memória a deixaria
    // ocupar a janela da varredura enquanto a org segue parada.
    .eq("organizations.status", STATUS_OPERANTE)
    .eq("calendar_event_types.reminder_enabled", true)
    .not("contact_id", "is", null)
    // ⚠️ NÃO se filtra por `reminder_sent_at is null` aqui, e a ausência é a
    // feature: com ela, o compromisso que recebeu o aviso de um dia nunca
    // voltaria para receber o de três horas. Quem decide o que falta é
    // `degrausPendentes`, sobre `reminder_sent_offsets_minutes`.
    //
    // O teto da varredura continua sendo o de sempre, e a ordem por `starts_at`
    // crescente é o que o torna seguro: quando ele corta, corta os compromissos
    // mais distantes, que só precisam do degrau mais antecipado e voltam nas
    // próximas rodadas. Os próximos — os únicos com degrau curto vencendo —
    // estão sempre no começo da lista.
    .gt("starts_at", agora.toISOString())
    .lte("starts_at", new Date(agora.getTime() + MAIOR_ANTECEDENCIA_MS).toISOString())
    .order("starts_at", { ascending: true })
    .limit(LIMITE_DA_VARREDURA);

  if (error) {
    logger.error("[agenda-reminder] consulta falhou", { error: error.message, requestId });
    return fail("internal_error", "Falha ao buscar compromissos.", 500, { requestId });
  }

  // Organização parada (suspensa, redigida, arquivada) não recebe lembrete: é
  // mensagem que sai para o cliente dela (spec §1.3, "nada roda e nada sai").
  // O corte já saiu no banco (o embed `!inner` + o filtro de status, acima);
  // o `ehOperante` mais abaixo é cinto. Nunca uma lista de ids de paradas negada
  // na URL — ela cortaria em `max_rows` sem aviso.

  const linhas = (data ?? []) as unknown as CompromissoAVencer[];
  let enviados = 0;
  let enviadosPorModelo = 0;
  let enviadosPorEmail = 0;
  let pulados = 0;
  const motivos: Record<string, number> = {};
  const pular = (motivo: string) => {
    pulados += 1;
    motivos[motivo] = (motivos[motivo] ?? 0) + 1;
  };

  // Uma consulta por organização na rodada, não por compromisso: o fuso entra
  // em `degrausPendentes`, antes de qualquer outra leitura da linha.
  const organizacoes = new Map<string, { timezone: string | null; locale: string | null } | null>();
  const organizacaoDe = async (id: string) => {
    if (!organizacoes.has(id)) {
      const { data: o } = await admin
        .from("organizations")
        .select("timezone, locale")
        .eq("id", id)
        .maybeSingle();
      organizacoes.set(id, o ?? null);
    }
    return organizacoes.get(id) ?? null;
  };

  const temEnvioDeEmail = new Map<string, boolean>();
  const enviaEmail = async (id: string) => {
    const lido = temEnvioDeEmail.get(id) ?? (await organizacaoEnviaEmail(admin, id));
    temEnvioDeEmail.set(id, lido);
    return lido;
  };

  for (const linha of linhas) {
    // Espelho do Amigo: só sai lembrete depois de o módulo reler a consulta lá —
    // situação, horário e paciente vinculado a este contato — e com o lembrete
    // ligado na conexão. Qualquer dúvida é não enviar.
    if (linha.authority === "amigo") {
      const { verifyAmigoReminder } = await import("@/lib/amigo/sync");
      if (!(await verifyAmigoReminder(admin, linha))) {
        pular("amigo_nao_conferido");
        continue;
      }
    }
    const tipo = tipoDe(linha);
    if (!tipo) {
      pular("sem_tipo");
      continue;
    }
    const pendentes = degrausPendentes({
      agora,
      comeca: new Date(linha.starts_at),
      principal: tipo.reminder_minutes_before,
      extras: tipo.reminder_extra_offsets_minutes,
      jaEnviados: linha.reminder_sent_offsets_minutes,
      criadoEm: linha.created_at ? new Date(linha.created_at) : null,
      // A régua da remarcação (#2230): nulo = nunca remarcada, e aí vale
      // `created_at` — a rota não decide nada, só repassa os dois instantes.
      remarcadoEm: linha.starts_at_marked_at ? new Date(linha.starts_at_marked_at) : null,
      // O instante do último carimbo (#2243): sem ele a limpeza dos degraus
      // da data antiga fica de fora e a remarcação para mais longe não rearma.
      enviadoEm: linha.reminder_sent_at ? new Date(linha.reminder_sent_at) : null,
      timezone: (await organizacaoDe(linha.organization_id))?.timezone ?? "America/Sao_Paulo",
    });
    if (pendentes.length === 0) {
      pular("ainda_nao");
      continue;
    }

    // O LINK DO MEET AINDA A CAMINHO: o degrau espera, SEM carimbar — a rodada
    // seguinte o encontra pendente de novo. A 15 min do início ele sai mesmo
    // sem link (`esperaPeloLink`), para o aviso curto não sumir numa reunião
    // cujo link travou.
    //
    // #5154: só espera se ESTA mensagem vai levar o link. Com todos os degraus
    // da rodada desligados, esperar seguraria o aviso até 15 min do início por
    // um link que ele não vai levar — a espera existe para o cliente receber
    // como entrar, e quem desligou não pediu isso.
    //
    // Mas o interruptor desligado só tira a linha AUTOMÁTICA. Se o texto deste
    // degrau pede `{{link}}` por conta própria, a mensagem precisa do link do
    // mesmo jeito: mandá-la antes de o link existir entrega "Entre por aqui: "
    // e nada. Por isso o texto manda na decisão de esperar.
    const degrauDaVez = Math.min(...pendentes);
    const moldeDoDegrauDaVez = moldeDoDegrau(tipo, degrauDaVez);
    // Texto vindo de `message_templates` (por `reminder_template_name`) só se
    // sabe lendo o banco: sem essa leitura aqui, espera como antes. Esperar a
    // mais atrasa; esperar de menos manda mensagem quebrada.
    const textoPedeOLink =
      moldeDoDegrauDaVez !== null
        ? /\{\{\s*link\s*\}\}/i.test(moldeDoDegrauDaVez)
        : Boolean(tipo.reminder_template_name);
    const incluirLink = levaOLinkNoLembrete(tipo, pendentes);
    const link = linkDaReuniao(linha);
    if ((incluirLink || textoPedeOLink) && esperaPeloLink(link, new Date(linha.starts_at), agora)) {
      pular("link_da_reuniao_pendente");
      continue;
    }

    // ⚠️ organization_id SEMPRE da linha do compromisso — ver o cabeçalho.
    const org = linha.organization_id;

    // Antes do contato e da conversa: org parada não abre conversa nem carimba
    // o compromisso (a que para DEPOIS do carimbo, na corrida com a porta de
    // saída, consome o degrau — ver o `catch` do envio). Na reativação, o degrau que ainda estiver na janela sai
    // normalmente; o que venceu parado não volta (reativação sem rajada).
    if (!ehOperante(statusDaOrgEmbutida(linha.organizations))) {
      pular("org_nao_operante");
      continue;
    }

    const { data: contato } = await admin
      .from("contacts")
      .select("id, name, display_name, phone_number, email, is_blocked, is_personal")
      .eq("id", linha.contact_id)
      .eq("organization_id", org)
      .maybeSingle();

    if (!contato) {
      pular("contato_fora_da_org");
      continue;
    }
    if (contato.is_blocked) {
      pular("contato_bloqueado");
      continue;
    }
    // O e-mail só entra na conta com a opção do tipo ligada, endereço válido na
    // ficha e envio configurado; faltando um dos três, tudo segue como sem ele.
    // Contato pessoal também: a mensagem já o recusa em `sendMessageHandler`, e o
    // e-mail não passa por lá.
    const enderecoValido =
      tipo.reminder_email_enabled && !ehContatoPessoal(contato) ? enderecoDeEmail(contato.email) : null;
    const emailDoContato = enderecoValido && (await enviaEmail(org)) ? enderecoValido : null;
    if (!contato.phone_number && !emailDoContato) {
      pular("sem_telefone");
      continue;
    }

    // Configuração explícita do tipo → conversa da reserva → único canal elegível.
    // Um vínculo indisponível não autoriza atravessar para outro número.
    const escolha: RemetenteDoLembrete = contato.phone_number
      ? await resolverRemetenteDoLembrete(
          admin,
          linha,
          tipo.reminder_channel_session_id ?? null,
          agora,
          contato.phone_number,
        )
      : { canal: null, motivo: "sem_canal" };
    // Fora da janela de 24 h, com UM número certo e um modelo aprovado dele no
    // tipo, o lembrete sai pelo modelo (`lib/agenda/lembrete-por-modelo.ts`).
    // Sem modelo configurado, nada muda: não envia, não carimba, avisa a equipe.
    const numeroForaDaJanela = escolha.canal ? undefined : escolha.foraDaJanela;
    const modelo: ModeloDoLembrete | null =
      numeroForaDaJanela && tipo.reminder_meta_template_id
        ? await lerModeloDoLembrete(admin, org, tipo.reminder_meta_template_id, numeroForaDaJanela.id)
        : null;

    const organizacao = await organizacaoDe(org);
    const dadosDoLembrete = {
      nomeDoContato: nomeDoContato(contato),
      titulo: linha.title,
      quando: new Date(linha.starts_at),
      timezone: organizacao?.timezone ?? "America/Sao_Paulo",
      local: linha.location_details ?? tipo.location_details ?? null,
      lugar: (() => {
        const cr = linha.calendar_resources;
        if (!cr) return null;
        const arr = Array.isArray(cr) ? cr : [cr];
        return arr[0]?.name ?? null;
      })(),
      idioma: normalizarIdioma(organizacao?.locale),
      tipoNome: tipo.name,
      horarioLivre: linha.amigo_arrival_window,
    };

    // Os valores do modelo ANTES do aviso e do carimbo: um modelo que não fecha
    // (pede o endereço e a reserva não tem) não consome o degrau, e a equipe
    // continua avisada — o aviso só se resolve quando algo vai mesmo sair.
    const porModelo = modelo ? valoresDoModeloDoLembrete(modelo, pecasParaOModelo(dadosDoLembrete)) : null;

    // Falha de LEITURA do canal não vira e-mail: a próxima rodada lê de novo e o
    // número que existe continua sendo a porta. Com canal, o e-mail só passa à frente
    // do que não avisa fora da tela, e só se ninguém o escolheu no tipo.
    const cedeAoEmail = escolha.canal
      ? !tipo.reminder_channel_session_id && !avisaForaDaTela(escolha.canal.provider)
      : !porModelo && escolha.motivo !== "falha_ao_ler_remetente";
    const paraEmail = cedeAoEmail ? emailDoContato : null;

    await atualizarAvisoDeRemetente(
      admin,
      org,
      linha.id,
      escolha.canal || porModelo || paraEmail ? null : escolha.motivo,
    );
    if (!escolha.canal && !porModelo && !paraEmail) {
      logger.warn("[agenda-reminder] lembrete sem remetente seguro", {
        appointmentId: linha.id,
        organizationId: org,
        motivo: escolha.motivo,
        ...(modelo ? { modelo: modelo.name } : {}),
        requestId,
      });
      // Modelo configurado que não serve (de outro número, não aprovado,
      // apagado) ou que não fecha: o motivo diz isso, e não só "fora da janela"
      // — quem lê o resumo da rodada precisa saber que a configuração existe.
      if (modelo) {
        pular("modelo_do_lembrete_sem_valores");
        continue;
      }
      if (tipo.reminder_meta_template_id && escolha.motivo === "canal_fora_da_janela_24h") {
        pular("modelo_do_lembrete_indisponivel");
        continue;
      }
      pular(escolha.motivo);
      continue;
    }
    const canal: CanalDoLembrete | undefined = escolha.canal ?? numeroForaDaJanela;
    if (!canal && !paraEmail) continue; // inalcançável: com modelo há `numeroForaDaJanela`

    // A janela é do NÚMERO (mensagem de madrugada vira denúncia); e-mail não tem.
    if (!paraEmail && canal) {
      const foraDaJanela = await adiarAteAJanelaAbrir(admin, org, canal.id);
      if (foraDaJanela) {
        pular("fora_da_janela");
        continue;
      }
    }

    let molde = moldeDoDegrauDaVez;
    if (!molde && tipo.reminder_template_name) {
      const { data: modeloDeTexto } = await admin
        .from("message_templates")
        .select("body")
        .eq("organization_id", org)
        .or(`shortcut.eq.${tipo.reminder_template_name},title.eq.${tipo.reminder_template_name}`)
        .limit(1)
        .maybeSingle();
      if (modeloDeTexto?.body) molde = modeloDeTexto.body;
    }

    // #5154: uma mensagem pode cobrir mais de um degrau; ela leva o link se
    // QUALQUER um dos degraus vencidos pedir (a união está em
    // `levaOLinkNoLembrete`). O texto continua vindo do degrau mais próximo.
    //
    // O molde pode PEDIR o link por conta própria (`{{link}}`). Aí a mensagem
    // não pode sair antes de o link existir: com o interruptor desligado, o
    // `{{link}}` continua sendo substituído, então o "chega por aqui" também é
    // necessário para a frase não ficar pela metade. Isso é decidido com o
    // molde FINAL (o do banco, quando houver) — usar `textoPedeOLink` aqui
    // acrescentaria a linha automática a um texto que não pediu link.
    const moldeUsaOLink = /\{\{\s*link\s*\}\}/i.test(molde ?? "");
    const corpo = montarLembrete({
      ...dadosDoLembrete,
      molde,
      // "O link chega por aqui" é promessa da CONVERSA: o e-mail não a cumpriria.
      linkDaReuniao: paraEmail && !link?.url ? null : link,
      incluirLink: incluirLink || moldeUsaOLink,
    });

    // Antes do carimbo: quem bate no teto não gasta o degrau e volta na próxima rodada.
    if (paraEmail) {
      const teto = await checkRateLimit(`lembrete-email:${org}`, LIMITE_DE_EMAILS_POR_HORA, 3600);
      if (!teto.allowed) {
        pular("email_limite_atingido");
        continue;
      }
    }

    // ─── O CARIMBO ANTES DO ENVIO (issue #2223) ────────────────────────────
    //
    // Carimba TODOS os degraus vencidos, não só o que motivou este texto: os
    // outros já venceram, e deixá-los pendentes faria a próxima rodada mandar a
    // mesma mensagem de novo.
    //
    // E carimba ANTES de enviar. Com o carimbo depois do envio, qualquer
    // exceção do caminho — `espacarEnvio`, `ensureConversation`,
    // `sendMessageHandler` — caía no `catch` abaixo SEM escrever o carimbo, e a
    // mensagem já saída voltava na varredura seguinte: é o mecanismo que a
    // issue #2223 mediu (18:35:01 e de novo 18:40:01, idênticas) e o motivo de
    // o carimbo ser a garantia ANTES, não o balanço DEPOIS. Agora o envio
    // falhado NÃO reenvia — perder um lembrete é melhor que repetir um em
    // sequência ("envio em dobro é pior que não-envio", a mesma régua do
    // `recover-stuck-messages`). O carimbo segue sendo da TENTATIVA, não da
    // entrega: o desfecho da entrega vive na mensagem.
    //
    // Se o carimbo não grava, a rodada NÃO envia. O erro era ignorado antes, e
    // um update recusado em silêncio é a outra forma de o mesmo degrau sair
    // toda varredura.
    // Claim against the last stamp observed when the pending offsets were
    // calculated. An overlapping round must not overwrite a newer claim.
    const carimbo = admin
      .from("calendar_appointments")
      .update({
        reminder_sent_at: new Date().toISOString(),
        reminder_sent_offsets_minutes: [
          ...new Set([...(linha.reminder_sent_offsets_minutes ?? []), ...pendentes]),
        ],
      })
      .eq("id", linha.id)
      .eq("organization_id", org)
      .eq("status", "confirmed")
      .eq("starts_at", linha.starts_at);
    const { data: carimbados, error: erroCarimbo } = await (linha.reminder_sent_at
      ? carimbo.eq("reminder_sent_at", linha.reminder_sent_at)
      : carimbo.is("reminder_sent_at", null)).select("id");
    if (erroCarimbo) {
      logger.error("[agenda-reminder] carimbo falhou", {
        appointmentId: linha.id,
        error: erroCarimbo.message,
        requestId,
      });
      pular("carimbo_falhou");
      continue;
    }
    if (!carimbados?.length) {
      pular("carimbo_desatualizado");
      continue;
    }

    if (paraEmail) {
      let saiu = false;
      let motivo: string | null = null;
      try {
        const pecas = pecasDoLembrete(dadosDoLembrete);
        const email = buildEmailDoLembrete({
          corpo,
          titulo: linha.title,
          quando: pecas.quando ?? "",
          link: incluirLink || moldeUsaOLink ? (link?.url ?? null) : null,
          marca: await marcaDaSaida(org),
          idioma: dadosDoLembrete.idioma,
        });
        const r = await enviarEmailDaOrganizacao(admin, org, {
          to: paraEmail,
          ...email,
          origem: "lembrete_de_agenda",
        });
        saiu = r.ok;
        motivo = r.error ?? null;
      } catch (err) {
        motivo = err instanceof Error ? err.message : String(err);
      }
      if (saiu) {
        enviados += 1;
        enviadosPorEmail += 1;
        // Por compromisso, e não só no resumo da rodada: o e-mail não deixa mensagem
        // no Inbox, então é aqui que se confere que ele saiu. Sem o endereço (LGPD).
        await audit({
          action: "agenda.lembrete_enviado",
          organizationId: org,
          resourceType: "calendar_appointment",
          resourceId: linha.id,
          requestId,
          metadata: { por: "email", degraus: pendentes },
        });
      } else {
        logger.error("[agenda-reminder] e-mail do lembrete não saiu", {
          appointmentId: linha.id,
          organizationId: org,
          motivo,
          requestId,
        });
        await avisarFalhaDoLembretePorEmail(admin, org, linha.id);
        pular("erro_no_envio");
      }
      continue;
    }
    if (!canal) continue; // inalcançável: sem e-mail, há canal (conferido acima)

    try {
      await espacarEnvio(canal.id);
      const conversaId = await ensureConversation(admin, org, contato.id, canal.id);
      // `webhook_source` é o ator que esta base dá a envio nascido de worker —
      // o mesmo que `lib/followup/enviar-texto-fixo.ts` usa. O `id` é
      // o compromisso, para o audit da mensagem correlacionar com a linha que a
      // originou.
      await sendMessageHandler(
        admin,
        {
          organization_id: org,
          actor: { type: "webhook_source", id: linha.id },
          requestId: `agenda-reminder:${linha.id}`,
        },
        (modelo && porModelo
          ? {
              conversation_id: conversaId,
              type: "template",
              template_name: modelo.name,
              template_language: modelo.language,
              template_values: porModelo.valores,
              body: porModelo.texto,
            }
          : { conversation_id: conversaId, type: "text", body: corpo }) as Parameters<
          typeof sendMessageHandler
        >[2],
      );
      enviados += 1;
      if (modelo) enviadosPorModelo += 1;
    } catch (err) {
      // A org parou entre a leitura da rodada e o envio: não é erro, é a
      // suspensão (a porta de saída lança OrgNaoOperanteError). Nesta corrida o
      // degrau JÁ foi carimbado (o carimbo vem antes do envio) e fica consumido
      // sem ter saído: na reativação ele não volta, como o que venceu parado.
      if (err instanceof OrgNaoOperanteError) {
        pular("org_nao_operante");
        continue;
      }
      const mensagem = err instanceof Error ? err.message : String(err);
      logger.error("[agenda-reminder] envio falhou", {
        appointmentId: linha.id,
        error: mensagem,
        requestId,
      });
      pular("erro_no_envio");
    }
  }

  // Rodada que não avisou ninguém NÃO é mutação, e não audita — a lei está no
  // CLAUDE.md §Audit log, e `tests/unit/cron-audita-so-quando-ha-efeito.test.ts`
  // varre o AST de toda rota deste diretório atrás de `audit` incondicional.
  if (enviados > 0) {
    await audit({
      action: "agenda.lembrete_enviado",
      resourceType: "calendar_appointment",
      requestId,
      metadata: { enviados, por_modelo: enviadosPorModelo, por_email: enviadosPorEmail, pulados, motivos },
    });
  }

  return ok({ examinados: linhas.length, enviados, pulados, motivos }, { requestId });
}

export const GET = handle;
export const POST = handle;
