/**
 * Ponteiro de idempotência dos webhooks LGPD do Nuvemshop (`webhook_events_log`).
 *
 * O Nuvemshop exige 200 em até 3s e reentrega a mesma notificação por até 48h
 * — e os corpos LGPD não trazem `event_id`. Antes da
 * `uniq_webhook_events_log_nuvemshop` (migration 9763) cada reentrega inseria
 * um ponteiro novo e criava um `lgpd_requests` novo para o mesmo titular, além
 * de reemitir `lgpd.redact_received`.
 *
 * O contrato é o da cobrança (`app/api/v1/webhooks/cobranca/[provedor]`), com
 * duas arestas que o status sozinho não cobre (revisão do PR #6504):
 *  - linha `processed` DENTRO da janela de reentrega (48h do Nuvemshop, 72h de
 *    folga) → a entrega anterior já virou pedido; ack idempotente. FORA da
 *    janela (ou linha legada sem `processed_at`) a reentrega é um pedido novo
 *    e legítimo que casou com a mesma chave derivada — reivindica a linha e
 *    abre ciclo novo em vez de ack eterno;
 *  - linha `received` FRESCA (menos de 2min, 40× o timeout de 3s) → a entrega
 *    anterior está EM ANDAMENTO (o Nuvemshop reentrega logo após o timeout) —
 *    responde 503 sem refazer, que é o que impede o pedido duplicado. NÃO é
 *    200: um código de sucesso encerra as tentativas do Nuvemshop, e se a
 *    anterior falhar ou cair depois disso ninguém volta a entregar (o pedido
 *    LGPD some). Com 503, no pior caso o Nuvemshop também para (= um 200), e
 *    no caso que a documentação dá a entender ele tenta de novo (calendário:
 *    logo após o timeout, depois ~5, 10 e 15 min). A graça conta da
 *    reivindicação/insert, NÃO da última reentrega: uma entrega que caiu é
 *    retomada passados 2min mesmo que as tentativas cheguem em sequência.
 *    Passada a graça, a anterior morreu (crash) — reivindica a linha e refaz
 *    o trabalho NELA;
 *  - linha `error` → a gravação anterior falhou; reivindica e refaz na MESMA
 *    linha. Reemitir é inofensivo porque o worker é idempotente por `request_id`.
 *
 * A reivindicação é um UPDATE condicional (compare-and-set): só vence quem
 * acertar o `status` e o carimbo que leu — no Postgres a reavaliação sob lock
 * do row devolve 1 linha para o vencedor e 0 para os perdedores, então
 * reentregas simultâneas convergem: uma abre o ciclo, as demais respondem 503
 * (o vencedor está em curso — o mesmo caso da linha `received` fresca).
 *
 * O `23505` no insert (duas entregas simultâneas, o índice cravou a primeira)
 * segue o mesmo contrato: o perdedor lê a linha existente e obedece ao que ela
 * diz.
 */

import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

/** O Nuvemshop reentrega por até 48h — a janela do `processed` dá 72h de folga. */
export const JANELA_REENTREGA_MS = 72 * 60 * 60 * 1000;

/** Graça da entrega em andamento: 40× o timeout de 3s exigido pelo Nuvemshop. */
export const GRACA_EM_ANDAMENTO_MS = 2 * 60 * 1000;

/** A linha do ponteiro que já existia no banco. */
export interface PonteiroExistente {
  id: string;
  status: string | null;
  processed_at: string | null;
  received_at: string | null;
}

export type GravacaoDoPonteiro =
  | { tipo: "criado"; id: string }
  | { tipo: "duplicado"; ponteiro: PonteiroExistente }
  | { tipo: "falha_gravacao"; motivo: string };

export interface LinhaDoPonteiro {
  organization_id: string;
  provider: "nuvemshop";
  http_method: "POST";
  headers: Record<string, string>;
  raw_body: string;
  payload_parsed: Record<string, unknown>;
  signature_header: string | null;
  valid_signature: boolean;
  event_type: string;
  external_id: string;
  status: "received";
  attempts: number;
}

/**
 * O que a rota faz com o ponteiro depois da gravação: ack (200), pedir nova
 * tentativa porque outra entrega da mesma chave está em curso (503), ou abrir
 * ciclo.
 */
export type CicloDoPonteiro =
  | { tipo: "idempotente" }
  | { tipo: "em_andamento" }
  | { tipo: "ciclo"; id: string | null };

/** 23505 = unique_violation — a reentrega cravada pelo índice parcial. */
const ERRO_UNICIDADE = "23505";

/**
 * Grava o ponteiro da entrega. Em duplicata lê a linha existente em vez de
 * inserir de novo — quem decide entre ack e reprocessar é `abrirCicloLgpd`,
 * pelo status e pelos carimbos que voltaram.
 */
export async function gravarPonteiroLgpd(
  admin: Admin,
  linha: LinhaDoPonteiro,
): Promise<GravacaoDoPonteiro> {
  // O `organization_id` fica à vista na própria cadeia: a régua da service role
  // (tests/unit/admin-client-exige-filtro-de-tenant) lê a forma do payload.
  const { organization_id, ...restoDaLinha } = linha;
  const { error, data } = await admin
    .from("webhook_events_log")
    .insert({ organization_id, ...restoDaLinha })
    .select("id")
    .single();

  if (!error && data) {
    return { tipo: "criado", id: data.id as string };
  }

  if ((error as { code?: string } | null)?.code === ERRO_UNICIDADE) {
    const { data: existente, error: leituraErr } = await admin
      .from("webhook_events_log")
      .select("id, status, processed_at, received_at")
      .eq("organization_id", linha.organization_id)
      .eq("provider", linha.provider)
      .eq("event_type", linha.event_type)
      .eq("external_id", linha.external_id)
      .maybeSingle();

    if (leituraErr || !existente) {
      // O índice cravou duplicata, mas a linha sumiu da leitura: seguir sem
      // ponteiro é o comportamento que a rota já tinha para falha de gravação.
      return { tipo: "falha_gravacao", motivo: leituraErr?.message ?? "ponteiro_sumiu" };
    }
    return { tipo: "duplicado", ponteiro: existente };
  }

  return { tipo: "falha_gravacao", motivo: error?.message ?? "insert_sem_dados" };
}

interface CondicaoDoPonteiro {
  status: string;
  /** Filtro extra no formato PostgREST, ex.: `received_at.is.null,received_at.lt.<corte>`. */
  ou?: string;
}

/**
 * Reivindica a linha com um UPDATE condicional: só muda quem acertar o status
 * (e o carimbo) que leu. Devolve `true` para quem venceu o CAS — o perdedor da
 * corrida vê `count` 0. Em erro de banco devolve `true` também: tentar o
 * trabalho de novo é o caminho que converge (ack falso aqui perderia o evento,
 * porque o Nuvemshop para de reentregar no 200).
 */
async function reivindicarPonteiroLgpd(
  admin: Admin,
  organizationId: string,
  id: string,
  condicao: CondicaoDoPonteiro,
): Promise<boolean> {
  let cadeia = admin
    .from("webhook_events_log")
    .update(
      {
        status: "received",
        received_at: new Date().toISOString(),
        processed_at: null,
        error_message: null,
      },
      { count: "exact" },
    )
    .eq("organization_id", organizationId)
    .eq("id", id)
    .eq("status", condicao.status);
  if (condicao.ou) cadeia = cadeia.or(condicao.ou);

  const { count, error } = await cadeia;
  if (error) {
    console.error(`[lgpd-ponteiro] reivindicar ponteiro ${id} falhou: ${error.message}`);
    return true;
  }
  return (count ?? 0) > 0;
}

/**
 * Decide o que a entrega faz com o ponteiro que acabou de ser gravado/lido:
 * `idempotente` → a rota responde 200 sem refazer nada; `em_andamento` → a
 * rota responde 503 sem refazer nada (outra entrega está em curso e pode
 * ainda falhar); `ciclo` → a rota faz
 * o trabalho (pedido LGPD, sinal, auditoria) e fecha a linha no fim — `id`
 * é a linha a fechar, ou `null` quando a gravação falhou e o ciclo segue
 * sem ponteiro.
 */
export async function abrirCicloLgpd(
  admin: Admin,
  linha: LinhaDoPonteiro,
  gravacao: GravacaoDoPonteiro,
): Promise<CicloDoPonteiro> {
  if (gravacao.tipo === "criado") return { tipo: "ciclo", id: gravacao.id };
  if (gravacao.tipo === "falha_gravacao") {
    // Seguir sem ponteiro é o comportamento que a rota já tinha para falha de
    // gravação: o pedido LGPD não pode esperar o log.
    console.error(`[lgpd-ponteiro] gravar ponteiro falhou: ${gravacao.motivo}`);
    return { tipo: "ciclo", id: null };
  }

  const { id, status, processed_at, received_at } = gravacao.ponteiro;
  const agora = Date.now();

  if (status === "processed") {
    const dentroDaJanela =
      processed_at !== null && agora - Date.parse(processed_at) < JANELA_REENTREGA_MS;
    if (dentroDaJanela) return { tipo: "idempotente" };

    // Fora da janela (ou linha legada sem processed_at): pedido novo com a
    // mesma chave derivada — reivindica e abre ciclo novo na MESMA linha.
    const corte = new Date(agora - JANELA_REENTREGA_MS).toISOString();
    const venceu = await reivindicarPonteiroLgpd(admin, linha.organization_id, id, {
      status,
      ou: `processed_at.is.null,processed_at.lt.${corte}`,
    });
    return venceu ? { tipo: "ciclo", id } : { tipo: "em_andamento" };
  }

  if (status === "received") {
    const emAndamento =
      received_at !== null && agora - Date.parse(received_at) < GRACA_EM_ANDAMENTO_MS;
    // A entrega anterior segue em andamento: 503, sem refrescar o carimbo —
    // a graça conta da reivindicação, para que uma entrega que caiu seja
    // retomada mesmo com tentativas em sequência.
    if (emAndamento) return { tipo: "em_andamento" };

    // Passou a graça: a entrega anterior morreu no meio — reivindica e refaz
    // na MESMA linha (recuperação de crash).
    const corte = new Date(agora - GRACA_EM_ANDAMENTO_MS).toISOString();
    const venceu = await reivindicarPonteiroLgpd(admin, linha.organization_id, id, {
      status,
      ou: `received_at.is.null,received_at.lt.${corte}`,
    });
    return venceu ? { tipo: "ciclo", id } : { tipo: "em_andamento" };
  }

  // `error` (ou qualquer outro status): a gravação anterior falhou —
  // reivindica e refaz na mesma linha.
  const venceu = await reivindicarPonteiroLgpd(admin, linha.organization_id, id, {
    status: status ?? "error",
  });
  return venceu ? { tipo: "ciclo", id } : { tipo: "em_andamento" };
}

/**
 * Fecha o ponteiro: `processed` quando o pedido LGPD nasceu, `error` com o
 * motivo quando não — a próxima reentrega decide pelo status que encontrar.
 * Falhar aqui é não-bloqueante: linha aberta faz a reentrega reprocessar.
 */
export async function fecharPonteiroLgpd(
  admin: Admin,
  organizationId: string,
  id: string,
  resultado: { ok: true } | { ok: false; motivo: string },
): Promise<void> {
  const agora = new Date().toISOString();
  const valores = resultado.ok
    ? { status: "processed", processed_at: agora, error_message: null }
    : { status: "error", processed_at: agora, error_message: resultado.motivo };

  const { error } = await admin
    .from("webhook_events_log")
    .update(valores)
    .eq("organization_id", organizationId)
    .eq("id", id);
  if (error) {
    console.error(`[lgpd-ponteiro] fechar ponteiro ${id} falhou: ${error.message}`);
  }
}
