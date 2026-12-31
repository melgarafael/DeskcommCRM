/**
 * O CÓDIGO CURTO DO CASO — o que a equipe lê e repete sem copiar UUID.
 *
 * O aviso circula por WhatsApp: encaminhado, lido no celular, respondido com
 * pressa. Um UUID de 36 caracteres no corpo do texto é a causa medida de a
 * equipe errar o comando (#5377): ninguém digita 36 caracteres à mão sem errar.
 *
 * O código é DERIVADO do id — os quatro primeiros caracteres hexadecimais, em
 * caixa alta — e não uma coluna nova. Duas razões:
 *
 *   · não existe migração, nem backfill, nem código órfão para caso antigo;
 *   · o mesmo id produz sempre o mesmo código, então o texto do aviso e o
 *     título da prévia do link (`lib/escalacao/metadados-do-caso.ts`) falam do
 *     MESMO caso sem nenhuma consulta ao banco.
 *
 * Ele é IDENTIFICAÇÃO, não autorização: quem aponta o caso ao banco continua
 * sendo o id completo, lido da entrega do aviso. Quatro caracteres colidem
 * entre casos de uma mesma organização — por isso o código nunca resolve um
 * caso sozinho.
 */
export function codigoCurtoDoCaso(caseId: string | null | undefined): string {
  if (typeof caseId !== "string") return "";
  const hex = caseId.replace(/[^0-9a-f]/gi, "").slice(0, 4);
  return hex.length === 4 ? `#${hex.toUpperCase()}` : "";
}
