"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { format } from "date-fns";
import { useT } from "@/hooks/i18n/useT";
import { ArrowBendUpLeft, ArrowBendUpRight, CalendarX, CaretDown, Check, Checks, Clock, DownloadSimple, FileText, PencilSimple, Robot, Trash, WarningOctagon } from "@/lib/ui/icons";
import { mediaDownloadSrc } from "@/components/inbox/media/media-utils";
import { lazy, Suspense, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { Message } from "@/lib/types/messaging";
import type { ReacaoNoBalao } from "@/lib/inbox/reacoes-no-fio";
import {
  lerMencoesDeGrupo,
  PALAVRA_DE_MENCAO_DESCONHECIDA,
  textoComMencoesResolvidas,
} from "@/lib/messaging/mencoes-de-grupo";
import { lerRemetenteDeGrupo, rotuloDoRemetente } from "@/lib/messaging/remetente-de-grupo";
import { corDoParticipante } from "@/lib/messaging/cor-do-participante";
import { mensagemIncerta } from "@/lib/channels/falha-de-envio";
import { motivoDaFalhaDaMensagem } from "@/lib/inbox/motivo-da-falha";
import { primeiroNomeDeQuemEnviou } from "@/lib/inbox/nome-no-balao";
import { nomeDaIntegracaoDaMensagem } from "@/lib/messaging/nome-da-integracao";
import { ehMensagemInstitucional } from "@/lib/messaging/modo-de-envio";
import { hrefDoCompromisso, puloDaAgendaDaMensagem } from "@/lib/inbox/pulo-da-agenda";
import { CitationButton } from "@/components/ai/CitationButton";
import { MediaRenderer, transcricaoDoAudio } from "@/components/inbox/media/MediaRenderer";
import { MediaUnavailable } from "@/components/inbox/media/MediaUnavailable";
import { ContactCard } from "@/components/inbox/media/ContactCard";
import { LocationCard } from "@/components/inbox/media/LocationCard";
import { localizacaoDaMensagem } from "@/lib/messaging/localizacao";
import { estadoDaMidiaAusente } from "@/lib/inbox/midia-ausente";
import { lerBotoesDoModelo } from "@/lib/messaging/botoes-do-modelo";
import { reenvioDaMensagem } from "@/lib/messaging/reenvio";
import { ApiError } from "@/lib/api/types";
import { resolveSharedContact } from "@/lib/messaging/contact-card";
import { lerAnuncioDaMensagem } from "@/lib/leads/atribuicao-de-anuncio";
import { marcadorDaApagada, textoDaApagadaApareceNaInbox } from "@/lib/messaging/apagada";
import { TextoRetidoDaMensagem } from "@/components/inbox/TextoRetidoDaMensagem";
import { AnuncioCard } from "@/components/inbox/AnuncioCard";
import { TextoComLinks } from "@/components/inbox/TextoComLinks";
import {
  extractCitations,
  isAiGeneratedMessage,
} from "@/lib/ai/citations/types";

const PickerDeReacao = lazy(() => import("@emoji-mart/react"));
const REACOES_INICIAIS = ["👍", "❤️", "😂", "😮", "🙏"];

// O emoji-mart tem largura fixa de `colunas × 36px + 28px` (9 colunas = 352px), e o
// modal só oferece `janela − 2rem − p-3 − borda` = janela − 58px. A 375px isso dá
// 317px, e o seletor de 9 colunas vazava 22px pela borda do modal. As colunas saem
// da largura da janela, entre 6 e 9.
export function colunasDoSeletorDeReacao(larguraDaJanela: number): number {
  return Math.max(6, Math.min(9, Math.floor((larguraDaJanela - 58 - 28) / 36)));
}
// Identificador persistido no navegador; não é texto de marca exibido ao usuário.
const REACOES_STORAGE = ["desk", "comm:reacoes-frequentes:v1"].join("");

function lerContagens(): Record<string, number> {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(REACOES_STORAGE) ?? "{}");
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    return Object.fromEntries(Object.entries(data).filter(([emoji, n]) =>
      emoji.length > 0 && emoji.length <= 64 && typeof n === "number" && Number.isFinite(n) && n > 0,
    ));
  } catch { return {}; }
}

function cincoMaisUsados(contagens: Record<string, number>): string[] {
  const usados = Object.entries(contagens).sort((a, b) => b[1] - a[1]).map(([emoji]) => emoji);
  return [...new Set([...usados, ...REACOES_INICIAIS])].slice(0, 5);
}

/** Quem não tem histórico recebe cinco opções; as escolhas confirmadas sobem para o início. */
function registrarReacao(emoji: string): string[] {
  const contagens = lerContagens();
  contagens[emoji] = (contagens[emoji] ?? 0) + 1;
  try { localStorage.setItem(REACOES_STORAGE, JSON.stringify(contagens)); } catch { /* Sem armazenamento, o menu ainda funciona. */ }
  return cincoMaisUsados(contagens);
}

interface Props {
  message: Message;
  /**
   * O instante da tela (#6512), vindo do fio/layout: o primeiro render precisa
   * bater com o HTML do servidor, então o relógio do navegador não decide o
   * aviso de reenvio nem a mídia antes de hidratar. Ausente = relógio local
   * (balão isolado em teste).
   */
  agora?: Date;
  searchMatch?: boolean;
  debugCitations?: boolean;
  /** Escolher esta mensagem para responder "em cima" dela. */
  onResponder?: (m: Message) => void;
  /**
   * Escolher esta mensagem para ENCAMINHAR a outra conversa (#2835). O gesto
   * abre a escolha de destino; quem executa é o hook da tela.
   */
  onEncaminhar?: (m: Message) => void;
  /** A mensagem citada por ESTA, quando houver — desenha o fio. */
  citada?: Message | null;
  /**
   * #4575 — o fio acabou de ser alcançado: o balão pisca por um instante.
   *
   * Quem sabe que a rolagem aconteceu é o `ChatThread` (dono do scroller), não
   * esta bolha. Aqui só se desenha o destaque que ele liga e desliga.
   */
  destacada?: boolean;
  /**
   * #4575 — tocar no trecho citado leva à mensagem original.
   *
   * O gesto mora na bolha, mas a rolagem (e, quando a original ficou fora da
   * página, o carregamento do histórico até ela) é do `ChatThread`: ele é quem
   * tem o scroller e as páginas. Sem este callback o fio continua desenhado,
   * só não é clicável — é a leitura do super-admin, que não tem o fio inteiro.
   */
  onIrParaCitada?: (id: string) => void;
  /** As reações a ESTA mensagem — marca no canto do balão, nunca balão próprio. */
  reacoes?: ReacaoNoBalao[];
  onReagir?: (emoji: string) => Promise<void>;
  /**
   * QUEM está lendo a conversa. É o que separa "Você" de "Atendente": a coluna
   * `sent_via='user'` só diz *"um humano digitou no CRM"*, nunca QUAL humano.
   *
   * Sem este id, uma organização com dois atendentes mostrava "Você" nas
   * mensagens do colega — cada um lia o atendimento do outro como se fosse o
   * seu. Por isso a ausência do id NÃO cai em "Você": quem não sabe quem está
   * lendo (a leitura do super-admin em `AdminThread`, por exemplo) rotula
   * "Atendente", que é verdadeiro para todo mundo.
   */
  viewerUserId?: string | null;
  onEditar?: (text: string) => Promise<void>;
  onApagar?: () => Promise<void>;
  onOcultar?: () => Promise<void>;
  onRestaurar?: () => Promise<void>;
  /**
   * Enviar de novo uma mensagem que falhou ou ficou parada. Só quem tem a
   * conversa na mão passa (o `ChatThread`); a leitura do super-admin não
   * passa, e a bolha não desenha o botão. Quem decide SE a mensagem pode ser
   * reenviada é `reenvioDaMensagem`, a mesma regra da rota.
   */
  onReenviar?: (confirmado: boolean) => Promise<void>;
  /** Gerente para cima reenvia mensagem de colega — a mesma régua da rota. */
  podeReenviarDeOutros?: boolean;
}

/** Quem tem um motor que reenvia sozinho quando a conexão volta (`redriveQueued`). */
const SAI_SOZINHA_QUANDO_VOLTAR = new Set(["ai", "automation", "system"]);

function AckIndicator({ status, deliveredAt, readAt, paradaSemConexao, saiSozinha, t }: {
  status: string;
  /** Carimbo da entrega (`delivered_at`) — o canal oficial só tem aqui o "entregue". */
  deliveredAt?: string | null;
  /** Carimbo da leitura (`read_at`) — idem para o "lida". */
  readAt?: string | null;
  paradaSemConexao: boolean; saiSozinha: boolean; t: (texto: string) => string;
}) {
  // Só a linha que o envio PAROU por falta de conexão (`queued_reason`). Todo
  // envio nasce `queued` por um instante; mostrar o relógio nele diria
  // "aguardando" a cada mensagem que sai normalmente.
  if (paradaSemConexao) {
    // "Aguardando" só promete o que acontece: a mensagem de pessoa não é
    // reenviada por ninguém quando o número volta, e fica com o botão.
    return saiSozinha ? (
      <span className="inline-flex items-center gap-0.5 font-semibold">
        <Clock size={10} weight="bold" aria-hidden /> {t("Aguardando conexão")}
      </span>
    ) : (
      <span className="inline-flex items-center gap-0.5 font-semibold">
        <WarningOctagon size={10} weight="bold" aria-hidden /> {t("Não enviada — sem conexão")}
      </span>
    );
  }
  // A Cloud API oficial NÃO muda `status` — ele fica colapsado em `sent |
  // failed` de propósito (`lib/channels/meta/status-update.ts`), e entrega e
  // leitura vivem só nos carimbos. Por isso o tique parte dos FATOS, na ordem
  // em que acontecem (leitura > entrega > status), e o `status` fica como
  // último recurso para o canal que ainda usa o domínio fino.
  if (readAt || status === "read") {
    return <Checks size={12} weight="bold" className="text-blue-400" aria-label={t("Lida")} />;
  }
  if (deliveredAt || status === "delivered") {
    return <Checks size={12} weight="bold" className="text-current/70" aria-label={t("Entregue")} />;
  }
  if (status === "sent") {
    return <Check size={12} weight="bold" className="text-current/70" aria-label={t("Enviada")} />;
  }
  return null;
}

/**
 * O trecho da citação: BOTÃO quando o fio sabe rolar até a original, TEXTO
 * quando não sabe.
 *
 * #4575 — a citação virou o caminho para a mensagem original, mas o `MessageBubble`
 * também é renderizado onde não existe fio rolável (o super-admin lê a conversa
 * de outra organização em `app/admin`, sem a paginação do `ChatThread`). Com
 * `disabled` amarrado ao handler, o controle nascia cinza em toda linha dessas
 * telas — ausência com cara de permissão. Aqui ele deixa de ser controle: onde
 * não há para onde ir, não há botão.
 */
function CitacaoDaBolha({
  aoTocar,
  rotulo,
  className,
  children,
}: {
  aoTocar?: () => void;
  rotulo: string;
  className?: string;
  children: ReactNode;
}) {
  // O aria-label dá o nome da AÇÃO e apaga o conteúdo do nome acessível:
  // o trecho citado volta ao leitor de tela como descrição do botão.
  const idDoTrecho = useId();
  if (!aoTocar) return <div className={className}>{children}</div>;
  return (
    <button
      type="button"
      onClick={aoTocar}
      aria-label={rotulo}
      aria-describedby={idDoTrecho}
      className={className}
    >
      <span id={idDoTrecho} className="contents">
        {children}
      </span>
    </button>
  );
}

export function MessageBubble({
  message,
  agora: agoraDaTela,
  searchMatch = false,
  debugCitations,
  onResponder,
  onEncaminhar,
  citada,
  destacada = false,
  onIrParaCitada,
  reacoes,
  onReagir,
  viewerUserId,
  onEditar,
  onApagar,
  onOcultar,
  onRestaurar,
  onReenviar,
  podeReenviarDeOutros = false,
}: Props) {
  const [editando, setEditando] = useState(false);
  // #6413: a apagada pelo atendente entra recolhida na conversa — o corpo só
  // aparece depois do clique em "ver", para a equipe não confundir a bolha
  // riscada com a mensagem corrigida que veio em seguida.
  const [verApagada, setVerApagada] = useState(false);
  const [texto, setTexto] = useState(message.body ?? "");
  const [apagando, setApagando] = useState(false);
  const [ocultando, setOcultando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [confirmandoReenvio, setConfirmandoReenvio] = useState(false);
  const [seletorDeReacaoAberto, setSeletorDeReacaoAberto] = useState(false);
  const [reacoesFrequentes, setReacoesFrequentes] = useState(REACOES_INICIAIS);
  const reacaoPendente = useRef(false);
  const enviarReacao = async (emoji: string) => {
    if (!onReagir || reacaoPendente.current) return;
    reacaoPendente.current = true;
    try {
      await onReagir(emoji);
      setReacoesFrequentes(registrarReacao(emoji));
    } finally {
      reacaoPendente.current = false;
    }
  };
  const salvandoEdicao = useRef(false);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const abrindoEdicao = useRef(false);
  const [agoraLocal, setAgoraLocal] = useState(() => Date.now());
  useEffect(() => {
    // Quem recebe `agora` por prop já é atualizado pelo dono da tela.
    if (agoraDaTela) return;
    const timer = setInterval(() => setAgoraLocal(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [agoraDaTela]);
  const agora = agoraDaTela ? agoraDaTela.getTime() : agoraLocal;
  useEffect(() => {
    if (!editando) return;
    // O editor aumenta a altura da última bolha; sem rolar o fio, os botões
    // ficam escondidos atrás da área de resposta até a pessoa usar o mouse.
    editorRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest", inline: "nearest" });
  }, [editando]);
  const localeDaData = useLocaleDeData();
  const t = useT();
  const isOutbound = message.direction === "outbound";
  const time = format(new Date(message.sent_at), "HH:mm", { locale: localeDaData });
  const isFailed = message.status === "failed";
  const hasMedia = Boolean(message.media_url || message.media_storage_path);
  // A retenção marcou `metadata.media_status = 'expired'` (migration 0557) e a
  // poda anulou os DOIS campos — a partir daí `hasMedia` é false e esta mensagem
  // de mídia perde o render. O aviso é o do issue #1534.
  const mediaExpirada = (message.metadata as Record<string, unknown> | null)?.media_status === "expired";
  // O texto do aviso carrega os DIAS que a organização configurou — a 0557
  // guarda `media_retention_days` (já com o piso de 30) junto do marcador,
  // porque a bolha não tem acesso à configuração da organização e "por política"
  // sem o número é uma promessa sem medida. Sem o campo (mensagem marcada por
  // uma versão anterior), o aviso genérico.
  const diasDaRetencao = (() => {
    const meta = message.metadata as Record<string, unknown> | null;
    return typeof meta?.media_retention_days === "number" ? meta.media_retention_days : null;
  })();
  const avisoDeExpiracao =
    diasDaRetencao !== null
      ? t("Mídia apagada pela política de retenção ({n} dias)").replace("{n}", String(diasDaRetencao))
      : t("Mídia apagada pela política de retenção.");
  // #6156 — MÍDIA QUE CHEGOU SEM ARQUIVO. O canal diz que a mensagem é áudio,
  // foto, vídeo, documento ou figurinha, mas a linha não trouxe nem `media_url`
  // nem `media_storage_path` (importação de histórico, arquivo que a plataforma
  // não entregou). Até aqui a bolha caía no caso "sem player e sem expiração" e
  // desenhava SÓ A HORA. O registro existe e o motivo do vão muda o texto: o
  // estado vem de `lib/inbox/midia-ausente.ts`, que também respeita a expiração
  // (essa tem o aviso próprio, com os dias da retenção).
  const estadoSemArquivo = estadoDaMidiaAusente(message);
  const isContact = message.type === "contact";
  // #5302 — A nota de voz da IA sai com `body` = o texto falado e com o mesmo
  // texto como transcrição. Com a transcrição na tela, o corpo seria repetido.
  const corpoRepeteATranscricao = hasMedia && transcricaoDoAudio(message) !== null;
  // Pino com coordenadas: o cartão substitui o corpo, que é só o mesmo link em texto.
  const localizacao = localizacaoDaMensagem(message);
  // Saiu por MODELO aprovado: o balão diz qual e mostra as opções que o cliente
  // recebeu — sem isso, a resposta dele ("Quero mudar algo") ficava solta.
  const porModelo = message.type === "template";
  const botoesDoModelo = porModelo ? lerBotoesDoModelo(message.metadata) : [];
  // Figurinha sem caption: sem moldura de bolha (padrão WhatsApp).
  const isBareSticker = hasMedia && message.type === "sticker" && !message.body;
  // Apagada pelo autor ("apagar para todos"). A linha continua no histórico —
  // sumir com ela deixaria a resposta seguinte respondendo ao nada —, mas o
  // texto do CLIENTE não aparece: mostrá-lo seria expor justamente o que ele
  // pediu para tirar do ar. A régua mora em `lib/messaging/apagada.ts`.
  const apagada = Boolean(message.revoked_at);
  const textoApagadoVisivel = apagada && textoDaApagadaApareceNaInbox(message.direction);
  const ocultaNoCrm = Boolean(message.metadata?.crm_hidden_at);
  const editada = Boolean(message.edited_at) && !apagada;
  const enviadaPeloAtendente = isOutbound && ["user", "crm"].includes(message.sent_via)
    && Boolean(message.external_id) && !apagada
    && ["sent", "delivered", "read"].includes(message.status);
  const podeEditar = enviadaPeloAtendente && message.type === "text" && Boolean(message.body)
    && agora - new Date(message.sent_at).getTime() <= 15 * 60 * 1000;
  const podeApagar = enviadaPeloAtendente && Boolean(onApagar);
  const podeOcultar = !isOutbound && !apagada && Boolean(ocultaNoCrm ? onRestaurar : onOcultar);
  // Encaminhar vale para qualquer mensagem com conteúdo — recebida ou enviada.
  // Só não se encaminha o que foi apagado: o conteúdo saiu do ar de propósito.
  const podeEncaminhar = Boolean(onEncaminhar) && !apagada;
  // RESPONDER CITANDO (#4787): a citação é o CONTEÚDO da mensagem num segundo
  // lugar da tela — e, no envio, uma referência que sai para a plataforma. Se a
  // linha foi apagada, citá-la é (a) mostrar de volta o que saiu do ar e (b)
  // mandar ao canal um id que não existe mais lá. A régua é a MESMA régua de
  // Encaminhar/Reagir/Baixar: o que foi apagado não ganha atalho de volta.
  // O servidor recusa de novo (`citacao_apagada`) — aqui é a tela que não oferece.
  const podeResponder = Boolean(onResponder) && !apagada;
  const podeReagir = Boolean(onReagir) && !apagada && !ocultaNoCrm;
  // Baixar vale para toda mídia que a tela mostra (foto, vídeo, áudio, documento,
  // figurinha). Não para a apagada nem para a oculta: o conteúdo saiu de cena de
  // propósito, e o menu não deve ser o atalho de volta a ele.
  const podeBaixar = hasMedia && !apagada && !ocultaNoCrm;
  const temMenu = Boolean(podeResponder || podeEncaminhar || podeBaixar || (podeEditar && onEditar) || podeApagar || podeOcultar || podeReagir);
  const cartaoDeDocumentoVisivel = hasMedia && message.type === "document"
    && !editando && !apagada && !ocultaNoCrm;
  const reenvio = onReenviar
    ? reenvioDaMensagem(message, { userId: viewerUserId, podeReenviarDeOutros, agora })
    : "nenhum";
  // PULO DA AGENDA (#3848): o fluxo escolheu não enviar porque o contato tem
  // compromisso marcado. A linha do banco carrega `failed` + o código do pulo
  // (é o par que já identifica o caso — ver lib/inbox/pulo-da-agenda.ts), e é
  // aqui que os dois desfechos se separam na tela: falha de verdade continua
  // com "Falhou" e com o botão; pulo ganha selo próprio e NÃO oferece reenvio
  // (a regra é `reenvioDaMensagem`, a mesma da rota — acrescentar um botão aqui
  // seria oferecer um toque que o servidor recusa).
  const pulo = puloDaAgendaDaMensagem(message);
  const puloHref = pulo ? hrefDoCompromisso(pulo) : null;
  // O motivo medido pela guarda muda a frase: horário no futuro, atendimento
  // acontecendo agora e presença sem confirmação são coisas diferentes para
  // quem lê o fio.
  const fraseDoPulo =
    pulo?.motivo === "em_atendimento"
      ? t("O contato está na agenda agora — o fluxo está configurado para não enviar quando isso acontece.")
      : pulo?.motivo === "presenca_pendente"
        ? t("O compromisso do contato já terminou e a presença ainda não foi confirmada — o fluxo está configurado para não enviar quando isso acontece.")
        : t("O contato tem compromisso marcado na agenda — o fluxo está configurado para não enviar quando isso acontece.");
  const paradaSemConexao = message.status === "queued" && Boolean(message.metadata?.queued_reason)
    && !message.metadata?._optimistic;
  // O MOTIVO à vista, e não só no Tooltip: o dedo não abre Tooltip. O texto
  // cru do canal fica fora daqui — ele pode trazer endereço interno do serviço.
  const motivoDaFalha = motivoDaFalhaDaMensagem(message, t);
  const aiGenerated = isAiGeneratedMessage(message.metadata);
  const citations = extractCitations(message.metadata);
  const showCitationButton =
    isOutbound && aiGenerated && (debugCitations ?? false);
  // De quem saiu esta linha. `external_device` é a resposta pelo CELULAR — o
  // operador atendeu pelo WhatsApp do telefone, fora do CRM, e o ingest carimba
  // aqui. Antes isto voltava null para tudo que não fosse IA, e a bolha ficava
  // sem nome: o dono lia a conversa como se tudo tivesse sido digitado no CRM.
  // Os rótulos passam por t() no render (ver dicionario.ts para o espanhol).
  //
  // `'automation'` é a categoria de quem não é pessoa nem IA: regra de
  // automação, texto fixo do follow-up e lembrete de agenda (#652, decidida pelo
  // mantenedor em 16/09). Enquanto ninguém gravava o valor, um ramo aqui seria
  // controle decorativo — a tela oferecendo uma distinção que o motor não fazia.
  // O carimbo vive em `origemDaMensagem` (`app/api/v1/messages/_handler.ts`) e o
  // par é vigiado nas duas direções por tests/unit/rotulo-de-origem-tem-emissor.
  const mensagemInstitucional = ehMensagemInstitucional(message.metadata);
  const senderLabel = (() => {
    if (!isOutbound) return null;
    // #1613: a autoria "em nome de" sobe a MESA. Quem apertou foi o token, mas
    // quem decidiu foi uma pessoa no outro sistema — sem este ramo a conversa
    // leria "Sistema" e perderia quem mandou. Os nomes vêm GRAVADOS na própria
    // linha (`metadata.sent_on_behalf`, escrito pelo handler), porque o balão
    // não faz join: o que não está na linha não aparece em lugar nenhum.
    const emNomeDe = message.sent_on_behalf_of_user_id
      ? (message.metadata?.sent_on_behalf as
          | { user_name?: string | null; token_name?: string | null }
          | undefined)
      : undefined;
    if (emNomeDe) {
      const nome = emNomeDe.user_name?.trim() || t("Atendente");
      // "Fulano · via {token}": só a palavra "via" passa por `t()`; os nomes
      // são dado do operador e saem como cadastrados — traduzir nome próprio é
      // o mesmo erro de #1046.
      return emNomeDe.token_name ? `${nome} · ${t("via")} ${emNomeDe.token_name}` : nome;
    }
    if (message.sent_via === "ai") {
      // #3649: o nome do agente vem GRAVADO na linha, como o de `sent_on_behalf`.
      // Só `ai_actor_name`: é o campo que o handler grava DEPOIS de
      // `input.metadata`, então o cliente não o forja; outro apelido em
      // `metadata` seria entrada do cliente. Sem nome (linha antiga), "IA".
      // "IA" passa por `t()`; o nome do agente sai como cadastrado (#1046).
      const gravado = message.metadata?.ai_actor_name;
      const nome = typeof gravado === "string" ? gravado.trim() : "";
      return nome ? `${t("IA")} · ${nome}` : "IA";
    }
    // A REGRA falou, e não a IA: texto fixo de automação, follow-up ou lembrete
    // de agenda (#652). O ramo passou a existir porque o valor passou a ser
    // gravado — antes dele, um rótulo aqui seria promessa sem dado atrás.
    if (message.sent_via === "automation") return "Automação";
    // A integração falou, a IA não. Sem este ramo a bolha omite a autoria e o
    // dono lê a conversa como se tudo tivesse saído do CRM — que é o defeito do
    // #866 visto de dentro da tela.
    //
    // #5160: o NOME do token viaja GRAVADO na linha (`metadata.integration_actor_name`,
    // escrito pelo handler com a linha de `api_tokens`, nunca com o `metadata`
    // do cliente), porque o balão não faz join. Módulo conectado não grava nome
    // — a identidade dele é o `slug`, não o nome da linha do token — e cai no
    // rótulo genérico. Sem nome (linha antiga, token revogado) também: o
    // rótulo diz o que o `sent_via` garante, sem inventar identificação.
    // "Integração" passa por `t()`; o nome do token sai como cadastrado (#1046).
    if (message.sent_via === "system") {
      const nome = nomeDaIntegracaoDaMensagem(message.metadata);
      const prefixo = mensagemInstitucional ? t("Aviso institucional") : t("Integração");
      return nome ? `${prefixo} · ${nome}` : prefixo;
    }
    if (message.sent_via === "external_device") return "Celular";
    if (message.sent_via === "user" || message.sent_via === "crm") {
      // "Você" exige as DUAS pontas: saber quem lê e saber quem enviou. Falta
      // qualquer uma, o rótulo cai para "Atendente" — que continua dizendo o
      // que `sent_via` de fato garante (um humano, pelo CRM) sem afirmar uma
      // identidade que o dado não sustenta.
      if (viewerUserId != null && message.sent_by_user_id === viewerUserId) return "Você";
      // #4031: com o nome no PAYLOAD (resolvido uma vez por página na rota, que
      // é quem tem service role), o balão diz QUAL pessoa da equipe falou —
      // "Atendente · Andreia", no mesmo formato de "IA · Clara". Sem nome
      // (linha antiga, lookup caído, self-host sem service role), "Atendente":
      // o id continua sendo a verdade, o nome é a cortesia. O nome NUNCA é
      // lido de `metadata` — ali é entrada do cliente, como no #3649.
      const nome = message.sent_by_user_id
        ? primeiroNomeDeQuemEnviou(message.sent_by_user_name)
        : null;
      return nome ? `${t("Atendente")} · ${nome}` : "Atendente";
    }
    return null;
  })();
  // QUEM MANDOU, num grupo. Só faz sentido em mensagem RECEBIDA: uma mensagem
  // que ESTE CRM enviou não tem remetente a descobrir, é sempre o atendente (ou
  // a IA) — e `senderLabel`, acima, já diz quem foi. A leitura do dado bruto é
  // `lerRemetenteDeGrupo` (Task 2): este componente não conhece o formato de
  // `metadata.group_sender`, só o resultado já validado.
  const remetente = !isOutbound ? lerRemetenteDeGrupo(message.metadata) : null;
  // Cada pessoa do grupo tem uma cor fixa no NOME, como no WhatsApp do celular.
  // A apagada fica de fora: ela já foi para o cinza de propósito (ver abaixo).
  const corDoRemetente = remetente && !apagada ? corDoParticipante(remetente) : null;
  // #3566 — AS MENÇÕES do grupo. Em grupo o WhatsApp escreve `@<lid>` no texto,
  // e `metadata.mentions` guarda quem é cada identificador. O corpo GRAVADO
  // continua cru (é o dado do provedor, auditável); a troca acontece aqui, por
  // ocorrência e pelo PRÓPRIO lid — menção repetida resolve cada uma pelo seu, e
  // dois contatos chamados "João" não trocam de lugar. Quem não está no CRM sai
  // com a palavra do dicionário — o LID cru não aparece. O `remetente` acima é o
  // AUTOR da mensagem e nunca vira rótulo de menção (#3566).
  const mencoes = lerMencoesDeGrupo(message.metadata);
  const corpo =
    textoComMencoesResolvidas(message.body, mencoes, {
      palavraDesconhecida: t(PALAVRA_DE_MENCAO_DESCONHECIDA),
    }) ?? "";
  // O anúncio que gerou ESTA mensagem (a ingestão grava em `metadata.anuncio`
  // a mensagem nascida de um clique). Só na recebida: é o cliente que chega
  // pelo anúncio, como o WhatsApp mostra no celular.
  const anuncio = !isOutbound ? lerAnuncioDaMensagem(message.metadata?.anuncio) : null;
  /**
   * #4575 — QUEM É A CITADA, mesmo quando ela não está carregada.
   *
   * O `citada` vem resolvido pela lista que já está na tela. Quando a original
   * é antiga e ficou fora da página carregada, ele vem nulo — e o fio, até
   * aqui, simplesmente desaparecia. Era o defeito registrado na issue: some o
   * trecho E o gesto. Com o id do vínculo (`reply_to_message_id`, que a linha
   * sempre traz) o bloco continua desenhado com um rótulo genérico, e o clique
   * pede ao `ChatThread` que carregue o histórico até ela.
   */
  const idDaCitada = citada?.id ?? message.reply_to_message_id ?? null;

  async function reenviar(confirmado: boolean) {
    if (!onReenviar || ocupado) return;
    setOcupado(true);
    try { await onReenviar(confirmado); setConfirmandoReenvio(false); }
    catch (err) {
      // A rota viu "pode ter chegado" onde a bolha viu "nada saiu": pergunta antes.
      // Os outros erros o hook mostra; a bolha continua com o botão.
      if (err instanceof ApiError && err.code === "confirmacao_necessaria") setConfirmandoReenvio(true);
    }
    finally { setOcupado(false); }
  }

  async function salvarEdicao() {
    const novoTexto = texto.trim();
    if (!onEditar || !novoTexto || salvandoEdicao.current) return;
    // Enter e clique podem chegar antes de React atualizar `ocupado`; o ref
    // impede duas chamadas ao WhatsApp para a mesma edição.
    salvandoEdicao.current = true;
    setOcupado(true);
    try { await onEditar(novoTexto); setEditando(false); }
    catch { /* O hook mostra o erro; manter o texto para nova tentativa. */ }
    finally { salvandoEdicao.current = false; setOcupado(false); }
  }

  // #6156 — TEXTO SEM CORPO NÃO VIRA BALÃO, mas quem decide isso é a MONTAGEM do
  // fio (`lib/inbox/baloes-vazios` → `semBaloesVazios`), não o balão.
  //
  // Esconder a bolha aqui tirava do DOM o `data-message-id` que o "ir até a
  // citada" e a âncora de recuperação procuram: quem citou uma linha vazia
  // clicava e caía em "A mensagem original não está mais na conversa", e a
  // reação ficava sem alvo. O módulo da montagem preserva justamente a linha que
  // tem citação ou reação apontando para ela.

  return (
    <div
      data-search-match={searchMatch || undefined}
      // #4575 — a identidade da mensagem no DOM. É por este atributo que o
      // clique na citação acha o alvo (o `id` do banco é uuid: nenhum
      // caractere precisa de escape em seletor de atributo entre aspas).
      data-message-id={message.id}
      data-destacada={destacada || undefined}
      className={cn(
        "group flex w-full min-w-0 items-center gap-1 px-4 py-1",
        isOutbound ? "justify-end" : "justify-start",
      )}
    >
      <div
        // Identidade, não aparência. O e2e de citação contava bolhas por
        // `[class*='rounded-2xl']`, e qualquer componente novo com a mesma
        // classe utilitária entrava na conta — foi assim que o painel flutuante
        // fez a spec achar que havia mensagem onde não havia (issue #1318).
        data-testid="message-bubble"
        data-dispatch-mode={mensagemInstitucional ? "institutional" : undefined}
        className={cn(
          "relative max-w-[75%] min-w-0 text-sm",
          isBareSticker
            ? "px-0 py-0"
            : cn(
                "rounded-2xl px-3 py-2 shadow-sm",
                temMenu && "pr-8",
                // A área de toque da seta ocupa 48px. O documento precisa
                // terminar antes dela, inclusive quando o cartão encolhe.
                temMenu && cartaoDeDocumentoVisivel && "pointer-coarse:pr-12 pointer-coarse:max-w-[85%]",
                isOutbound
                  ? "rounded-br-sm bg-primary text-primary-foreground"
                  : "rounded-bl-sm bg-muted text-foreground",
              ),
          // O pulo da agenda não é falha: o selo diz isso, e a moldura de erro
          // diria o contrário (#3850).
          isFailed && !pulo && "border border-destructive",
          // Apagada sai das cores da DIREÇÃO e vai para o CINZA: a diferença
          // entre o que foi apagado e o que está vivo tem de ser vista de
          // relance, e o fundo é justamente o que diz de quem é a mensagem —
          // trocá-lo é o ponto.
          apagada && "bg-muted/60 text-muted-foreground ring-1 ring-border",
          // A marca da busca é ANEL, não cor de fundo: o fundo já diz de quem é
          // a mensagem, e trocá-lo apagaria essa leitura justo na bolha achada.
          searchMatch && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
          // #4575 — o "achei" do clique na citação: o MESMO desenho do achado
          // da busca, em cor de destaque e passageiro (quem liga e desliga é o
          // ChatThread). Sem ele o fio rola até a original e ninguém sabe qual
          // bolha era.
          destacada && "ring-2 ring-primary ring-offset-2 ring-offset-background",
          // Espaço para a marca de reação, que fica metade para fora do balão.
          Boolean(reacoes?.length) && "mb-3",
        )}
      >
        {temMenu && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label={t("Opções da mensagem")} disabled={ocupado}
                onClick={() => setReacoesFrequentes(cincoMaisUsados(lerContagens()))}
                className={cn(
                  "absolute right-1 top-1 z-10 rounded-md p-0.5 transition-opacity focus-visible:outline-2 focus-visible:outline-offset-1",
                  // No toque, a área que pega o dedo passa a ~48px sem mudar o desenho:
                  // a setinha é o único caminho para "Responder a esta mensagem".
                  "pointer-coarse:before:absolute pointer-coarse:before:-inset-3.5 pointer-coarse:before:content-['']",
                  "opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100",
                  isOutbound ? "text-primary-foreground hover:bg-primary-foreground/15" : "text-muted-foreground hover:bg-background/70",
                )}>
                <CaretDown size={16} weight="bold" aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align={isOutbound ? "end" : "start"} sideOffset={4}
              onCloseAutoFocus={(event) => {
                if (!abrindoEdicao.current) return;
                // O Radix devolve o foco à setinha ao fechar o menu. Isso rola o
                // fio de volta e esconde o Salvar logo depois de abrir o editor.
                event.preventDefault();
                abrindoEdicao.current = false;
                editorRef.current?.querySelector("textarea")?.focus({ preventScroll: true });
                editorRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest", inline: "nearest" });
              }}>
              {podeResponder && (
                <DropdownMenuItem onSelect={() => onResponder?.(message)}>
                  <ArrowBendUpLeft size={16} aria-hidden />{t("Responder a esta mensagem")}
                </DropdownMenuItem>
              )}
              {podeReagir && reacoesFrequentes.map((emoji) => (
                <DropdownMenuItem key={emoji} aria-label={t("Reagir com {emoji}").replace("{emoji}", emoji)} onSelect={() => void enviarReacao(emoji).catch(() => undefined)}>
                  {emoji}
                </DropdownMenuItem>
              ))}
              {podeReagir && (
                <DropdownMenuItem onSelect={() => setSeletorDeReacaoAberto(true)}>
                  {t("Mais emojis")}
                </DropdownMenuItem>
              )}
              {podeEncaminhar && (
                <DropdownMenuItem onSelect={() => onEncaminhar?.(message)}>
                  <ArrowBendUpRight size={16} aria-hidden />{t("Encaminhar")}
                </DropdownMenuItem>
              )}
              {podeBaixar && (
                <DropdownMenuItem asChild>
                  <a href={mediaDownloadSrc(message.id)} download>
                    <DownloadSimple size={16} aria-hidden />{t("Baixar")}
                  </a>
                </DropdownMenuItem>
              )}
              {podeEditar && onEditar && (
                <DropdownMenuItem onSelect={() => {
                  abrindoEdicao.current = true;
                  setTexto(message.body ?? "");
                  setEditando(true);
                }}>
                  <PencilSimple size={16} aria-hidden />{t("Editar mensagem")}
                </DropdownMenuItem>
              )}
              {podeApagar && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setApagando(true)} className="text-destructive focus:text-destructive">
                    <Trash size={16} aria-hidden />{t("Apagar para todos")}
                  </DropdownMenuItem>
                </>
              )}
              {podeOcultar && (ocultaNoCrm ? onRestaurar : onOcultar) && (
                <DropdownMenuItem onSelect={() => {
                  if (ocultaNoCrm && onRestaurar) void onRestaurar().catch(() => undefined);
                  else setOcultando(true);
                }}>
                  {ocultaNoCrm ? <PencilSimple size={16} aria-hidden /> : <Trash size={16} aria-hidden />}
                  {t(ocultaNoCrm ? "Restaurar no CRM" : "Ocultar no CRM")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {/*
          A CITAÇÃO, dentro da bolha e acima do texto — o fio.

          Mostra de quem era e um trecho. `line-clamp-2` porque serve para
          reconhecer, não para reler: a original está logo acima no histórico.

          #4575 — e o trecho é um BOTÃO: tocar nele leva à mensagem original e
          a destaca por um instante, como no WhatsApp. Quem rola é o
          `ChatThread`; aqui só se avisa QUAL id foi pedido. Vale para as duas
          direções (resposta do cliente e da equipe), porque o gesto é do fio,
          não do autor.
        */}
        {idDaCitada && (
          <CitacaoDaBolha
            aoTocar={onIrParaCitada ? () => onIrParaCitada(idDaCitada) : undefined}
            rotulo={t("Ir para a mensagem citada")}
            className={cn(
              "mb-1 block w-full rounded-md border-l-2 px-2 py-1 text-left text-xs",
              isOutbound
                ? "border-primary-foreground/50 bg-primary-foreground/10"
                : "border-primary bg-background/60",
              // O trecho inteiro é a área de toque — no celular o fio é estreito
              // e o gesto é o ponto do pedido, então não se economiza alvo.
              onIrParaCitada
                ? "cursor-pointer hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-1"
                : "",
            )}
          >
            <span className="block font-medium opacity-80">
              {citada
                ? citada.direction === "outbound" ? t("Você") : t("Cliente")
                : t("Mensagem citada")}
            </span>
            {/*
              A CITADA PODE TER SIDO APAGADA — e aí o texto dela não volta aqui.

              A bolha principal já trata isto (`apagada`, acima): "mostrá-lo
              seria expor justamente o que o cliente pediu para tirar do ar". A
              citação é o mesmo texto, num segundo lugar da tela — sem esta
              linha, o "apagar para todos" do cliente sumia da bolha original e
              continuava legível dentro de cada resposta que a citou. O fio
              permanece (a citação some, não a resposta); o conteúdo, não.
            */}
            <span className={cn("line-clamp-2 wrap-anywhere opacity-70", Boolean(citada?.revoked_at || citada?.metadata?.crm_hidden_at) && "italic")}>
              {!citada
                ? t("Toque para carregar a original")
                : citada.revoked_at
                ? t("Esta mensagem foi apagada")
                : citada.metadata?.crm_hidden_at
                ? t("Mensagem ocultada no CRM")
                : citada.type === "contact"
                ? resolveSharedContact(citada)?.name || t("Contato")
                : citada.body?.trim()
                ? // Link dentro do <button> da citação é HTML inválido (controle
                  // interativo aninhado): o clique no endereço também dispararia
                  // o "ir para a original". Quando a citação é botão, o endereço
                  // sai como texto; quando não há para onde ir, continua link (#4582).
                  onIrParaCitada
                  ? citada.body.trim()
                  : <TextoComLinks texto={citada.body.trim()} />
                : t("(sem texto)")}
            </span>
          </CitacaoDaBolha>
        )}
        {remetente && (
          <p
            className={cn(
              "mb-0.5 text-xs font-medium text-muted-foreground",
              corDoRemetente &&
                "font-semibold text-[color:var(--cor-participante)] dark:text-[color:var(--cor-participante-escuro)]",
            )}
            style={
              corDoRemetente
                ? ({
                    "--cor-participante": corDoRemetente.claro,
                    "--cor-participante-escuro": corDoRemetente.escuro,
                  } as CSSProperties)
                : undefined
            }
          >
            {rotuloDoRemetente(remetente)}
          </p>
        )}
        {senderLabel && (
          <div className="mb-0.5 flex min-w-0 max-w-full items-center gap-1 text-xs font-semibold opacity-80">
            {message.sent_via === "ai" ? (
              <Robot size={10} weight="duotone" aria-hidden />
            ) : null}
            {/*
              `truncate` + `min-w-0` no pai: o rótulo pode ganhar um NOME
              (#4031, "Atendente · Andreia") e o nome vem do cadastro de quem
              usa o sistema, fora do nosso controle. Num fio estreito — a
              gaveta do inbox no celular — o corte é do TEXTO, nunca do balão.
            */}
            <span className="truncate">{senderLabel && t(senderLabel)}</span>
          </div>
        )}

        {editando ? (
          <div ref={editorRef} className="space-y-2">
            <textarea
              aria-label={t("Editar mensagem")}
              value={texto}
              onChange={(event) => setTexto(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  // No toque, a tecla de retorno quebra linha e quem salva é o
                  // botão — a mesma lei do composer (F2). Ctrl/Cmd+Enter salva.
                  const forca = event.ctrlKey || event.metaKey;
                  if (!forca && window.matchMedia?.("(pointer: coarse)").matches) return;
                  event.preventDefault();
                  void salvarEdicao();
                }
              }}
              maxLength={4096}
              className="min-h-20 w-full rounded-md border border-border bg-background p-2 text-base text-foreground md:text-sm"
            />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => setEditando(false)}>{t("Cancelar")}</Button>
              <Button size="sm" disabled={ocupado || !texto.trim()} onClick={() => void salvarEdicao()}>{t("Salvar")}</Button>
            </div>
          </div>
        ) : apagada ? (
          <div className="space-y-1">
            {/* Apagada pelo ATENDENTE (#6413): a linha continua no histórico,
                mas a conversa a mostra recolhida — só o convite "ver", em cinza
                e pequeno. O conteúdo escondido por padrão é o que impede a
                equipe de confundir a bolha apagada com a mensagem corrigida
                que a substituiu. Auditoria e exportação seguem como antes. */}
            {textoApagadoVisivel ? (
              verApagada ? (
                <>
                  <p className="italic leading-snug opacity-80">{t(marcadorDaApagada(message.direction))}</p>
                  {message.body && (
                    <div className="border-t border-current/20 pt-1">
                      <p className="text-xs opacity-70">{t("Visível só aqui no CRM")}</p>
                      <p className="whitespace-pre-wrap wrap-anywhere leading-snug"><TextoComLinks texto={message.body} /></p>
                    </div>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setVerApagada(true)}
                  className="text-left text-xs italic leading-snug text-muted-foreground underline-offset-2 hover:underline"
                >
                  {t("Mensagem apagada · ver")}
                </button>
              )
            ) : (
              <>
                <p className="italic leading-snug opacity-80">{t(marcadorDaApagada(message.direction))}</p>
                {/* Apagada pelo CONTATO: o corpo não vem no payload (#4500). Quem
                    decide se ele aparece é o servidor, ao clique — e o aviso de
                    exclusão CONTINUA acima, porque a mensagem segue apagada. O
                    botão só existe com `texto_retido`: o servidor só manda o sinal
                    quando há corpo guardado E a empresa autorizou algum perfil. */}
                {message.texto_retido === true && (
                  <TextoRetidoDaMensagem mensagemId={message.id} />
                )}
              </>
            )}
          </div>
        ) : ocultaNoCrm ? (
          <p className="whitespace-pre-wrap wrap-anywhere italic leading-snug opacity-60">
            {t("Mensagem ocultada no CRM")}
          </p>
        ) : (
          <>
            {anuncio && <AnuncioCard anuncio={anuncio} compacto className="mb-1.5" />}

            {hasMedia && (
              <div className={cn(message.body && "mb-1")}>
                <MediaRenderer message={message} agora={agora} />
              </div>
            )}

            {estadoSemArquivo && (
              // #6156 — o vão do player não fica em branco: o aviso ocupa o
              // mesmo lugar (e o mesmo tamanho) do aviso de expiração, e o
              // texto muda com o MOTIVO da ausência. Literal por ramo de
              // propósito: `t(variável)` é chave de runtime e a catraca proíbe.
              <div className={cn(message.body && "mb-1")}>
                <MediaUnavailable
                  detalhe={
                    estadoSemArquivo === "trazendo"
                      ? t("Trazendo o arquivo do WhatsApp…")
                      : estadoSemArquivo === "fora_do_crm"
                        ? t("Veja no WhatsApp do celular.")
                        : estadoSemArquivo === "sem_link"
                          ? undefined
                          : t("O arquivo não está no CRM. Veja no WhatsApp do celular.")
                  }
                />
              </div>
            )}

            {!hasMedia && mediaExpirada && (
              <div className={cn(message.body && "mb-1")}>
                <MediaUnavailable detalhe={avisoDeExpiracao} />
              </div>
            )}

            {isContact && !hasMedia && !mediaExpirada && (
              <div className={cn(message.body && isContact && "mb-1")}>
                <ContactCard message={message} />
              </div>
            )}

            {localizacao && <LocationCard localizacao={localizacao} />}

            {porModelo && (
              <div
                data-testid="selo-do-modelo"
                className="mb-1 inline-flex max-w-full items-center gap-1 rounded-sm bg-current/10 px-1.5 py-0.5 text-xs font-medium"
              >
                <FileText size={11} weight="bold" aria-hidden />
                <span className="truncate">
                  {t("Modelo do WhatsApp")}
                  {message.template_name ? ` · ${message.template_name}` : ""}
                </span>
              </div>
            )}

            {message.body && !isContact && !localizacao && !corpoRepeteATranscricao && (
              <p className="whitespace-pre-wrap wrap-anywhere leading-snug"><TextoComLinks texto={corpo} /></p>
            )}

            {botoesDoModelo.length > 0 && (
              // As opções como o cliente as vê: abaixo do texto, uma por linha.
              // Não são clicáveis aqui — quem responde é o cliente, no WhatsApp.
              <ul
                aria-label={t("Opções enviadas ao cliente")}
                className="mt-2 flex flex-col gap-1 border-t border-current/20 pt-2"
              >
                {botoesDoModelo.map((botao, i) => (
                  <li
                    key={`${i}-${botao}`}
                    className="flex items-center justify-center gap-1 rounded-md bg-current/10 px-2 py-1 text-xs font-medium"
                  >
                    <ArrowBendUpLeft size={12} aria-hidden />
                    <span className="wrap-anywhere">{botao}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        <div
          className={cn(
            "mt-1 flex items-center justify-end gap-1 text-xs",
            // O carimbo acompanha o FUNDO: numa bolha apagada (cinza) o
            // `primary-foreground` do envio sumiria — hora e check invisíveis
            // numa bolha que existe justamente para deixar registro.
            apagada || !isOutbound ? "text-muted-foreground" : "text-primary-foreground",
          )}
        >
          {editada && (
            // Ao lado da hora, não no corpo: o texto mostrado JÁ é o novo, e o
            // que falta é avisar que ele mudou. Sem isso, um combinado de preço
            // ou endereço é lido como se sempre tivesse dito aquilo — e a
            // divergência só aparece quando alguém cobra o que não foi.
            <span title={t("O autor editou esta mensagem")}>{t("editada")}</span>
          )}
          <span>{time}</span>
          {showCitationButton && (
            <CitationButton citations={citations} messageId={message.id} />
          )}
          {isOutbound && !isFailed && <AckIndicator status={message.status}
            deliveredAt={message.delivered_at} readAt={message.read_at}
            paradaSemConexao={paradaSemConexao}
            saiSozinha={SAI_SOZINHA_QUANDO_VOLTAR.has(message.sent_via)} t={t} />}
          {isFailed && !pulo && (
            // Provider local: o painel do inbox não tem TooltipProvider ancestral e
            // este Tooltip só monta em mensagem failed — sem o provider, abrir uma
            // conversa com falha de envio derrubava o painel inteiro (error boundary).
            <TooltipProvider delayDuration={200}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex items-center gap-0.5 font-semibold text-destructive">
                    <WarningOctagon size={10} weight="fill" aria-hidden />{" "}
                    {mensagemIncerta(message) ? t("Sem confirmação") : t("Falhou")}
                  </span>
                </TooltipTrigger>
                <TooltipContent>{motivoDaFalha}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
          {pulo && (
            <TooltipProvider delayDuration={200}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    data-testid="selo-pulada-pela-agenda"
                    className="inline-flex items-center gap-0.5 font-semibold"
                  >
                    <CalendarX size={10} weight="bold" aria-hidden /> {t("Pulada pela agenda")}
                  </span>
                </TooltipTrigger>
                <TooltipContent>{fraseDoPulo}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
        </div>
        {(isFailed || reenvio !== "nenhum" || pulo) && (
          <div className="mt-1.5 space-y-1.5 border-t border-current/20 pt-1.5">
            {isFailed && !pulo && <p data-testid="motivo-da-falha" className="text-xs leading-snug">{motivoDaFalha}</p>}
            {pulo && (
              // O pulo não tem botão de reenvio: quem decidiu não enviar foi a
              // escolha do fluxo, e insistir por aqui a furaria em silêncio. A
              // ação é abrir o compromisso que barrou; mandar assim mesmo é
              // mudar a escolha do fluxo ou escrever pelo campo de resposta —
              // a tela diz isso, em vez de esconder a saída.
              <div data-testid="pulo-da-agenda" className="space-y-1">
                <p className="text-xs leading-snug">{fraseDoPulo}</p>
                {pulo.titulo && (
                  <p className="text-xs leading-snug opacity-80">
                    {t("Compromisso: {titulo}").replace("{titulo}", pulo.titulo)}
                  </p>
                )}
                {puloHref && (
                  <Link href={puloHref} className="inline-flex text-xs underline">
                    {t("Abrir compromisso")}
                  </Link>
                )}
                <p className="text-xs leading-snug opacity-70">
                  {t("Para mandar mesmo assim, mude a escolha do fluxo ou escreva pelo campo de resposta.")}
                </p>
              </div>
            )}
            {reenvio !== "nenhum" && (
              <Button size="sm" variant="secondary" disabled={ocupado}
                onClick={() => (reenvio === "confirmar" ? setConfirmandoReenvio(true) : void reenviar(false))}>
                {t("Tentar de novo")}
              </Button>
            )}
          </div>
        )}
        {reacoes?.length ? (
          <span
            role="img"
            data-testid="message-reactions"
            aria-label={reacoes
              .map((r) => t(r.direction === "inbound" ? "Cliente reagiu com {emoji}" : "Atendente reagiu com {emoji}").replace("{emoji}", r.emoji))
              .join(", ")}
            className={cn(
              "absolute -bottom-3 flex items-center gap-0.5 rounded-full border border-border bg-background px-1.5 py-0.5 text-xs leading-none text-foreground shadow-sm",
              isOutbound ? "right-2" : "left-2",
            )}
          >
            {[...new Set(reacoes.map((r) => r.emoji))].join("")}
            {reacoes.length > 1 && <span className="text-xs text-muted-foreground">{reacoes.length}</span>}
          </span>
        ) : null}
      </div>
      <Dialog open={seletorDeReacaoAberto} onOpenChange={setSeletorDeReacaoAberto}>
        <DialogContent className="w-fit max-w-[calc(100vw-2rem)] p-3 sm:max-w-fit">
          <DialogHeader>
            <DialogTitle>{t("Escolha uma reação")}</DialogTitle>
          </DialogHeader>
          {seletorDeReacaoAberto && (
            <Suspense fallback={<Skeleton className="h-[420px] w-[min(352px,calc(100vw-4rem))]" />}>
              <PickerDeReacao
                data={async () => (await import("@emoji-mart/data")).default}
                locale="pt"
                previewPosition="none"
                perLine={colunasDoSeletorDeReacao(window.innerWidth)}
                onEmojiSelect={(e: { native: string }) => {
                  setSeletorDeReacaoAberto(false);
                  void enviarReacao(e.native).catch(() => undefined);
                }}
              />
            </Suspense>
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog open={apagando} onOpenChange={setApagando}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Apagar mensagem para todos?")}</AlertDialogTitle>
            <AlertDialogDescription>{t("O WhatsApp tentará remover esta mensagem também para o cliente.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ocupado}>{t("Cancelar")}</AlertDialogCancel>
            <Button variant="destructive" disabled={ocupado} onClick={async () => {
              if (!onApagar) return;
              setOcupado(true);
              try { await onApagar(); setApagando(false); }
              catch { /* Mantém a confirmação aberta se o canal recusar. */ }
              finally { setOcupado(false); }
            }}>{t("Apagar para todos")}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmandoReenvio} onOpenChange={setConfirmandoReenvio}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Enviar esta mensagem de novo?")}</AlertDialogTitle>
            <AlertDialogDescription>{t("Pode ser que esta mensagem já tenha chegado. Confira no WhatsApp do cliente antes de enviar de novo.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ocupado}>{t("Cancelar")}</AlertDialogCancel>
            <Button disabled={ocupado} onClick={() => void reenviar(true)}>{t("Enviar de novo")}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={ocultando} onOpenChange={setOcultando}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Ocultar esta mensagem no CRM?")}</AlertDialogTitle>
            <AlertDialogDescription>{t("A mensagem continua na conversa do cliente e no registro da empresa. Um gestor pode restaurá-la aqui.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ocupado}>{t("Cancelar")}</AlertDialogCancel>
            <Button variant="destructive" disabled={ocupado} onClick={async () => {
              if (!onOcultar) return;
              setOcupado(true);
              try { await onOcultar(); setOcultando(false); }
              catch { /* O hook já informa a falha; preservar a confirmação. */ }
              finally { setOcupado(false); }
            }}>{t("Ocultar no CRM")}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
