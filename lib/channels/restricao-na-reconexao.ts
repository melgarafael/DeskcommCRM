/**
 * A RESTRIÇÃO QUE FAZ A RECONEXÃO PEDIR CONFIRMAÇÃO (#5892).
 *
 * ─── O que a tela fazia sem perguntar ──────────────────────────────────────
 *
 * Num número restrito pelo WhatsApp (timelock 463 / capping 475) o operador vê
 * a conexão oscilar e clica em «Reconectar» — às vezes dezenas de vezes. Numa
 * instalação real foram 38 reconexões num mês, 15 no mesmo dia. Só que um
 * número restrito PERDE os dispositivos conectados quando a sessão é
 * reiniciada, e o WAHA recomenda explicitamente não reiniciar, não deslogar e
 * não parear de novo durante o timelock: o clique de socorro é o que piora o
 * quadro e atrasa a volta.
 *
 * ─── Onde a decisão mora ───────────────────────────────────────────────────
 *
 * Aqui, pura, para as TRÊS portas que religam a sessão (`reconnect`, `qr`,
 * `pairing-code`) perguntarem a MESMA coisa. Três `if` parecidos divergiriam no
 * primeiro ajuste — e a régua tem de ser idêntica nas três: o número restrito
 * responde 409 `numero_restrito` sem tocar o transporte até alguém confirmar.
 *
 * A leitura do motivo é a de `./defeito-do-numero.ts` (o mesmo contrato do
 * #5891), e vale SÓ com a sessão `WORKING` — a mesma condição do selo da tela
 * (`numeroComDefeito`). Ninguém limpa `status_reason = envio_restrito_*` quando
 * a sessão sai de `WORKING`: o vigia de saúde só escreve o motivo com a sessão
 * de pé, e a ingestão do status grava só o `status`. Sem o status na régua, o
 * número restrito que foi desvinculado (`SCAN_QR_CODE` / `FAILED`, motivo
 * velho) levava 409 no QR e no código de pareamento — justo quando parear de
 * novo é a única saída. Qualquer outro motivo — inclusive `null` — não pede
 * confirmação, e a reconexão segue como sempre.
 */
import { defeitoDoNumero } from "./defeito-do-numero";

/**
 * O `code` que as três rotas devolvem. A tela decide por ele, nunca pelo texto:
 * a frase muda com o idioma do operador e a comparação por string quebraria.
 */
export const CODIGO_NUMERO_RESTRITO = "numero_restrito";

/**
 * Chave de `channel_sessions.metadata` com o prazo conhecido da restrição
 * (`timeEnforcementEnds` do timelock, `cycleEnd` do capping), em ISO 8601.
 *
 * Hoje ninguém a grava: a sonda lê os dois campos para classificar o defeito e
 * descarta o prazo. Ler a chave daqui é o que faz `ate` chegar à tela no dia em
 * que alguém o guardar, sem mexer em rota nenhuma. Enquanto não houver prazo,
 * `null` é a resposta honesta — a tela não inventa data.
 */
export const CHAVE_DO_PRAZO_DA_RESTRICAO = "restricao_ate";

export interface RestricaoQuePedeConfirmacao {
  /** O código do WhatsApp: `463`, `475` ou `desconhecido`. */
  codigo: string;
  /** Quando termina, se conhecido. `null` = o prazo não foi medido. */
  ate: string | null;
}

/**
 * O prazo que a linha da conexão já conhece — e só ele.
 *
 * Data que não é data (número, `"ontem"`, objeto) vira `null`: o valor acaba
 * numa frase de tela, e um `Invalid Date` renderizado é pior que nenhum prazo.
 */
export function prazoDaRestricao(metadata: unknown): string | null {
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const bruto = (metadata as Record<string, unknown>)[CHAVE_DO_PRAZO_DA_RESTRICAO];
  if (typeof bruto !== "string") return null;
  const instante = new Date(bruto);
  return Number.isNaN(instante.getTime()) ? null : bruto;
}

/**
 * A restrição de pé que exige confirmação explícita — `null` quando a rota pode
 * seguir.
 *
 * `confirmou` é a única saída: quem chega com `confirmar_restrito: true` já
 * leu o aviso na tela e escolheu reconectar mesmo assim. O resto (número limpo,
 * número que não recebe mensagens, motivo de outro dono) não é desta régua.
 */
export function restricaoQuePedeConfirmacao(
  motivo: string | null | undefined,
  opcoes: { status: string | null | undefined; confirmou: boolean; metadata?: unknown },
): RestricaoQuePedeConfirmacao | null {
  if (opcoes.status !== "WORKING") return null;
  const defeito = defeitoDoNumero(motivo);
  if (defeito?.tipo !== "envio_restrito" || opcoes.confirmou) return null;
  return { codigo: defeito.codigo, ate: prazoDaRestricao(opcoes.metadata) };
}
