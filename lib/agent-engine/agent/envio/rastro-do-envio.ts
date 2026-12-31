/**
 * ═══ O RASTRO DO ENVIO — turno → decisão → envio, em elos ═══
 *
 * Recorte 3 do #636. A cadeia `before_send` já registra a decisão dela em
 * `before_send_traces` (uma linha por tentativa, chaveada por `job_id`) e o
 * turno inteiro em `agent_turn_traces` (chaveado pelo mesmo `job_id`). O que
 * não existia era o ELO no próprio turno: com quantas tentativas a mensagem
 * saiu, o que cada tentativa decidiu e qual mensagem cada uma produziu —
 * legível sem juntar duas tabelas na mão e sem uma consulta nova.
 *
 * Duas regras duras, herdadas do `traco-do-turno`:
 *
 *   1. **Lista branca, nunca espalhamento.** O elo é montado campo a campo a
 *      partir do que a cadeia devolve. `{...cadeia}` traria `body`, `trace` e
 *      o que mais o chamador passou — e o rastro viraria log de conteúdo. Um
 *      teste passa telefone e e-mail de propósito para provar que não vaza.
 *   2. **Nenhum I/O.** O rastro é memória do turno (array em closure): nasce e
 *      morre com ele. Quem persiste é `before_send_traces`/`agent_turn_traces`,
 *      não este módulo — nada de consulta em caminho quente.
 *
 * O elo é observação, não decisão: registrar não muda `outcome`, `status` nem
 * o que vai ao cliente.
 */

/** O que a cadeia decidiu nesta tentativa. */
export type DecisaoDoEnvio = "enviado" | "vetado";

/**
 * O mínimo que se lê de uma passagem pela cadeia. Tipo ESTRUTURAL de propósito:
 * aceita tanto o `BeforeSendResult` do turno quanto o dublê de um teste, sem
 * que o módulo importe a cadeia (e sem ciclo).
 */
export type CadeiaObservavel =
  | { status: "sent"; outcome: { kind: string; messageId?: string | null } }
  | { status: "vetoed"; gate?: string; code: string };

/** O envio que a tentativa produziu — `null` quando ela foi vetada. */
export interface EnvioDoElo {
  /** `ChannelSendResult.kind`: `sent`, `already_sent`, `queued`, `blocked`, `failed`, `unavailable`. */
  kind: string;
  /** `messages.id` quando o canal devolveu uma; `null` quando não há mensagem. */
  mensagem_id: string | null;
}

/** Um elo do rastro: a tentativa, a decisão dela e o envio que ela produziu. */
export interface EloDoRastro {
  /** `job_queue.id` do turno real; `null` na prévia (que não tem job). */
  turno: string | null;
  /** 1-based, na ordem em que a cadeia foi chamada neste turno. */
  tentativa: number;
  decisao: DecisaoDoEnvio;
  /** Gate que vetou. `null` quando a tentativa foi enviada. */
  gate: string | null;
  /** Código do veto. `null` quando a tentativa foi enviada. */
  codigo: string | null;
  envio: EnvioDoElo | null;
}

export interface RastroDoEnvio {
  /** Registra UMA passagem pela cadeia. Chamar de novo = novo elo, nunca sobrescreve. */
  registrarCadeia(cadeia: CadeiaObservavel): void;
  /** Cópia dos elos, na ordem das tentativas. */
  entradas(): EloDoRastro[];
  /** Quantas tentativas o turno fez (0 = o turno não chegou a tentar enviar). */
  tentativas(): number;
}

export interface OpcoesDoRastro {
  turnoId: string | null;
}

export function criarRastroDoEnvio(opcoes: OpcoesDoRastro): RastroDoEnvio {
  const elos: EloDoRastro[] = [];

  return {
    registrarCadeia(cadeia: CadeiaObservavel): void {
      const tentativa = elos.length + 1;
      // Lista branca: só estes campos atravessam. Nem `message` (o erro de
      // ensino, que fala do conteúdo vetado) nem nada que o chamador tenha
      // espalhado no objeto.
      if (cadeia.status === "sent") {
        elos.push({
          turno: opcoes.turnoId,
          tentativa,
          decisao: "enviado",
          gate: null,
          codigo: null,
          envio: {
            kind: cadeia.outcome.kind,
            mensagem_id: cadeia.outcome.messageId ?? null,
          },
        });
        return;
      }
      elos.push({
        turno: opcoes.turnoId,
        tentativa,
        decisao: "vetado",
        gate: cadeia.gate ?? null,
        codigo: cadeia.code,
        envio: null,
      });
    },

    entradas(): EloDoRastro[] {
      return elos.map((elo) => ({ ...elo, envio: elo.envio === null ? null : { ...elo.envio } }));
    },

    tentativas(): number {
      return elos.length;
    },
  };
}

/**
 * O resumo que o turno loga UMA vez, no fecho. Ids e códigos — nunca o corpo,
 * nunca a mensagem de ensino. `null` quando o turno não tentou enviar: um turno
 * mudo não ganha linha de rastro vazia, porque rastro vazio é indistinguível de
 * "não medido".
 */
export function resumoDoRastro(rastro: RastroDoEnvio): {
  turno: string | null;
  tentativas: number;
  envios: number;
  vetos: { gate: string | null; codigo: string }[];
} | null {
  const elos = rastro.entradas();
  if (elos.length === 0) return null;
  return {
    turno: elos[0]?.turno ?? null,
    tentativas: elos.length,
    envios: elos.filter((elo) => elo.decisao === "enviado").length,
    vetos: elos
      .filter((elo) => elo.decisao === "vetado")
      .map((elo) => ({ gate: elo.gate, codigo: elo.codigo ?? "" })),
  };
}
