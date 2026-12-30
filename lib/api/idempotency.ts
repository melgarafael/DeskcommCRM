/**
 * Idempotência de POST no nível da rota — reserva, replay e conflito.
 *
 * O contrato está em `docs/specs/01-spec-platform-base.md` §7.3 e em
 * `CLAUDE.md`: POST de criação aceita `Idempotency-Key: <uuid>`; mesma chave
 * com o mesmo corpo devolve a resposta gravada; mesma chave com corpo
 * diferente devolve 409 `idempotency_conflict`; a janela é de 24h.
 *
 * Até aqui havia DUAS implementações e nenhuma compartilhada:
 * `admin/tenants` usa RPC transacional e `lgpd/requests/[id]/approve` faz
 * leitura e gravação no próprio handler. Este arquivo é a terceira, e a
 * primeira reutilizável. `lib/api/README.md` já anunciava um
 * `lib/api/idempotency.ts` que não existia.
 *
 * ── O que este helper garante ────────────────────────────────────────────────
 * 1. MESMA chave + MESMO corpo: devolve a resposta gravada, **sem reexecutar**.
 * 2. MESMA chave + corpo DIFERENTE: devolve `conflito`, para o chamador
 *    responder 409 `idempotency_conflict` — a chave é que está errada.
 * 3. Recibo VENCIDO não conta: a mesma chave depois de 24h é operação nova,
 *    como a spec promete.
 * 4. DUAS requisições SIMULTÂNEAS com a mesma chave: o efeito acontece UMA
 *    vez. A chave é reservada ANTES do efeito e quem perde a corrida recebe
 *    `em_curso` (409 `idempotency_in_progress` na rota): mesmo pedido, mesma
 *    chave, e retentar resolve — trocar a chave, aqui, é que seria erro.
 *
 * ── Como a corrida é fechada ─────────────────────────────────────────────────
 * A reserva é a própria linha de `public.idempotency_keys`, gravada antes do
 * efeito com `status_code` e `response_body` NULOS
 * (`supabase/migrations/20260919120000_0321_recibo_de_idempotencia_em_curso.sql`).
 * O índice único `idempotency_keys_organization_id_key_endpoint_key` decide
 * quem executa: o segundo INSERT leva 23505 e não executa nada. Depois do
 * efeito, a MESMA linha recebe `status_code` + `response_body` e passa a valer
 * 24h — o recibo terminal, que é o que o replay lê.
 *
 * Antes da 0321 as duas colunas eram `NOT NULL` e a tabela só sabia
 * representar recibo terminal: entre a leitura e a gravação não havia onde
 * gravar "esta chave está em curso", então duas requisições simultâneas liam
 * vazio as duas e o efeito acontecia duas vezes.
 *
 * Não há transação aqui, e não pode haver: o efeito é código de aplicação
 * (escrita no banco por outra rota, e-mail, provedor externo), que não cabe na
 * transação do recibo. O caminho transacional do repositório é outro e já
 * existe para efeito em SQL — `fn_create_tenant_with_owner`
 * (`baseline.sql:18217`) e `fn_reserve_channel_connection`
 * (`baseline.sql:22566`). O que a reserva dá, aqui, é o começo atômico: o
 * efeito roda uma vez por chave, e o "ainda não gravei" deixa de ser invisível
 * para a segunda requisição.
 *
 * ── O hash na coluna `bytea` ────────────────────────────────────────────────
 * `request_hash` é `bytea` (`supabase/baseline.sql:1554`), e as funções SQL do
 * repo a escrevem decodificada (`decode(p_hash, 'hex')`). Escrever o hex CRU
 * não estourava — o Postgres o lia como o formato `escape` e gravava 64 bytes
 * ASCII —, mas a releitura volta como `\x…` (PostgREST) ou `Buffer` (driver
 * `pg`), então a comparação nunca casava e TODO replay virava 409
 * `idempotency_conflict`. As duas pontas da fronteira estão em `hashDaColuna`
 * e `hashLido`, e a medição está em
 * `tests/invariants/idempotencia-reserva-antes-do-efeito.test.ts`.
 *
 * ── Reserva vencida ─────────────────────────────────────────────────────────
 * A reserva vale `JANELA_DA_RESERVA_MS` (60s — o efeito é uma escrita, não um
 * job). Se a requisição morrer antes de gravar o recibo terminal, a reserva
 * vence e a chave volta a ser de quem chegar depois: a linha vencida é
 * reescrita como reserva nova, em vez de trancar a chave para sempre. O preço
 * é conhecido e está declarado: se o efeito ainda estiver rodando quando a
 * reserva vencer, o novo dono pode executá-lo de novo. É por isso que a janela
 * da reserva (60s) e o TTL do recibo (24h) são números diferentes.
 *
 * O `expires_at` da reserva é o BILHETE de quem a fez: soltar a chave e gravar o
 * recibo só valem para a linha que ainda o tem. Tentativa vencida que termina
 * tarde não escreve por cima da que assumiu.
 *
 * ── Efeito e recibo na mesma transação ──────────────────────────────────────
 * Efeito que é uma escrita no NOSSO banco não precisa pagar esse preço: `executar`
 * recebe a reserva, e a agenda a entrega a `fn_agenda_com_recibo`
 * (`lib/agenda/efeito-com-recibo.ts`), que confere o bilhete, grava o efeito e o
 * recibo num commit só. Quem perdeu a reserva não grava nada (`ReservaPerdida`), e
 * a queda depois do commit já encontra o recibo. Quem usa passa `exigeReserva`:
 * sem reserva gravada não há bilhete, e nada é executado.
 *
 * ── Falha ao gravar ─────────────────────────────────────────────────────────
 * Se o efeito já aconteceu e a gravação do recibo falha, o desfecho devolvido
 * é `executou` — não erro. Devolver erro faria o cliente retentar e DUPLICAR o
 * efeito, que é exatamente o que a idempotência existe para evitar. A gravação
 * é, portanto, best-effort, e quem chama pode registrar o aviso. O mesmo vale
 * para a reserva: erro que não seja 23505 não impede o efeito — nesse ponto o
 * comportamento é o de antes desta mudança, sem piora. A exceção é quem passa
 * `exigeReserva`, acima.
 *
 * O caso inverso — o EFEITO lança — libera a reserva e propaga o erro: não há
 * recibo de operação que falhou, e a retentativa com a mesma chave executa em
 * vez de receber `em_curso` de algo que já não está acontecendo.
 */

import { createHash } from "node:crypto";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/** Chave do header, nas duas grafias que o HTTP aceita. */
export function chaveDaRequisicao(req: Request): string | null {
  return req.headers.get("Idempotency-Key") ?? req.headers.get("idempotency-key");
}

/** 24h — o TTL que a spec 01 §7.3 fixa, e o mesmo default da coluna. */
export const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Quanto tempo uma RESERVA (linha sem recibo, efeito em curso) tranca a chave.
 * Curto de propósito: é o teto do efeito, não a janela da idempotência.
 */
export const JANELA_DA_RESERVA_MS = 60 * 1000;

export type Recibo = {
  /** `bytea` no banco: chega como o literal `\x…` (PostgREST) ou como `Buffer` (`pg`). */
  request_hash: unknown;
  /** `null` = reserva, efeito em curso; recibo terminal sempre tem número. */
  status_code: number | null;
  response_body: unknown;
};

/** A linha crua da tabela: `id` e `expires_at` são o que decide a retomada. */
type LinhaDaChave = Recibo & { id: string; expires_at: string };

/**
 * Hash do corpo da requisição. É o que distingue "mesma operação" de "mesma
 * chave, operação diferente" — e a única coisa que autoriza devolver a
 * resposta gravada.
 *
 * A serialização dos campos é ordenada: `JSON.stringify` depende da ordem das
 * chaves, e dois corpos iguais com ordem diferente não podem virar conflito.
 */
export function hashDoCorpo(corpo: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(ordenar(corpo)))
    .digest("hex");
}

function ordenar(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(ordenar);
  if (valor && typeof valor === "object") {
    const saida: Record<string, unknown> = {};
    for (const chave of Object.keys(valor as Record<string, unknown>).sort()) {
      saida[chave] = ordenar((valor as Record<string, unknown>)[chave]);
    }
    return saida;
  }
  return valor;
}

/**
 * O hash no formato da COLUNA (`bytea`): o literal `\x…`, que é o que o
 * PostgREST aceita e o mesmo valor que ele devolve na leitura. É também a
 * forma que as funções SQL do repo usam (`decode(p_hash, 'hex')`).
 */
export function hashDaColuna(hashHex: string): string {
  return `\\x${hashHex}`;
}

/**
 * O hash como ele VOLTA da coluna `bytea` — normalizado para hex minúsculo,
 * porque os dois transportes do repo o devolvem de formas diferentes: o
 * PostgREST, como o literal `\x…`; o driver `pg` (adaptador dos invariantes),
 * como `Buffer` dos bytes. Formato desconhecido devolve `null`, e `null` não
 * casa com hash nenhum: erra para o lado do conflito, nunca do replay.
 */
export function hashLido(valor: unknown): string | null {
  if (typeof valor === "string") {
    return (valor.startsWith("\\x") ? valor.slice(2) : valor).toLowerCase();
  }
  if (Buffer.isBuffer(valor)) return valor.toString("hex");
  return null;
}

export type DesfechoIdempotente<T> =
  | { tipo: "executou"; resposta: T; status: number }
  /** A resposta gravada da primeira execução, devolvida sem reexecutar. */
  | { tipo: "replay"; resposta: T; status: number }
  /** Mesma chave, corpo diferente: o chamador responde 409. */
  | { tipo: "conflito" }
  /**
   * Mesma chave, mesmo corpo, primeira execução AINDA em curso: a chave está
   * reservada e a resposta ainda não existe, então não há o que devolver nem
   * por que reexecutar. O chamador responde 409 `idempotency_in_progress`.
   */
  | { tipo: "em_curso" };

/** A reserva de uma tentativa, entregue ao efeito que grava o próprio recibo. */
export type ReservaDaChave = {
  readonly endpoint: string;
  readonly chave: string;
  /** O bilhete: `expires_at` da linha enquanto ela é desta tentativa. */
  expiraEm: string;
  /** O recibo já foi gravado junto com o efeito. */
  concluida: boolean;
  /** O que a resposta leva além do que o efeito devolve, para o recibo guardar junto. */
  anexo?: Record<string, unknown>;
};

/** Outra tentativa assumiu a chave: o banco recusou o efeito desta, e nada foi gravado. */
export class ReservaPerdida extends Error {
  constructor() {
    super("idempotency_reservation_lost");
  }
}

export type EntradaDaIdempotencia<T> = {
  /** Resolvida da sessão ou do token, nunca do corpo: é o filtro de toda consulta aqui. */
  organizationId: string;
  endpoint: string;
  chave: string;
  /** O corpo já validado, que define a identidade da operação. */
  corpo: unknown;
  /** O efeito. Só é chamado por quem conseguir reservar a chave. */
  executar: (reserva: ReservaDaChave) => Promise<{ resposta: T; status: number }>;
  /** Relógio injetado — o repo testa janela de tempo assim, não com sleep. */
  agora?: () => Date;
  /**
   * Só para quem MUDOU o que entra no hash: o corpo que a versão anterior teria
   * gravado para este mesmo pedido, reconstruído da resposta dela, ou `null` se
   * não é o mesmo pedido. Sem isto, a repetição que atravessa uma atualização
   * viraria conflito, e quem chamou marcaria de novo com outra chave.
   */
  corpoDaVersaoAnterior?: (resposta: T) => Promise<unknown>;
  /** Sem reserva gravada, não executa: lança `reserva_da_chave_falhou`. */
  exigeReserva?: boolean;
  /**
   * O que gravar quando o efeito foi RECUSADO sem acontecer, ou `null` se o erro
   * não prova isso. Gravada, a recusa encerra a chave por 24h: a repetição volta
   * como `replay` com status 4xx. Sem isto, falha libera a chave, como sempre.
   * Vai junto de `exigeReserva`: efeito sem reserva tornaria a recusa falsa.
   * Só vale para os endpoints de `GUARDAM_RECUSA`.
   */
  recusaQueEncerra?: (erro: unknown) => { resposta: unknown; status: number } | null;
};

/** As colunas que a linha precisa devolver; nenhuma consulta pede menos que isto. */
const COLUNAS = "id, request_hash, status_code, response_body, expires_at";

export const ENDPOINT_IDEMPOTENCIA_AGENDA = "/api/v1/agenda/agendamentos";
/** Outro endpoint que o da criação: a mesma chave numa marcação e numa alteração não se confundem. */
export const ENDPOINT_IDEMPOTENCIA_ALTERACAO = "/api/v1/agenda/agendamentos/:id";

/**
 * Os únicos que gravam a recusa já vencida (`recusaQueEncerra`). Nos outros, um 4xx/5xx
 * é recibo comum, com as próprias 24h (hotelaria, publicação de Status).
 */
const GUARDAM_RECUSA: ReadonlySet<string> = new Set([ENDPOINT_IDEMPOTENCIA_AGENDA, ENDPOINT_IDEMPOTENCIA_ALTERACAO]);

/**
 * A linha ainda responde pela chave? Reserva e recibo, até `expires_at`. A RECUSA da
 * agenda (`status_code` >= 400) é gravada já vencida e vale 24h a partir daí: a 1.179.0
 * devolveria o corpo de uma linha viva como sucesso, e a vencida ela só retoma.
 * Quem voltar para aquela versão tem o pedido executado de novo, e nunca um
 * "marcado" que não aconteceu.
 */
const valeAinda = (endpoint: string, linha: LinhaDaChave, agora: number): boolean => {
  const recusa = GUARDAM_RECUSA.has(endpoint) && (linha.status_code ?? 0) >= 400;
  return agora < new Date(linha.expires_at).getTime() + (recusa ? TTL_MS : 0);
};

/**
 * O que se sabe de uma chave, para quem precisa DIZER o que aconteceu (o recibo do
 * Protocolo DeskLabs), e não decidir se executa. `null` = nada gravado, ou recibo
 * vencido, que por contrato libera a chave. `sem_desfecho` = a reserva acabou sem
 * recibo: o efeito lançou ou o processo morreu, e a linha não diz qual dos dois.
 * Falha de leitura LANÇA: ausência por erro não pode passar por ausência.
 */
export type EstadoDaChave<T> =
  | null
  | { situacao: "em_curso"; em: Date }
  | { situacao: "sem_desfecho" }
  | { situacao: "concluida"; resposta: T; em: Date }
  /** Recusada sem efeito, e a chave foi gasta com isso (`recusaQueEncerra`). */
  | { situacao: "recusada"; resposta: unknown; em: Date };

export async function estadoDaChave<T>(
  entrada: Pick<EntradaDaIdempotencia<T>, "organizationId" | "endpoint" | "chave">,
): Promise<EstadoDaChave<T>> {
  const { data, error } = await createAdminClient()
    .from("idempotency_keys")
    .select(COLUNAS)
    .eq("organization_id", entrada.organizationId)
    .eq("key", entrada.chave)
    .eq("endpoint", entrada.endpoint)
    .maybeSingle();
  if (error) throw new Error(`leitura_da_chave_falhou: ${error.message}`);
  const linha = (data as LinhaDaChave | null) ?? null;
  if (linha === null) return null;
  const vence = new Date(linha.expires_at).getTime();
  const viva = valeAinda(entrada.endpoint, linha, Date.now());
  if (linha.status_code === null) {
    return viva ? { situacao: "em_curso", em: new Date(vence - JANELA_DA_RESERVA_MS) } : { situacao: "sem_desfecho" };
  }
  if (!viva) return null;
  return linha.status_code >= 400
    ? { situacao: "recusada", resposta: linha.response_body, em: new Date(vence) }
    : { situacao: "concluida", resposta: linha.response_body as T, em: new Date(vence - TTL_MS) };
}

export async function comIdempotencia<T>(
  entrada: EntradaDaIdempotencia<T>,
): Promise<DesfechoIdempotente<T>> {
  const { organizationId, endpoint, chave, corpo, executar } = entrada;
  // O recibo é do servidor; a organização vai no filtro de toda consulta.
  const db = createAdminClient();
  const agora = entrada.agora ?? (() => new Date());
  const hash = hashDoCorpo(corpo);

  /**
   * Lê a linha da chave. `somenteVivo` é o filtro da janela: com ele, reserva
   * vencida e recibo vencido NÃO contam (a spec promete operação nova depois de
   * 24h); sem ele, a leitura é crua, e é assim que uma linha vencida é
   * reconhecida como vencida em vez de invisível.
   */
  const lerLinha = async (somenteVivo: boolean): Promise<LinhaDaChave | null> => {
    const consulta = db
      .from("idempotency_keys")
      .select(COLUNAS)
      .eq("organization_id", organizationId)
      .eq("key", chave)
      .eq("endpoint", endpoint);
    const comJanela = somenteVivo
      ? consulta.gt("expires_at", agora().toISOString())
      : consulta;
    const { data } = await comJanela.maybeSingle();
    return (data as LinhaDaChave | null) ?? null;
  };

  /**
   * Recibo terminal dentro da janela → replay ou conflito; linha com
   * `status_code` nulo → reserva em curso, que a segunda requisição não pode
   * atropelar.
   */
  const classificar = async (linha: LinhaDaChave): Promise<DesfechoIdempotente<T>> => {
    const gravado = hashLido(linha.request_hash);
    if (gravado !== hash) {
      // A recusa não existia na versão anterior: hash diferente é outro pedido.
      if (!entrada.corpoDaVersaoAnterior || (linha.status_code ?? 0) >= 400) return { tipo: "conflito" };
      // Reserva viva de outro hash: ainda não há resposta para dizer se é o mesmo pedido.
      if (linha.status_code === null) return { tipo: "em_curso" };
      const antigo = await entrada.corpoDaVersaoAnterior(linha.response_body as T);
      if (antigo === null || hashDoCorpo(antigo) !== gravado) return { tipo: "conflito" };
    }
    if (linha.status_code === null) return { tipo: "em_curso" };
    return { tipo: "replay", resposta: linha.response_body as T, status: linha.status_code };
  };

  /** O que a linha diz agora, seja de quem for; `null` se ninguém responde por ela. */
  const doDonoAtual = async (): Promise<DesfechoIdempotente<T> | null> => {
    const linha = await lerLinha(false);
    return linha && valeAinda(endpoint, linha, agora().getTime()) ? classificar(linha) : null;
  };

  const anterior = await lerLinha(true);
  if (anterior) return classificar(anterior);

  const expiraEm = new Date(agora().getTime() + JANELA_DA_RESERVA_MS).toISOString();
  const { error: erroDaReserva } = await db.from("idempotency_keys").insert({
    organization_id: organizationId,
    key: chave,
    endpoint,
    request_hash: hashDaColuna(hash),
    status_code: null,
    response_body: null,
    expires_at: expiraEm,
  });

  // A reserva anterior acabou sem dizer o que houve: o efeito dela pode ter acontecido.
  let anteriorIncerta = false;

  // 23505: alguém passou pela leitura e reservou a chave primeiro. É o índice
  // único fazendo o trabalho dele — esta requisição NÃO executa o efeito.
  if (erroDaReserva && (erroDaReserva as { code?: string }).code === "23505") {
    const linha = await lerLinha(false);
    // A linha existia (o 23505 veio dela) e não está mais: é expurgo de
    // expirados no meio do caminho. Retentar resolve; 500, não.
    if (!linha) return { tipo: "em_curso" };

    if (valeAinda(endpoint, linha, agora().getTime())) return classificar(linha);

    // Linha VENCIDA: recibo vencido não conta (o efeito roda de novo, como a
    // spec promete) e reserva vencida é de quem chegar depois. Nos dois casos a
    // linha velha é reescrita como reserva nova — com o `expires_at` lido como
    // bilhete, para não roubar a reserva de quem tomou posse entre a leitura e
    // esta gravação.
    const { data: tomouPosse } = await db
      .from("idempotency_keys")
      .update({
        request_hash: hashDaColuna(hash),
        status_code: null,
        response_body: null,
        expires_at: expiraEm,
      })
      .eq("organization_id", organizationId)
      .eq("id", linha.id)
      .eq("expires_at", linha.expires_at)
      .select("id")
      .maybeSingle();
    if (!tomouPosse) return { tipo: "em_curso" };
    anteriorIncerta = linha.status_code === null;
  } else if (erroDaReserva && entrada.exigeReserva) {
    logger.error("[idempotencia] a reserva da chave falhou; nada foi executado", {
      organization_id: organizationId,
      endpoint,
      error: erroDaReserva.message,
    });
    throw new Error("reserva_da_chave_falhou");
  }

  const reserva: ReservaDaChave = { endpoint, chave, expiraEm, concluida: false };
  /** Escreve na linha só enquanto ela é DESTA tentativa, e diz no log quando não escreveu. */
  const gravarSeForMinha = async (patch: Record<string, unknown>, oQue: string): Promise<"minha" | "de_outra" | "falhou"> => {
    const { data, error } = await db
      .from("idempotency_keys")
      .update(patch)
      .eq("organization_id", organizationId)
      .eq("key", chave)
      .eq("endpoint", endpoint)
      .eq("request_hash", hashDaColuna(hash))
      .eq("expires_at", reserva.expiraEm)
      .select("id");
    const situacao = error ? "falhou" : Array.isArray(data) && data.length === 0 ? "de_outra" : "minha";
    if (situacao !== "minha") {
      logger.error(`[idempotencia] ${oQue}`, {
        organization_id: organizationId,
        endpoint,
        error: error?.message ?? "a reserva já não é desta tentativa",
      });
    }
    return situacao;
  };

  let efeito: { resposta: T; status: number };
  try {
    efeito = await executar(reserva);
  } catch (erro) {
    // Quem perdeu a chave responde o que o dono atual dela tem a dizer, e não a própria falha.
    if (erro instanceof ReservaPerdida) return (await doDonoAtual()) ?? { tipo: "em_curso" };
    // O efeito está gravado com o recibo, e o que falhou veio depois: a chave não
    // é solta, e a repetição recebe o que foi feito.
    if (reserva.concluida) throw erro;
    // Depois de uma tentativa incerta, a recusa não encerra nada: o horário pode
    // estar ocupado justamente por ela.
    const recusa = anteriorIncerta ? null : (entrada.recusaQueEncerra?.(erro) ?? null);
    // O efeito falhou: a reserva é LIBERADA (vence agora) antes de propagar.
    // Viva, ela responderia "em curso" por 60s a uma retentativa de algo que
    // não está acontecendo — e o contrato de quem chama é que falha propaga
    // sem deixar rastro. Vencida, a próxima requisição com esta chave a
    // retoma pelo caminho da linha vencida, acima. A recusa provada vai na mesma
    // gravação, e nasce vencida pelo motivo que `valeAinda` conta.
    const solta = await gravarSeForMinha(
      {
        ...(recusa === null ? {} : { status_code: recusa.status, response_body: recusa.resposta }),
        expires_at: agora().toISOString(),
      },
      "a chave não foi solta depois da falha",
    );
    const doDono = solta === "de_outra" && entrada.exigeReserva ? await doDonoAtual() : null;
    if (doDono) return doDono;
    throw erro;
  }
  const { resposta, status } = efeito;

  // Recibo terminal NA MESMA linha da reserva: é ele que a próxima requisição
  // com esta chave vai ler (por 24h) em vez de reexecutar. O filtro pelo bilhete
  // é o que impede uma tentativa vencida de gravar por cima da que assumiu.
  await gravarSeForMinha(
    {
      status_code: status,
      response_body: resposta as unknown as Record<string, unknown>,
      expires_at: new Date(agora().getTime() + TTL_MS).toISOString(),
    },
    "o recibo não foi gravado; o efeito aconteceu",
  );

  return { tipo: "executou", resposta, status };
}
