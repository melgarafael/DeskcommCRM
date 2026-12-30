/**
 * A FALHA DE ENVIO PASSA ADIANTE SE É PERMANENTE OU TRANSITÓRIA.
 *
 * Medido ao vivo em 15/11/2026: o provedor de uma rede social recusou com HTTP
 * 400 a resposta em áudio do agente. O motor trata todo `failed` como "tente o
 * turno de novo", a fila re-rodou o turno inteiro várias vezes, e o
 * `send_ledger` rotaciona a chave a cada `failed` — então cada nova tentativa
 * mandou o MESMO conteúdo de novo e deixou mais um balão vermelho na conversa.
 * Uma recusa 4xx é a resposta do provedor para AQUELE conteúdo: repetir só
 * repete a recusa.
 *
 * O desfecho viaja por uma linha só, sem schema novo:
 *
 *   adapter (lança `FalhaDeEnvioDoCanal` ou um erro com `upstreamStatus`)
 *     → handler de mensagens (grava `metadata.falha_de_envio` na linha `failed`)
 *     → `send_ledger` (o desfecho `failed` leva `permanente`; a nova tentativa
 *        do MESMO corpo não sai de novo)
 *     → turno (falha permanente encerra o turno sem retry, com aviso na Central).
 *
 * O terceiro desfecho é a DÚVIDA: o provedor pode ter aceitado e a resposta se
 * perdeu. Ela é gravada como `error_code = envio_incerto` e segue o mesmo
 * caminho da permanente — ninguém repete sozinho, uma pessoa confere.
 *
 * O padrão é `transitoria`: erro que este módulo não reconhece segue o
 * comportamento de antes (o turno é re-tentado). Só o adapter que SABE que a
 * recusa é definitiva diz isso — classificar por adivinhação trocaria um laço
 * de balões por uma resposta perdida que a rede devolveria em um minuto.
 *
 * Prior art: `./erro-da-plataforma.ts` (de quem é a falha de uma campanha) —
 * mesma doutrina: mandar duas vezes é pior que não mandar.
 *
 * Puro e sem I/O.
 */

/**
 * `incerta` = o pedido pode ter chegado ao provedor e a resposta se perdeu. Não é
 * recusa nem queda: repetir pode entregar a mesma mensagem duas vezes, então
 * ninguém repete sozinho (`envioFicouIncerto`, mais abaixo).
 */
export type NaturezaDaFalha = "permanente" | "transitoria" | "incerta";

/**
 * `messages.error_code` da linha `failed` cujo envio PODE ter saído. É a fonte
 * única do estado: o `send_ledger`, as filas e a tela leem daqui.
 */
export const CODIGO_DO_ENVIO_INCERTO = "envio_incerto";

/** `send_timeout` é o mesmo fato visto pelo vigia: a linha parou em `sending`. */
const CODIGOS_INCERTOS: ReadonlySet<string> = new Set([CODIGO_DO_ENVIO_INCERTO, "send_timeout"]);

/** O código desta falha diz que a mensagem pode ter saído? */
export function codigoDeEnvioIncerto(codigo: string | null | undefined): boolean {
  return codigo != null && CODIGOS_INCERTOS.has(codigo);
}

/** A linha está `failed` sem que se saiba se a mensagem saiu? */
export function mensagemIncerta(m: {
  status?: string | null;
  error_code?: string | null;
}): boolean {
  return m.status === "failed" && codigoDeEnvioIncerto(m.error_code);
}

/**
 * A resposta de quem envia por fora (API, MCP) com a dúvida DITA. Campo só
 * acrescentado: `status` continua `failed`, e quem não lê o campo não muda.
 */
export function comResultadoIncerto<
  T extends { status?: string | null; error_code?: string | null },
>(m: T): T & { resultado_incerto?: true } {
  return mensagemIncerta(m) ? { ...m, resultado_incerto: true } : m;
}

/**
 * A falha que o ADAPTER já classificou. A mensagem continua sendo o texto que
 * o handler grava em `error_message` — quem lê esse texto (frases da tela,
 * `ehLimiteDeVelocidade`, `codigoDaPlataforma`) não muda.
 */
export class FalhaDeEnvioDoCanal extends Error {
  constructor(
    message: string,
    public readonly natureza: NaturezaDaFalha,
    public readonly statusHttp?: number,
    public readonly codigo?: string,
  ) {
    super(message);
    this.name = "FalhaDeEnvioDoCanal";
  }
}

/**
 * O status HTTP de uma recusa do provedor, lido como natureza.
 *
 *   - 408 (tempo esgotado), 425 (cedo demais) e 429 (devagar): a mesma
 *     mensagem sai daqui a pouco — transitória;
 *   - os outros 4xx: o provedor recusou ESTE pedido (formato, mídia,
 *     credencial, conversa) — permanente;
 *   - 5xx: o provedor caiu — transitória;
 *   - abaixo de 400: só chega aqui quando o provedor respondeu "sucesso" no
 *     status e recusou no corpo — ele leu o pedido e disse não: permanente.
 */
export function naturezaDoStatusHttp(status: number): NaturezaDaFalha {
  if (status === 408 || status === 425 || status === 429) return "transitoria";
  if (status >= 500) return "transitoria";
  return "permanente";
}

/** O que o adapter lançou, lido como natureza. Desconhecido = transitória (o de sempre). */
export function naturezaDaFalhaDeEnvio(err: unknown): {
  natureza: NaturezaDaFalha;
  statusHttp?: number;
} {
  if (err instanceof FalhaDeEnvioDoCanal) {
    return err.statusHttp === undefined
      ? { natureza: err.natureza }
      : { natureza: err.natureza, statusHttp: err.statusHttp };
  }
  // O cliente HTTP das redes sociais carrega o status do provedor em
  // `upstreamStatus` (`./social/client.ts`). Lido pela forma, não pela classe:
  // o mesmo campo vale para qualquer cliente que o adote.
  if (err && typeof err === "object" && "upstreamStatus" in err) {
    const status = (err as { upstreamStatus?: unknown }).upstreamStatus;
    if (typeof status === "number" && Number.isInteger(status) && status >= 100) {
      return { natureza: naturezaDoStatusHttp(status), statusHttp: status };
    }
  }
  return { natureza: "transitoria" };
}

/** Erros de rede que PROVAM que o pedido não chegou: sem nome, sem rota, sem conexão ou sem TLS. */
const CONEXAO_NUNCA_ABERTA =
  /^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT|ERR_INVALID_URL|EPROTO|ERR_TLS_.+|ERR_SSL_.+|CERT_.+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_.+)$/;

/**
 * O texto que os adapters escrevem quando o provedor RESPONDEU que não:
 * `<canal>_<código>` ou `<canal>_<operação>_failed: <código>`. Os `template_*`
 * são recusas nossas, antes do pedido, e a restrição do modelo sem código
 * (`<canal>_erro`) também.
 */
const PROVEDOR_RECUSOU =
  /^(?:[a-z]+(?:_[a-z]+)*_(\d+)\b|[a-z]+(?:_[a-z]+)*_failed: (\d+)\b|template_|[a-z]+_erro:)/;

/**
 * Tempo esgotado ou resposta perdida entre o intermediário e o provedor. 520 e
 * 524 são da Cloudflare; 521, 522 e 523 ficam fora porque ali a conexão com o
 * provedor nem abriu.
 */
const STATUS_SEM_PROVA: ReadonlySet<number> = new Set([408, 502, 504, 520, 524]);

/**
 * O pedido SAIU daqui e deu erro. A mensagem pode ter ido?
 *
 * Só vale para erro ocorrido depois do corte `beforeSend` do adapter — antes
 * dele nada foi ao canal. Dali em diante o padrão se inverte em relação a
 * `naturezaDaFalhaDeEnvio`: sem PROVA de que não saiu, é incerto. Provam:
 *
 *   - a conexão nunca abriu (`CONEXAO_NUNCA_ABERTA`);
 *   - o provedor respondeu e recusou. Os `STATUS_SEM_PROVA` não provam: quem
 *     respondeu foi um intermediário, e o provedor atrás dele pode ter aceitado.
 *
 * Tempo esgotado, conexão cortada e resposta sem id não provam nada.
 */
export function envioFicouIncerto(err: unknown): boolean {
  if (err instanceof FalhaDeEnvioDoCanal) {
    return (
      err.natureza === "incerta" ||
      codigoDeEnvioIncerto(err.codigo) ||
      (err.statusHttp !== undefined && STATUS_SEM_PROVA.has(err.statusHttp))
    );
  }
  let atual: unknown = err;
  for (let i = 0; i < 5 && atual && typeof atual === "object"; i++) {
    const { code, cause } = atual as { code?: unknown; cause?: unknown };
    if (typeof code === "string" && CONEXAO_NUNCA_ABERTA.test(code)) return false;
    atual = cause;
  }
  if (err && typeof err === "object") {
    const { upstreamStatus, respostaIncerta } = err as {
      upstreamStatus?: unknown;
      respostaIncerta?: unknown;
    };
    if (respostaIncerta === true) return true;
    if (typeof upstreamStatus === "number") return STATUS_SEM_PROVA.has(upstreamStatus);
  }
  const recusa = PROVEDOR_RECUSOU.exec(err instanceof Error ? err.message : "");
  if (!recusa) return true;
  const codigo = recusa[1] ?? recusa[2];
  return codigo !== undefined && STATUS_SEM_PROVA.has(Number(codigo));
}

/**
 * A chave em `messages.metadata` onde o handler grava a natureza. Um lugar só
 * escreve (o handler) e um lugar só lê (`falhaPermanenteNaMensagem`) — ninguém
 * percorre o caminho do jsonb na mão.
 */
export const CHAVE_DA_FALHA_DE_ENVIO = "falha_de_envio";

export interface RegistroDaFalhaDeEnvio {
  natureza: NaturezaDaFalha;
  status_http?: number;
}

export function registroDaFalhaDeEnvio(err: unknown): RegistroDaFalhaDeEnvio {
  const { natureza, statusHttp } = naturezaDaFalhaDeEnvio(err);
  return statusHttp === undefined ? { natureza } : { natureza, status_http: statusHttp };
}

/** A linha `failed` registrou recusa definitiva? Ausente/ilegível = não (o de sempre). */
export function falhaPermanenteNaMensagem(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  const registro = (metadata as Record<string, unknown>)[CHAVE_DA_FALHA_DE_ENVIO];
  if (!registro || typeof registro !== "object") return false;
  return (registro as { natureza?: unknown }).natureza === "permanente";
}

/** Código classificado pelo canal; sem classificação, preserva o fallback do handler. */
export function codigoDaFalhaDeEnvio(err: unknown, fallback: string): string {
  return err instanceof FalhaDeEnvioDoCanal && err.codigo ? err.codigo : fallback;
}
