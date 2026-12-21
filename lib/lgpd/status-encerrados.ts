/**
 * A LISTA de status encerrados no formato que o PostgREST recebe — e o conjunto
 * canônico que as guardas das telas do admin consultam.
 *
 * A fonte é UMA: `STATUS_ENCERRADOS` em `lib/lgpd/types.ts` (#6738). Antes,
 * cada rota e cada tela repetia a lista de encerrados / `new Set([...])`
 * e o `refused` (#6680) ficava de fora em todas: um pedido recusado continuava
 * contando como aberto e em risco de prazo na administração da plataforma.
 * Derivar daqui impede que um estado encerrado novo fique de fora em silêncio.
 */
import { STATUS_ENCERRADOS, type LgpdRequestStatus } from "./types";

/** Os estados em que o pedido terminou, como conjunto de consulta tipado. */
export const STATUS_ENCERRADOS_SET: ReadonlySet<LgpdRequestStatus> = new Set(
  STATUS_ENCERRADOS,
);

/**
 * Valor do operador `in` do PostgREST, montado a partir de `STATUS_ENCERRADOS`:
 * `(completed,failed,refused)` hoje, sem literal repetido em rota nenhuma.
 */
export function statusEncerradosIn(): string {
  return `(${STATUS_ENCERRADOS.join(",")})`;
}
