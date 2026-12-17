/**
 * POR QUE O PAREAMENTO DE VOZ TERMINOU — o motivo, nomeado, sem inventar causa.
 *
 * ═══ O DEFEITO QUE ESTE MÓDULO EXISTE PARA MATAR ═══
 *
 * Quando o WhatsApp RECUSA a versão do cliente embutido no serviço de voz, o
 * whatsmeow encerra o canal de QR no evento `err-client-outdated` e o serviço
 * (imagem `desklabs-opensource/wacalls`, 18/11) traduz isso para
 * `auth-state {state:"logged_out", paired:false}` — o MESMO estado do "código
 * venceu". Sem código nenhum gerado antes, a tela ficava em "Preparando o
 * código…" para sempre e `channel_sessions.status` parava em `STARTING`: um
 * pareamento morto com cara de pareamento em andamento.
 *
 * ═══ O QUE O SERVIÇO MANDA, MEDIDO NO FONTE (a6f66b9, imagem de 18/11) ═══
 *
 * `internal/app/events/broker.go` define `AuthSnapshot{State, Paired, QR}` — e
 * só isso vai no evento (`EmitAuthState`). O nome do evento do whatsmeow
 * (`err-client-outdated`) e o texto do erro ("Client outdated (405)") ficam no
 * LOG do serviço de voz, não no stream. Por isso:
 *
 *   - o motivo `client_outdated` só aparece quando o texto chega (campo
 *     opcional lido abaixo). É o que fará a tela nomear a recusa no dia em que
 *     o serviço passar a repassar o erro — sem outra mudança aqui;
 *   - hoje, sem texto, o motivo honesto é `sem_codigo`: o serviço encerrou o
 *     pareamento ANTES de gerar um código. Nada de chamar isso de "código
 *     venceu" (não venceu: nunca existiu) nem de "versão recusada" (não foi
 *     medido).
 *
 * Módulo puro de propósito: a rota de SSE, a ponte do worker e a tela precisam
 * do MESMO vocabulário, e um deles divergir do outro é o defeito voltando por
 * outra porta.
 */

/**
 * Os desfechos de um pareamento que NÃO subiu. Código, nunca frase: o texto é
 * da tela (`components/connections/CanalVozClient.tsx`), traduzido por `t()`.
 */
export type MotivoDoFimDoPareamento =
  /** O WhatsApp recusou a VERSÃO do cliente embutido no serviço de voz. */
  | "client_outdated"
  /** O serviço reportou um erro do pareamento, sem ser a recusa de versão. */
  | "erro_do_pareamento"
  /** Um código chegou a ser exibido e caducou — o caso em que tentar de novo é o certo. */
  | "codigo_venceu"
  /** O serviço encerrou antes de gerar código e não disse por quê. */
  | "sem_codigo";

/** Lista fechada — a tela precisa de um texto para cada, e o teste cobra isso. */
export const MOTIVOS_DO_FIM_DO_PAREAMENTO = [
  "client_outdated",
  "erro_do_pareamento",
  "codigo_venceu",
  "sem_codigo",
] as const satisfies readonly MotivoDoFimDoPareamento[];

/**
 * O valor veio do banco (`channel_sessions.status_reason`) ou de um evento do
 * serviço — território de terceiro. Só o que está na lista fechada vira motivo
 * na tela; o resto é `null`, nunca um texto inventado a partir de string alheia.
 */
export function ehMotivoDoFimDoPareamento(valor: unknown): valor is MotivoDoFimDoPareamento {
  return (
    typeof valor === "string" && (MOTIVOS_DO_FIM_DO_PAREAMENTO as readonly string[]).includes(valor)
  );
}

export interface FimDoPareamento {
  /** `state` do `auth-state` do serviço de voz. */
  state: unknown;
  /** `paired` do mesmo evento. */
  paired: unknown;
  /**
   * Texto do erro, quando o serviço manda. Hoje ele NÃO manda (ver o cabeçalho);
   * o campo entra por `ev.error`/`ev.reason`/`ev.message` no relay e é o que
   * permite nomear a recusa de versão no dia em que passar a mandar.
   */
  erro?: unknown;
  /** Um código desta sessão chegou a ser exibido nesta tentativa? */
  teveQr: boolean;
}

/**
 * A recusa de versão do cliente do WhatsApp.
 *
 * Casa o texto que o whatsmeow escreve — `Client outdated (405)` — e o nome do
 * evento — `err-client-outdated`. NÃO casa `405` sozinho, e isso é deliberado:
 * `wacalls_405` é o status HTTP de uma rota do serviço, um erro de canal
 * comum, e transformá-lo em "versão recusada" mandaria o operador caçar
 * atualização de imagem por causa de um método errado.
 */
export function ehRecusaDeVersaoDoCliente(texto: string): boolean {
  return /client[\s_-]*outdated/i.test(texto);
}

/**
 * O desfecho do pareamento a partir do evento do serviço — `null` quando o
 * evento não é um FIM (pareou, ou ainda está pareando).
 */
export function motivoDoFimDoPareamento(ev: FimDoPareamento): MotivoDoFimDoPareamento | null {
  if (ev.paired === true) return null;
  if (ev.state !== "logged_out") return null;
  const texto = typeof ev.erro === "string" ? ev.erro : "";
  if (texto) return ehRecusaDeVersaoDoCliente(texto) ? "client_outdated" : "erro_do_pareamento";
  return ev.teveQr ? "codigo_venceu" : "sem_codigo";
}
