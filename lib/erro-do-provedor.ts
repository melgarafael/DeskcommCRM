/**
 * O erro de um provedor de pagamento, comum à cobrança do revendedor
 * (`lib/cobranca`) e ao recebimento do cliente final (`lib/pagamentos`). Mora no
 * núcleo porque o transporte do Asaas (`lib/asaas`) o lança e não pode importar
 * de um módulo opcional.
 */
/** Só status HTTP e código do provedor. Nunca URL, header ou corpo (vão para log/Sentry). */
export class ErroDoProvedor extends Error {
  override readonly name = "ErroDoProvedor";

  constructor(
    readonly status: number | null,
    readonly codigo: string,
    readonly transitorio: boolean,
    readonly credencialInvalida = false,
  ) {
    super(`provedor ${status ?? "sem_resposta"} ${codigo}`);
  }
}
