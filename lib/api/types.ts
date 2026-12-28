export interface ApiSuccess<T> {
  data: T;
  meta?: { cursor?: string; has_more?: boolean; total?: number; request_id?: string };
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    request_id?: string;
  };
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly details: Record<string, unknown> | undefined,
    public readonly requestId: string,
    message?: string,
    /**
     * `true` quando a resposta NÃO trouxe o envelope da casa (proxy, HTML de
     * erro): aí `message` é o corpo cru ou `HTTP <status>`, texto que não foi
     * escrito para quem está na tela. Quem mostra `message` ao usuário confere
     * isto antes.
     */
    public readonly semEnvelope: boolean = false,
  ) {
    super(message ?? code);
    this.name = "ApiError";
  }
}

/**
 * `ApiError` de status 500 ou maior cuja `message` foi escrita para quem
 * chamou: diz em que estado a operação ficou, ou o que fazer em seguida.
 *
 * Na REST é um `ApiError` como os outros. `mensagemDaExcecao`
 * (`lib/mcp/falha-interna.ts`), que o servidor MCP e o turno do assistente
 * chamam para a exceção de uma ferramenta, registra no log a mensagem de um
 * `ApiError` de status 500 ou maior e escolhe ali o que responder; a desta
 * classe ela devolve como foi escrita, sem registrar.
 */
export class FalhaExplicada extends ApiError {}
