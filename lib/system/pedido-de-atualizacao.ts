/**
 * As regras que decidem SE um pedido de atualização pode nascer — uma só fonte,
 * usada pelas três portas que criam (ou prometem criar) um run `dispatched`:
 *
 *  1. o clique em "Atualizar agora" (`POST /api/v1/system/update`);
 *  2. o `PUT /api/v1/system/update/schedule`, que só aceita agendar o que o clique
 *     aceitaria;
 *  3. o heartbeat do agente, que revalida a elegibilidade na hora de despachar um
 *     agendamento vencido.
 *
 * Antes desta extração as regras moravam inline na rota manual. Duplicá-las em
 * duas rotas novas faria as três divergirem na primeira mudança (o defeito de
 * sempre: o botão aceita o que o agendador recusa, ou o contrário).
 *
 * A recusa carrega a NATUREZA do problema, que é o que o agendador precisa e a
 * rota manual ignora:
 *  - `transitoria`: o servidor ainda não sabe responder (identidade não
 *    confirmada, comparação de versões que falhou) — o agendamento ADIA;
 *  - `permanente`: a instalação não pode, ou não precisa, atualizar (personalizada,
 *    versão já instalada) — o agendamento é DISPENSADO com um `reason`.
 */
import {
  newerOfficialRelease,
  runtimeIdentity,
  type RuntimeIdentity,
} from "@/lib/system/runtime-identity";

/** O que da `system_version` as regras leem — o mesmo recorte da rota manual. */
export interface VersaoDoServidor {
  current_version?: string | null;
  latest_version?: string | null;
  runtime_confirmation?: unknown;
  agent_last_seen_at?: string | null;
  compare_failed?: boolean | null;
}

export type CodigoDeRecusa =
  | "personalizada"
  | "identidade_nao_confirmada"
  | "comparacao_falhou"
  | "sem_versao_nova"
  | "ja_instalada";

export interface Recusa {
  codigo: CodigoDeRecusa;
  natureza: "transitoria" | "permanente";
  /** A frase que a rota manual sempre devolveu no 409 — não muda por causa do agendador. */
  mensagem: string;
}

export type Elegibilidade =
  | { elegivel: true; identity: RuntimeIdentity; current: string; latest: string }
  | { elegivel: false; identity: RuntimeIdentity; current: string; latest: string; recusa: Recusa };

export const MENSAGEM_PERSONALIZADA =
  "Esta instalação é personalizada. Concilie as alterações antes de trocar as imagens.";
export const MENSAGEM_IDENTIDADE_NAO_CONFIRMADA =
  "A execução dos serviços ainda não foi confirmada. Aguarde a próxima verificação do servidor.";
export const MENSAGEM_SEM_VERSAO_NOVA =
  "Não há atualização posterior confirmada para esta instalação.";
export const MENSAGEM_JA_NA_MAIS_RECENTE = "Você já está na versão mais recente.";

/** Os motivos de `system_update_schedules.reason` (dispensado) que as regras produzem. */
export const MOTIVO_DISPENSA_PERSONALIZADA = "customized";
export const MOTIVO_DISPENSA_JA_INSTALADA = "already_installed";
export const MOTIVO_DISPENSA_ATUALIZAR_AGORA = "update_now";

/** Os motivos de `deferred_reason` que as regras produzem (o banco acrescenta os seus). */
export const MOTIVO_ADIADO_IDENTIDADE = "identity_unconfirmed";
export const MOTIVO_ADIADO_COMPARACAO = "compare_failed";
export const MOTIVO_ADIADO_RUN_EM_CURSO = "run_in_progress";

/** O código que o agente registrou em `log_tail` enquanto o pedido espera (#5562). */
export function codigoRegistradoNaEspera(logTail: string | null | undefined): string {
  const prefixo = "Aguardando: ";
  if (!logTail || !logTail.startsWith(prefixo)) return "";
  return logTail.slice(prefixo.length).trim();
}

/** A versão instalada e a identidade do host, lidas como a rota manual sempre leu. */
export function identidadeDoServidor(
  version: VersaoDoServidor | null | undefined,
  now = new Date(),
): { identity: RuntimeIdentity; current: string } {
  const identity = runtimeIdentity(version?.runtime_confirmation, version?.agent_last_seen_at, now);
  const current =
    identity.status === "legacy" ? (version?.current_version ?? "") : (identity.base_version ?? "");
  return { identity, current };
}

/**
 * Este servidor pode receber o pedido de atualização para `alvo`?
 *
 * `alvo` é a versão que o pedido instalaria: a última release na rota manual e no
 * PUT de agendar; a versão TRAVADA no agendamento quando o heartbeat despacha.
 * `exigeVersaoNova=false` é a volta e a força da rota manual: elas atravessam as
 * recusas de "sem versão nova" e "já instalada" (o checkout falho já deu certo e
 * `current` coincide com `latest`), mas NUNCA as de instalação personalizada e
 * identidade não confirmada.
 *
 * A ORDEM das recusas é a da rota manual: personalizada, identidade, sem versão
 * nova, já instalada.
 */
export function avaliarElegibilidade(
  version: VersaoDoServidor | null | undefined,
  opcoes: { alvo?: string; exigeVersaoNova: boolean; now?: Date },
): Elegibilidade {
  const { identity, current } = identidadeDoServidor(version, opcoes.now);
  const latest = opcoes.alvo ?? version?.latest_version ?? "";
  const base = { identity, current, latest };
  const recusar = (recusa: Recusa): Elegibilidade => ({ elegivel: false, ...base, recusa });

  // Uma imagem personalizada tem de ser conciliada, inclusive na volta: trocá-la
  // por uma tag pública removeria os patches em silêncio. Kits antigos seguem
  // compatíveis; observação moderna incompleta não autoriza o deploy.
  if (identity.customized === true) {
    return recusar({
      codigo: "personalizada",
      natureza: "permanente",
      mensagem: MENSAGEM_PERSONALIZADA,
    });
  }
  if (identity.status !== "legacy" && identity.status !== "confirmed") {
    return recusar({
      codigo: "identidade_nao_confirmada",
      natureza: "transitoria",
      mensagem: MENSAGEM_IDENTIDADE_NAO_CONFIRMADA,
    });
  }
  if (opcoes.exigeVersaoNova) {
    if (version?.compare_failed) {
      return recusar({
        codigo: "comparacao_falhou",
        natureza: "transitoria",
        mensagem: MENSAGEM_SEM_VERSAO_NOVA,
      });
    }
    if (identity.status === "confirmed" && newerOfficialRelease(current, latest) !== true) {
      return recusar({
        codigo: "sem_versao_nova",
        natureza: "permanente",
        mensagem: MENSAGEM_SEM_VERSAO_NOVA,
      });
    }
    if (!latest || latest === current) {
      return recusar({
        codigo: "ja_instalada",
        natureza: "permanente",
        mensagem: MENSAGEM_JA_NA_MAIS_RECENTE,
      });
    }
  }
  return { elegivel: true, ...base };
}

/** O motivo gravado em `deferred_reason` / `reason` para uma recusa. */
export function motivoDaRecusa(recusa: Recusa): string {
  switch (recusa.codigo) {
    case "personalizada":
      return MOTIVO_DISPENSA_PERSONALIZADA;
    case "identidade_nao_confirmada":
      return MOTIVO_ADIADO_IDENTIDADE;
    case "comparacao_falhou":
      return MOTIVO_ADIADO_COMPARACAO;
    case "sem_versao_nova":
    case "ja_instalada":
      return MOTIVO_DISPENSA_JA_INSTALADA;
  }
}
