/**
 * O ESTADO DO MENU na conversa e a DECISÃO de cada mensagem — as duas coisas
 * puras desta fatia.
 *
 * ─── Onde o estado mora, e por quê ─────────────────────────────────────────
 *
 * Em `conversations.metadata.menu_de_atendimento`, como o rascunho da ouvidoria
 * (`lib/ouvidoria/whatsapp.ts`): é estado de CONVERSA, não fato de negócio, e a
 * linha da conversa já existe em toda mensagem que chega. Nenhuma migration, e
 * o Inbox já projeta esse jsonb. Toda escrita faz read-modify-write preservando
 * as outras chaves — `metadata` é compartilhado com a tela.
 *
 * ─── A JANELA DE 24 H, E O QUE ELA NÃO FAZ MAIS ────────────────────────────
 *
 * Estado velho EXPIRA. Sem isso, um cliente que abriu o menu e sumiu deixaria a
 * conversa presa: quando voltasse três dias depois, a mensagem dele seria lida
 * como resposta à opção 2 de uma lista que ele não tem mais na tela.
 *
 * O que a validade NÃO decide é se o menu volta. Ela só diz que o estado não
 * vale mais como ESPERA — vencido, o que o cliente escreveu não é uma escolha.
 * Quem decide se o menu entra é o critério abaixo, e ele é o do texto do módulo
 * (`/admin/sistema`): "a primeira mensagem de uma conversa sem dono". Renovar o
 * estado a cada mensagem faria o menu reaparecer no meio de um atendimento vivo,
 * que é exatamente a queixa do mantenedor (#4636).
 *
 * ─── O CRITÉRIO: O ATENDIMENTO AINDA NÃO COMEÇOU ───────────────────────────
 *
 * `atendimentoJaComecou` entra pronto (a leitura é de `atender.ts`, que é quem
 * fala com o banco) e significa "a empresa já escreveu nesta conversa". Sem
 * saída anterior, o menu é a entrada; com qualquer saída — o próprio menu, uma
 * resposta da IA, uma mensagem de gente —, o atendimento é um diálogo em
 * andamento e o menu não tem o que apresentar de novo.
 *
 * É PURA, como o resto deste arquivo: quem lê `conversations.last_outbound_at` é
 * o chamador, e a decisão continua sem relógio escondido.
 *
 * ─── A decisão é PURA, e é o coração da fatia ───────────────────────────────
 *
 * `decidirPassoDoMenu` recebe o texto, o estado e o menu e devolve o que fazer.
 * Nenhum banco, nenhum relógio escondido (`agora` é parâmetro). É o que torna
 * os quatro caminhos exigidos pela issue — fila, arquivo, opção inválida e flag
 * desligada — testáveis sem dublê de transporte, e o que garante que "opção
 * inválida" não vire laço: o passo é sempre para a FRENTE (repetir → humano).
 *
 * `enviar_menu` quer dizer "esta mensagem PEDE o menu", e não "o menu sai": quem
 * manda é quem TOMA A POSSE dele no banco, numa escrita condicional, para que
 * duas entradas simultâneas da mesma conversa não mandem duas listas (#5137).
 * A decisão continua pura; o desempate é da porta (`tomaPosse` em
 * `portasDoMenu`).
 */
import { MOTIVO_PAUSA_HUMANA, MOTIVO_PAUSA_INTEGRACAO } from "@/lib/conversations/motivos-de-pausa";
import { opcaoPeloNumero, type MenuSemIa, type OpcaoDoMenu } from "./modelo";

/** A chave do estado dentro de `conversations.metadata`. */
export const CHAVE_NO_METADATA = "menu_de_atendimento";

/**
 * Depois disto, o menu em espera não vale mais COMO ESPERA: o que o cliente
 * escreveu não é resposta a uma lista que ele não tem mais na tela. Não é o que
 * decide se o menu volta — quem decide é `atendimentoJaComecou`.
 */
export const VALIDADE_DO_ESTADO_MS = 24 * 60 * 60 * 1000;

/**
 * `aguardando` — o menu foi enviado e a próxima mensagem é a escolha;
 * `repetiu`   — o cliente respondeu algo que não é opção e o menu foi repetido
 *               UMA vez (a próxima resposta inválida cai para humano);
 * `concluido` — a escolha foi aplicada; a conversa segue o caminho normal.
 */
export type SituacaoDoMenu = "aguardando" | "repetiu" | "concluido";

export interface EstadoDoMenu {
  estado: SituacaoDoMenu;
  /** ISO — o relógio da última transição, base da janela de 24 h. */
  atualizado_em: string;
  /** Quantas vezes o menu já foi repetido nesta espera. `1` = já repetiu. */
  repeticao: number;
  /**
   * A mensagem que PROVOCOU este estado. É o que impede a reentrega do webhook
   * (o provedor reenvia o mesmo evento quando a resposta demora) de ser lida
   * como resposta do cliente ao menu que ela mesma acabou de receber.
   */
  ultima_mensagem_id?: string | null;
  /** Por que concluiu — rastro para o log e para quem investiga depois. */
  desfecho?: string;
  /**
   * O `service_started_at` do atendimento em que este estado nasceu. Só é
   * gravado com `voltar_apos_fechamento` ligado, e é o que diz se o estado é
   * deste atendimento ou do anterior sem comparar o relógio do servidor com o do
   * provedor do canal (`service_started_at` pode vir do `sent_at` da mensagem).
   */
  atendimento?: string;
  /**
   * A marca do silêncio herdado que o menu conduz por cima
   * (`marcaDoSilencioHerdado`). Gravada na posse; nas mensagens seguintes o
   * menu só ignora o silêncio se a marca ainda bater.
   */
  silencio_herdado?: string;
}

const SITUACOES: readonly SituacaoDoMenu[] = ["aguardando", "repetiu", "concluido"];

function objeto(valor: unknown): Record<string, unknown> | null {
  return valor !== null && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : null;
}

/**
 * O estado gravado na conversa, ou `null` (nunca houve, expirou ou é lixo).
 *
 * Não lança: jsonb é escrito por fora e um estado torto não pode derrubar a
 * ingestão — torto é o mesmo que ausente, e o menu é enviado de novo. Quem paga
 * a conta dessa equivalência é a POSSE, que precisa casar com a chave morta e
 * não só com a ausente (#5327): ver `estadoDescartadoDoMenu`, abaixo.
 */
export function lerEstadoDoMenu(
  metadata: unknown,
  agora: Date = new Date(),
  validadeMs: number = VALIDADE_DO_ESTADO_MS,
): EstadoDoMenu | null {
  const bruto = objeto(objeto(metadata)?.[CHAVE_NO_METADATA]);
  if (!bruto) return null;

  const estado = bruto.estado;
  if (typeof estado !== "string" || !SITUACOES.includes(estado as SituacaoDoMenu)) return null;

  const atualizadoEm = bruto.atualizado_em;
  if (typeof atualizadoEm !== "string") return null;
  const quando = Date.parse(atualizadoEm);
  if (!Number.isFinite(quando)) return null;
  if (agora.getTime() - quando > validadeMs) return null;

  const repeticao = typeof bruto.repeticao === "number" && Number.isInteger(bruto.repeticao) && bruto.repeticao >= 0
    ? bruto.repeticao
    : 0;

  return {
    estado: estado as SituacaoDoMenu,
    atualizado_em: atualizadoEm,
    repeticao,
    ...(typeof bruto.ultima_mensagem_id === "string" || bruto.ultima_mensagem_id === null
      ? { ultima_mensagem_id: bruto.ultima_mensagem_id as string | null }
      : {}),
    ...(typeof bruto.desfecho === "string" ? { desfecho: bruto.desfecho } : {}),
    ...(typeof bruto.atendimento === "string" ? { atendimento: bruto.atendimento } : {}),
    ...(typeof bruto.silencio_herdado === "string" ? { silencio_herdado: bruto.silencio_herdado } : {}),
  };
}

/**
 * O `metadata` da conversa com o estado do menu trocado, preservando as demais
 * chaves. `null` remove a chave (volta a ser conversa sem menu).
 */
export function comEstadoDoMenu(
  metadata: unknown,
  estado: EstadoDoMenu | null,
): Record<string, unknown> {
  const atual = objeto(metadata) ?? {};
  if (estado === null) {
    const { [CHAVE_NO_METADATA]: _descartado, ...resto } = atual;
    return resto;
  }
  return { ...atual, [CHAVE_NO_METADATA]: estado };
}

/**
 * O corte da validade como INSTANTE: carimbo anterior a ele está vencido.
 *
 * É o MESMO corte que `lerEstadoDoMenu` aplica (`agora - validadeMs`), exposto
 * para que a posse o consulte no banco. Sem isso a posse teria de adivinhar a
 * janela, e as duas voltariam a discordar (#5327).
 */
export function limiteDeValidade(
  agora: Date,
  validadeMs: number = VALIDADE_DO_ESTADO_MS,
): string {
  return new Date(agora.getTime() - validadeMs).toISOString();
}

/**
 * O estado que a LEITURA descartou, na forma que a POSSE sabe casar no BANCO.
 *
 * `lerEstadoDoMenu` diz "sem estado" para a chave torta e para a chave vencida,
 * e `decidirPassoDoMenu` então pede `enviar_menu`. A posse, porém, não pode
 * gravar por cima de uma chave que EXISTE sem uma condição que o banco avalie —
 * e a condição não pode ser o valor lido (o texto que o PostgREST compara é o
 * que o Postgres serializa, não o que o JavaScript monta). São duas formas, e
 * são exatamente as duas que a decisão de cima nomeia:
 *
 *   `sem_carimbo` — a chave existe mas não há `atualizado_em` de texto, o que o
 *                   banco vê como `... ->> atualizado_em IS NULL`. Cobre a
 *                   chave que não é objeto, o objeto sem carimbo e o carimbo de
 *                   outro tipo;
 *   `vencido`     — o carimbo é anterior ao corte (`... < limiteDeValidade`).
 *
 * `null` = não há chave morta a casar: ou a chave não existe (a posse já casa
 * pela ausência) ou existe um estado VIVO (a posse não deve casar). Também é
 * `null` para o carimbo ILEGÍVEL (texto que não é data), e aí NÃO há conserto
 * aqui: nenhuma das duas condições do banco o reconhece, a posse continua
 * recusando e aquela conversa precisa de correção no `metadata` — declarado no
 * PR como o que ficou de fora.
 *
 * `de_outro_atendimento` é a terceira forma, e quem a nomeia é
 * `lerRetornoDoCliente`: o estado está vivo, mas é do atendimento que já foi
 * fechado. A posse casa com o carimbo exato que foi lido.
 */
export type EstadoDescartado = "sem_carimbo" | "vencido" | "de_outro_atendimento";

export function estadoDescartadoDoMenu(
  metadata: unknown,
  agora: Date = new Date(),
  validadeMs: number = VALIDADE_DO_ESTADO_MS,
): EstadoDescartado | null {
  if (lerEstadoDoMenu(metadata, agora, validadeMs) !== null) return null;

  const chave = objeto(metadata)?.[CHAVE_NO_METADATA];
  if (chave === null || chave === undefined) return null;
  const bruto = objeto(chave);
  if (!bruto) return "sem_carimbo";

  const carimbo = bruto.atualizado_em;
  if (typeof carimbo !== "string") return "sem_carimbo";
  const quando = Date.parse(carimbo);
  if (!Number.isFinite(quando)) return null;
  return quando < agora.getTime() - validadeMs ? "vencido" : null;
}

/** Os carimbos da conversa que dizem em que atendimento ela está. */
export interface CarimbosDoAtendimento {
  metadata?: unknown;
  bot_silenced_until?: string | null;
  last_handoff_reason?: string | null;
  last_outbound_at?: string | null;
  last_handoff_at?: string | null;
  service_started_at?: string | null;
  service_closed_at?: string | null;
}

/** O cliente voltou depois de um atendimento fechado: o que é deste e o que é do anterior. */
export interface RetornoDoCliente {
  /** `service_started_at` do atendimento atual, para carimbar o estado. */
  atendimento: string;
  /** Nem a empresa escreveu nem o menu atuou NESTE atendimento. */
  primeiraMensagem: boolean;
  /** O estado gravado é deste atendimento (e não do que foi fechado). */
  estadoEDesteAtendimento: boolean;
  /**
   * O silêncio da IA veio de uma passagem do atendimento ANTERIOR. A reabertura
   * o conserva (`fn_service_inbound`), e ele fica de pé enquanto o menu conduz:
   * o menu só o ignora, e quem o levanta é a passagem para a fila, que o regrava
   * (sem isso ela seria recusada por `nao_elegivel`).
   */
  silencioDoAnterior: boolean;
}

/**
 * A IMPRESSÃO do silêncio em vigor: o valor e os dois campos da passagem que
 * anda com ele. PURA. `null` = não há silêncio.
 *
 * O valor sozinho não serve: uma pausa nova também grava `infinity`. Quem pausa
 * por cima muda um dos três (a pausa pela tela ou por token troca
 * `last_handoff_reason`; a do atendimento manual, `last_handoff_at`; o teto de
 * respostas, o valor), e a marca deixa de bater: o menu para de ignorar o
 * silêncio e a conversa fica calada.
 *
 * Uma pausa explícita que encontra a linha já com o motivo de pausa não muda
 * nada que a linha guarde; ela não chega a este ponto porque
 * `lerRetornoDoCliente` nunca trata pausa explícita como silêncio do anterior.
 *
 * Limites conhecidos — os dois pedem o instante do silêncio, que a tabela não
 * tem (#7004: carimbo "silenciado em" na conversa):
 *   - a resposta de quem NÃO é o dono numa conversa já em `infinity` não
 *     escreve nenhum dos três campos, e a marca continua batendo. Pior caso: o
 *     menu se repete uma vez ou manda a conversa para a fila — a IA fica calada
 *     o tempo todo;
 *   - a corrida de milissegundos entre a leitura que o menu faz e o
 *     `triggerHandoff`: uma pausa que caia nesse intervalo não é vista, e a
 *     conversa vai para a fila ainda calada.
 */
export function marcaDoSilencioHerdado(conversa: CarimbosDoAtendimento): string | null {
  const silencio = conversa.bot_silenced_until ?? null;
  if (silencio === null) return null;
  return JSON.stringify([silencio, conversa.last_handoff_at ?? null, conversa.last_handoff_reason ?? null]);
}

function instante(valor: string | null | undefined): number | null {
  if (typeof valor !== "string") return null;
  const quando = Date.parse(valor);
  return Number.isFinite(quando) ? quando : null;
}

/**
 * O cliente que VOLTA: a conversa já foi fechada e reaberta. PURA.
 *
 * `null` = a conversa nunca foi fechada, ou os carimbos não provam a reabertura.
 * Nesse caso vale a régua de sempre ("a empresa nunca escreveu nesta conversa").
 */
export function lerRetornoDoCliente(conversa: CarimbosDoAtendimento): RetornoDoCliente | null {
  const inicio = instante(conversa.service_started_at);
  const fechamento = instante(conversa.service_closed_at);
  if (inicio === null || fechamento === null || inicio < fechamento) return null;

  // Sem validade de propósito: um estado vencido DESTE atendimento continua
  // provando que o menu já atuou nele.
  const estado = lerEstadoDoMenu(conversa.metadata, new Date(inicio), Number.POSITIVE_INFINITY);
  const estadoEDesteAtendimento =
    estado !== null &&
    (estado.atendimento !== undefined
      ? instante(estado.atendimento) === inicio
      : Date.parse(estado.atualizado_em) >= inicio);

  const saida = instante(conversa.last_outbound_at);
  const passagem = instante(conversa.last_handoff_at);
  return {
    atendimento: conversa.service_started_at as string,
    primeiraMensagem: !estadoEDesteAtendimento && (saida === null || saida < inicio),
    estadoEDesteAtendimento,
    // A pausa explícita (tela ou token) troca o motivo e conserva o
    // `last_handoff_at` antigo: o carimbo da passagem sozinho a confundiria com
    // a passagem do atendimento anterior, e o menu falaria por cima dela.
    silencioDoAnterior:
      passagem !== null &&
      passagem < inicio &&
      conversa.last_handoff_reason !== MOTIVO_PAUSA_HUMANA &&
      conversa.last_handoff_reason !== MOTIVO_PAUSA_INTEGRACAO,
  };
}

/**
 * O que fazer com ESTA mensagem. Um passo só, sempre para a frente:
 *
 *   fora_do_menu      → a mensagem não é do menu (flag desligada, menu inválido,
 *                       menu já concluído, ou conversa que nunca viu o menu e
 *                       chega depois de concluído). É o caminho de hoje;
 *   enviar_menu       → primeira mensagem: manda o gatilho e passa a esperar;
 *   escolher          → a resposta é uma opção válida;
 *   repetir           → resposta inválida na PRIMEIRA tentativa: repete uma vez;
 *   cair_para_humano  → resposta inválida na segunda: o cliente não está
 *                       conseguindo escolher, e insistir com ele é pior que
 *                       passar para uma pessoa.
 */
export type PassoDoMenu =
  | { kind: "fora_do_menu"; motivo: string }
  | { kind: "reentrega" }
  | { kind: "enviar_menu" }
  | { kind: "escolher"; opcao: OpcaoDoMenu; posicao: number }
  | { kind: "repetir" }
  | { kind: "cair_para_humano"; motivo: "opcao_invalida" };

export interface EntradaDaDecisao {
  menu: MenuSemIa | null;
  estado: EstadoDoMenu | null;
  texto: string | null | undefined;
  /** A mensagem que chegou AGORA — comparada com a que criou o estado. */
  messageId?: string | null;
  /**
   * A empresa JÁ escreveu nesta conversa (`conversations.last_outbound_at`)? Com
   * `voltar_apos_fechamento`, a pergunta é sobre o atendimento ATUAL
   * (`lerRetornoDoCliente`), e não sobre a vida inteira da conversa.
   *
   * Obrigatório de propósito: um chamador novo que esqueça de dizer não compila,
   * em vez de mandar o menu para todo mundo. `false` é "primeira mensagem" — a
   * única situação em que o menu entra (#4636).
   */
  atendimentoJaComecou: boolean;
}

/**
 * Decide o passo. PURA: nenhum acesso a banco, nenhum `Date.now()`.
 *
 * A ordem das perguntas é a regra: primeiro "existe menu ligado?", depois "a
 * conversa já concluiu?", e só então "o que o cliente respondeu". Inverter o
 * primeiro par faria uma conversa com menu concluído voltar a receber o menu
 * quando a configuração fosse reaberta.
 */
export function decidirPassoDoMenu({
  menu,
  estado,
  texto,
  messageId = null,
  atendimentoJaComecou,
}: EntradaDaDecisao): PassoDoMenu {
  if (!menu || menu.ativa !== true) return { kind: "fora_do_menu", motivo: "menu_desligado" };

  // SEM ESTADO = "nunca recebeu o menu" OU "o estado venceu". Quem separa os
  // dois é o ATENDIMENTO, não o relógio: enquanto a empresa não escreveu nada,
  // esta é a primeira mensagem e o menu é a entrada; com qualquer saída
  // anterior, o diálogo já começou e o menu NÃO volta — nem 24 h depois da
  // escolha do arquivo, nem no dia em que o módulo é ligado numa conversa viva.
  if (estado === null) {
    return atendimentoJaComecou
      ? { kind: "fora_do_menu", motivo: "atendimento_ja_comecou" }
      : { kind: "enviar_menu" };
  }

  // REENTREGA: o provedor reenvia o mesmo evento quando a resposta demora. Se o
  // estado foi criado por ESTA mensagem, ela já foi tratada — sem esta saída, a
  // mensagem que RECEBEU o menu seria lida como resposta a ele.
  if (messageId !== null && estado.ultima_mensagem_id === messageId) {
    return { kind: "reentrega" };
  }

  if (estado.estado === "concluido") return { kind: "fora_do_menu", motivo: "menu_concluido" };

  const opcao = opcaoPeloNumero(menu, texto);
  if (opcao) {
    return { kind: "escolher", opcao, posicao: menu.opcoes.indexOf(opcao) + 1 };
  }

  // Já repetiu uma vez: NÃO repete de novo. É aqui que o laço morre — sem este
  // ramo, "bom dia", "oi", "2?" e qualquer coisa fora da lista fariam o cliente
  // receber o menu para sempre.
  if (estado.estado === "repetiu" || estado.repeticao >= 1) {
    return { kind: "cair_para_humano", motivo: "opcao_invalida" };
  }
  return { kind: "repetir" };
}

/** O estado de quem acabou de receber o menu (ou de quem o recebeu de novo). */
export function estadoAguardando(agora: Date, messageId: string | null = null): EstadoDoMenu {
  return {
    estado: "aguardando",
    atualizado_em: agora.toISOString(),
    repeticao: 0,
    ultima_mensagem_id: messageId,
  };
}

/** O estado de quem errou a primeira resposta: o menu foi repetido UMA vez. */
export function estadoRepetiu(agora: Date, messageId: string | null = null): EstadoDoMenu {
  return {
    estado: "repetiu",
    atualizado_em: agora.toISOString(),
    repeticao: 1,
    ultima_mensagem_id: messageId,
  };
}

/** O estado terminal: a escolha foi aplicada (ou o menu caiu para humano). */
export function estadoConcluido(
  agora: Date,
  desfecho: string,
  messageId: string | null = null,
): EstadoDoMenu {
  return {
    estado: "concluido",
    atualizado_em: agora.toISOString(),
    repeticao: 0,
    ultima_mensagem_id: messageId,
    desfecho,
  };
}
