import "server-only";
import { NextRequest } from "next/server";

// Apenas chamadas internas podem associar uma revisão à gravação da resposta.
// O handler ainda autentica a sessão e valida o corpo como na tela.
export class PedidoDeRespostaRevisada extends NextRequest {
  constructor(
    public readonly revisao: {
      org: string;
      usuario: string;
      operacao: string;
      id: string;
      versao: string | null;
    },
    corpo: unknown,
  ) {
    super("http://localhost/api/v1/message-templates" + (revisao.versao ? "/" + revisao.id : ""), {
      method: revisao.versao ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
    });
  }
}
