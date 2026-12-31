/**
 * OS DOIS SINAIS COM QUE O WHATSAPP RESTRINGE UM NÚMERO A CONTATOS NOVOS.
 *
 * ─── O que o CRM fazia com eles (#5891) ─────────────────────────────────────
 *
 * Nada. Numa instalação real o número foi restringido no início de dezembro e a
 * tela de Conexões e a Central seguiram dizendo que estava tudo bem; a equipe só
 * descobriu no celular — e o que fez em seguida, abrir conversas novas e
 * reconectar a sessão, é justamente o que piora o quadro: reiniciar NÃO desfaz
 * a restrição e cada envio a contato novo continua contando contra o número.
 *
 * ─── Por que eles não são queda de sessão ───────────────────────────────────
 *
 * Os dois chegam com a sessão `WORKING`: responder quem já está na conversa
 * continua funcionando (a documentação do WAHA é explícita — "Messaging
 * existing chats generally still works"). Por isso o `status` não muda; o que
 * muda é o MOTIVO (`envio_restrito_463` / `envio_restrito_475`), pelo mesmo
 * molde do número de pé com defeito do canal oficial (`./defeito-do-numero.ts`,
 * `PREFIXO_ENVIO_RESTRITO`).
 *
 *   - `reachoutTimelock` (463, "Reachout Timelock"): o WhatsApp sombreou o
 *     número por excesso de mensagens a contatos novos. Sai sozinho em
 *     `timeEnforcementEnds`.
 *   - `messageCapping` (475, "Message Capping"): a cota de contatos novos do
 *     ciclo acabou (`cappingStatus: "CAPPED"`). Volta em `cycleEnd`.
 *
 * ─── A regra em UM lugar, para os dois leitores ─────────────────────────────
 *
 * A MESMA leitura serve à sonda de saúde (`checkHealth`, que pergunta
 * `GET /api/sessions/{name}` e lê `me`) e ao evento `session.status` do webhook
 * (que traz os mesmos campos em `payload.data`). Duas cópias divergiriam no dia
 * em que o WAHA mudasse a forma.
 *
 * ─── `null` não é "está tudo bem" ───────────────────────────────────────────
 *
 * A doc é explícita: `me.reachoutTimelock` fica `null` até o WhatsApp aplicar
 * uma restrição à conta, e o WAHA só reemite `isActive: false` quando ela cai.
 * Ou seja, campo ausente/nulo é "não mediu", nunca "medido limpo". É o que
 * `semMedida` carrega: quem não mediu não pode fechar o aviso que outro caminho
 * abriu (`defeitosSemMedida` em `../channels/health.ts`), senão o crítico pisca
 * na Central a cada varredura — o defeito que o canal oficial já pagou caro
 * para aprender.
 *
 * Puro: sem rede, sem banco, sem dicionário.
 */
import { PREFIXO_ENVIO_RESTRITO } from "@/lib/channels/defeito-do-numero";

/** O código do WhatsApp para o Reachout Timelock (envio a contato novo falha). */
export const CODIGO_DO_TIMELOCK = "463";
/** O código do WhatsApp para o Message Capping (cota de contatos novos esgotada). */
export const CODIGO_DO_CAPPING = "475";

export interface RestricaoDoNumero {
  /** `envio_restrito_463`, `envio_restrito_475` ou `null`. */
  detalhe: string | null;
  /** Nenhum dos dois sinais veio: não dá para afirmar nem negar a restrição. */
  semMedida: boolean;
}

function objeto(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * Lê `{ reachoutTimelock, messageCapping }` — do `me` da sessão ou do `data` do
 * evento — e diz qual restrição está de pé, se alguma.
 *
 * Um dos dois campos medido e limpo já responde pela família: só `isActive` e
 * `cappingStatus` são valores que entendemos, e qualquer outro formato conta
 * como "não medido" em vez de virar cura inventada.
 */
export function lerRestricaoDoNumero(entrada: unknown): RestricaoDoNumero {
  const bruto = objeto(entrada);
  const timelock = objeto(bruto?.reachoutTimelock);
  const capping = objeto(bruto?.messageCapping);

  const timelockMedido = typeof timelock?.isActive === "boolean";
  const cappingMedido = typeof capping?.cappingStatus === "string";

  // O timelock vem primeiro: é bloqueio, não cota, e é o que a equipe precisa
  // parar de alimentar antes de qualquer outra coisa.
  if (timelockMedido && timelock?.isActive === true) {
    return { detalhe: `${PREFIXO_ENVIO_RESTRITO}${CODIGO_DO_TIMELOCK}`, semMedida: false };
  }
  if (cappingMedido && String(capping?.cappingStatus ?? "").toUpperCase() === "CAPPED") {
    return { detalhe: `${PREFIXO_ENVIO_RESTRITO}${CODIGO_DO_CAPPING}`, semMedida: false };
  }
  return { detalhe: null, semMedida: !timelockMedido && !cappingMedido };
}
