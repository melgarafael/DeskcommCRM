/**
 * O aceite opcional do risco de ligar um número por QR Code (issue #6286).
 *
 * Quem revende a instalação pode exigir que a pessoa declare, na tela de
 * pareamento, que leu o aviso de risco antes de o QR Code ou o código de
 * pareamento aparecerem. Desligado por padrão: quem não liga não vê caixa
 * nenhuma e o fluxo é exatamente o de antes.
 *
 * As duas chaves moram em `platform_config`, como as dos módulos opcionais:
 *   - `EXIGIR_ACEITE_DO_RISCO_NO_QR`: `ligado` liga a exigência;
 *   - `TEXTO_ACEITE_DO_RISCO_NO_QR`: o aviso editável da instalação.
 *
 * O texto é o que a pessoa vê e aceita. A versão dele entra na auditoria como
 * SHA-256 (`texto_hash`), para que trocar o aviso depois não reescreva o que
 * alguém aceitou antes.
 */
export const CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR = "EXIGIR_ACEITE_DO_RISCO_NO_QR";
export const CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR = "TEXTO_ACEITE_DO_RISCO_NO_QR";

export const TEXTO_PADRAO_ACEITE_DO_RISCO_NO_QR =
  "Estou ciente de que conectar este número pelo QR Code não é a conexão oficial do WhatsApp e que a Meta pode restringir ou banir o número. Leio e aceito esse risco ao continuar.";

/** O que a tela de pareamento recebe do servidor: o texto publicado, a versão dele e se está exigido. */
export interface AceiteDoRiscoNoQrNaTela {
  readonly exigir: boolean;
  readonly texto: string;
  readonly textoHash: string;
}
