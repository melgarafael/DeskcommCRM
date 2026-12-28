/**
 * Confirmação de presença no lembrete de agendamento (#5147).
 *
 * O lembrete já sai por compromisso (`agenda-reminder`); esta é a parte PURA da
 * fatia que devolve ao compromisso a resposta do cliente nos dois botões
 * ("Confirmo" / "Não vou poder ir"):
 *
 *   - o payload que viaja no botão carrega o ID do compromisso e a resposta,
 *     então a resposta nunca depende de "qual é o próximo agendamento do
 *     contato" — é o compromisso CERTO ou nada;
 *   - o estado vive em `calendar_appointments.presence_confirmation`
 *     (`sem_resposta` → `aguardando` → `confirmada`/`recusada`), separado de
 *     `status` (presença ≠ cancelamento do compromisso);
 *   - a resposta mais recente vale, inclusive quando o cliente muda de ideia
 *     depois de um lembrete seguinte; tocar o MESMO botão de novo (reentrega ou
 *     toque duplo) não reescreve nem dispara efeito duas vezes.
 *
 * Sem imports de propósito: é aqui que mora a decisão, e assim o teste do
 * fluxo roda como cerca, sem banco nem transporte.
 */

export type RespostaDePresenca = "sim" | "nao";
export type EstadoDePresenca = "sem_resposta" | "aguardando" | "confirmada" | "recusada";

export const ESTADOS_DE_PRESENCA: readonly EstadoDePresenca[] = [
  "sem_resposta",
  "aguardando",
  "confirmada",
  "recusada",
];

/** Rótulos padrão dos dois botões (a issue pede estes dois, em português). */
export const ROTULO_CONFIRMO = "Confirmo";
export const ROTULO_NAO_VOU = "Não vou poder ir";

export interface BotaoDoLembrete {
  id: string;
  title: string;
}

export interface PayloadDePresenca {
  appointmentId: string;
  resposta: RespostaDePresenca;
}

const PREFIXO_DO_PAYLOAD = "agenda:presenca:";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Payload do botão de resposta rápida/ID do botão interativo. */
export function payloadDaPresenca(appointmentId: string, resposta: RespostaDePresenca): string {
  return `${PREFIXO_DO_PAYLOAD}${appointmentId}:${resposta}`;
}

/**
 * Lê o payload SÓ quando ele tem o formato do lembrete. Botão de outro fluxo
 * (`payload` qualquer do template, ou ID de outro botão) volta `null` e segue o
 * caminho de sempre — o payload não sequestra respostas que não são nossas.
 */
export function lerPayloadDaPresenca(valor: string | null | undefined): PayloadDePresenca | null {
  if (typeof valor !== "string") return null;
  if (!valor.startsWith(PREFIXO_DO_PAYLOAD)) return null;
  const resto = valor.slice(PREFIXO_DO_PAYLOAD.length);
  const separador = resto.lastIndexOf(":");
  if (separador <= 0) return null;
  const appointmentId = resto.slice(0, separador);
  const resposta = resto.slice(separador + 1);
  if (!UUID.test(appointmentId)) return null;
  if (resposta !== "sim" && resposta !== "nao") return null;
  return { appointmentId, resposta };
}

/** Os dois botões do lembrete, na ordem: confirmar primeiro. */
export function botoesDoLembrete(
  appointmentId: string,
  rotulos: { confirmo?: string; naoVou?: string } = {},
): BotaoDoLembrete[] {
  return [
    { id: payloadDaPresenca(appointmentId, "sim"), title: rotulos.confirmo ?? ROTULO_CONFIRMO },
    { id: payloadDaPresenca(appointmentId, "nao"), title: rotulos.naoVou ?? ROTULO_NAO_VOU },
  ];
}

/**
 * Componentes de botão do modelo (Cloud API) com `payload` dinâmico por
 * resposta rápida: é o que faz o botão aprovado do modelo carregar o ID do
 * compromisso DESTE envio. Índice = ordem dos botões QUICK_REPLY do modelo.
 */
export function componentesDeBotoesDoLembrete(
  appointmentId: string,
): Array<{
  type: "button";
  sub_type: "quick_reply";
  index: string;
  parameters: Array<{ type: "payload"; payload: string }>;
}> {
  return botoesDoLembrete(appointmentId).map((b, index) => ({
    type: "button" as const,
    sub_type: "quick_reply" as const,
    index: String(index),
    parameters: [{ type: "payload" as const, payload: b.id }],
  }));
}

/**
 * Quantos botões de resposta rápida o modelo aprovado tem. Sem dois, o modelo
 * não recebe os payloads (a Meta recusaria o componente) e o lembrete sai sem
 * confirmação — por isso quem chama confere antes de pedir.
 */
export function botoesDeRespostaRapidaDoModelo(components: unknown): number {
  if (!Array.isArray(components)) return 0;
  let total = 0;
  for (const componente of components) {
    if (!componente || typeof componente !== "object") continue;
    const c = componente as { type?: unknown; buttons?: unknown };
    if (String(c.type ?? "").toUpperCase() === "BUTTONS" && Array.isArray(c.buttons)) {
      for (const b of c.buttons) {
        if (!b || typeof b !== "object") continue;
        const tipo = String((b as { type?: unknown }).type ?? "").toUpperCase();
        if (tipo === "QUICK_REPLY") total += 1;
      }
    }
  }
  return total;
}

export interface CompromissoDePresenca {
  id: string;
  organizationId: string;
  contactId: string | null;
  status: string;
  startsAt: string;
  presenceConfirmation: EstadoDePresenca;
}

export interface RepositorioDePresenca {
  lerCompromisso(organizationId: string, appointmentId: string): Promise<CompromissoDePresenca | null>;
  gravarResposta(args: {
    organizationId: string;
    appointmentId: string;
    contactId: string;
    de: EstadoDePresenca;
    para: "confirmada" | "recusada";
    respondidoEm: Date;
  }): Promise<boolean>;
}

export type MotivoSemCaptura =
  | "payload_invalido"
  | "compromisso_nao_encontrado"
  | "compromisso_de_outro_contato"
  | "compromisso_encerrado"
  | "lembrete_vencido"
  | "resposta_repetida";

export type DesfechoDePresenca =
  | {
      capturada: true;
      compromissoId: string;
      estado: "confirmada" | "recusada";
      /** `true` quando já havia resposta terminal e esta a substituiu. */
      mudouDeIdeia?: boolean;
    }
  | { capturada: false; motivo: MotivoSemCaptura; estado?: EstadoDePresenca };

/**
 * Decide e grava a resposta de presença no compromisso certo.
 *
 * Ordem das recusas: payload → compromisso da organização → do mesmo contato →
 * ainda aberto → ainda não começou → mesma resposta já gravada. O `de`/`para`
 * vai no UPDATE (CAS): duas entregas simultâneas não gravam duas vezes, e quem
 * perde a corrida recebe `resposta_repetida` sem efeito. Resposta terminal
 * diferente da nova NÃO é recusa: o cliente mudou de ideia e a nova vale.
 */
export async function registrarRespostaDePresenca(
  repo: RepositorioDePresenca,
  input: {
    organizationId: string;
    contactId: string;
    payload: string | null | undefined;
    respondidoEm: Date;
  },
): Promise<DesfechoDePresenca> {
  const lido = lerPayloadDaPresenca(input.payload);
  if (!lido) return { capturada: false, motivo: "payload_invalido" };

  const compromisso = await repo.lerCompromisso(input.organizationId, lido.appointmentId);
  if (!compromisso) return { capturada: false, motivo: "compromisso_nao_encontrado" };
  if (compromisso.contactId !== input.contactId) {
    return { capturada: false, motivo: "compromisso_de_outro_contato" };
  }
  if (compromisso.status !== "pending" && compromisso.status !== "confirmed") {
    return { capturada: false, motivo: "compromisso_encerrado" };
  }
  if (new Date(compromisso.startsAt).getTime() <= input.respondidoEm.getTime()) {
    return { capturada: false, motivo: "lembrete_vencido" };
  }

  const atual = compromisso.presenceConfirmation;
  const para = lido.resposta === "sim" ? "confirmada" : "recusada";
  const terminal = atual === "confirmada" || atual === "recusada";
  if (terminal && atual === para) {
    return { capturada: false, motivo: "resposta_repetida", estado: atual };
  }

  const gravou = await repo.gravarResposta({
    organizationId: input.organizationId,
    appointmentId: compromisso.id,
    contactId: input.contactId,
    de: atual,
    para,
    respondidoEm: input.respondidoEm,
  });
  if (!gravou) {
    // Alguém gravou entre a leitura e o UPDATE: a resposta concorrente venceu.
    return { capturada: false, motivo: "resposta_repetida" };
  }
  return {
    capturada: true,
    compromissoId: compromisso.id,
    estado: para,
    ...(terminal ? { mudouDeIdeia: true } : {}),
  };
}

/** Linha do banco (texto) → estado conhecido; valor inesperado cai em `sem_resposta`. */
export function normalizarEstadoDePresenca(valor: unknown): EstadoDePresenca {
  return typeof valor === "string" && (ESTADOS_DE_PRESENCA as readonly string[]).includes(valor)
    ? (valor as EstadoDePresenca)
    : "sem_resposta";
}

/** Estado inicial de presença que o lembrete grava ao sair com os botões. */
export function estadoAposEnviarLembreteComBotoes(atual: EstadoDePresenca): EstadoDePresenca {
  return atual === "sem_resposta" ? "aguardando" : atual;
}
