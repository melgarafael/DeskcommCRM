import { NEUTROS_DE_SAIDA, type MarcaDeSaida } from "@/lib/branding/saida";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";

function escaparHtml(valor: string): string {
  return valor
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface OpcoesDaEstrutura {
  idioma?: string;
  preheader?: string;
}

/** Moldura comum dos e-mails transacionais, fluida e com estilos inline.
 * O conteúdo já vem escapado pelo chamador. Tabelas e dimensões em atributo
 * mantêm a leitura também em clientes que descartam parte do CSS, como Outlook.
 */
export function estruturaDeEmail(
  marca: MarcaDeSaida,
  conteudo: string,
  opcoes: Idioma | OpcoesDaEstrutura = IDIOMA_PADRAO,
): string {
  const { idioma = IDIOMA_PADRAO, preheader } =
    typeof opcoes === "string" ? { idioma: opcoes } : opcoes;
  const nome = escaparHtml(marca.nome);
  const logo = marca.logoUrl
    ? `<img src="${escaparHtml(marca.logoUrl)}" alt="${nome}" height="40" style="height:40px;width:auto;max-width:200px;border:0;display:block;margin:0 0 14px">`
    : "";
  return `<!doctype html>
<html lang="${escaparHtml(idioma)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${nome}</title>
</head>
<body style="margin:0;padding:0;width:100%;background:${NEUTROS_DE_SAIDA.fundo};font-family:Arial,Helvetica,sans-serif;color:${NEUTROS_DE_SAIDA.texto};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%">
  ${preheader ? `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all" aria-hidden="true">${escaparHtml(preheader)}</div>` : ""}
  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;background:${NEUTROS_DE_SAIDA.fundo}">
    <tr>
      <td align="center" style="padding:32px 12px">
        <table role="presentation" width="600" border="0" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;border-collapse:separate">
          <tr>
            <td bgcolor="${NEUTROS_DE_SAIDA.superficie}" style="background:${NEUTROS_DE_SAIDA.superficie};border:1px solid ${NEUTROS_DE_SAIDA.linha};border-top:4px solid ${marca.accent};border-radius:16px">
              <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;table-layout:fixed">
                <tr>
                  <td style="padding:28px 28px 24px;border-bottom:1px solid ${NEUTROS_DE_SAIDA.linha}">
                    ${logo}
                    <p style="margin:0;font-size:15px;line-height:22px;font-weight:700;color:${NEUTROS_DE_SAIDA.texto};overflow-wrap:anywhere">${nome}</p>
                  </td>
                </tr>
                <tr>
                  <td data-email-conteudo style="padding:28px;font-size:15px;line-height:1.65;overflow-wrap:anywhere;word-wrap:break-word">
${conteudo}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:20px 16px 0;font-size:12px;line-height:18px;color:${NEUTROS_DE_SAIDA.secundario};overflow-wrap:anywhere">${nome}</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** `destinoHtml` já deve vir escapado; moldes Go mantêm sua sintaxe literal. */
export function botaoDeEmail(marca: MarcaDeSaida, rotulo: string, destinoHtml: string): string {
  return `<table role="presentation" border="0" cellspacing="0" cellpadding="0" style="margin:28px 0;border-collapse:separate;max-width:100%">
      <tr><td bgcolor="${marca.accent}" style="background:${marca.accent};border-radius:8px;mso-padding-alt:14px 24px;text-align:center">
        <a href="${destinoHtml}" style="display:inline-block;padding:14px 24px;background:${marca.accent};color:${marca.accentFg};border:1px solid ${marca.accent};border-radius:8px;text-decoration:none;font-size:15px;line-height:20px;font-weight:700;text-align:center;mso-padding-alt:0">
          ${escaparHtml(rotulo)}
        </a>
      </td></tr>
    </table>`;
}
