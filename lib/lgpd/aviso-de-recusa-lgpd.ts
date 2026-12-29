/**
 * O AVISO DE RECUSA AO TITULAR BRASILEIRO — LGPD, art. 18, § 4º (#6739, doc 569).
 *
 * A LGPD pede que, quando o controlador não puder atender o pedido do titular,
 * responda a ele indicando as razões de fato ou de direito que o impedem (art.
 * 18, § 4º). O produto já sabe a razão: quem recusa a digita na tela. Este é o
 * texto que leva essa razão ao titular de uma organização brasileira.
 *
 * Por que é um arquivo próprio, e não um ramo de `avisos-do-artigo-12.ts`: lá
 * mora o RGPD, com o prazo de um mês e a prorrogação do art. 12.º, e a decisão
 * de 2026-10-16 (doc 154) tirou de lá todo texto brasileiro. A decisão de
 * 2026-12-28 (doc 569, B) traz para o Brasil SÓ o aviso de recusa: sem o prazo
 * de um mês e sem prorrogação, que a LGPD não prevê. Nenhuma frase daqui
 * promete prazo.
 *
 * Mesma estrutura do aviso de Portugal (saudação, recebimento, "não foi
 * atendido", motivo, base legal, "se não fez este pedido", PEDIDO:<id>), e o
 * mesmo contrato de envio: o remetente é a marca de quem OPEROU, o motivo é
 * obrigatório e vai escapado no HTML.
 */
import { NEUTROS_DE_SAIDA, type MarcaDeSaida } from "@/lib/branding/saida";
import { estruturaDeEmail } from "@/lib/email/templates/estrutura";
import { sendEmail } from "@/lib/email/roteador";
import { MotivoObrigatorio, type TextoDoAviso } from "@/lib/lgpd/avisos-do-artigo-12";
import { EmailNotConfigured, EmailSendFailed } from "@/lib/lgpd/email-delivery";

export interface AvisoDeRecusaLgpd {
  /** `lgpd_requests.id` — o mesmo curto do aviso de Portugal. */
  requestId: string;
  /** A marca de quem OPEROU o pedido, já resolvida por `marcaDaSaida`. */
  marca: MarcaDeSaida;
  /** O motivo que a empresa escreveu ao recusar. Obrigatório. */
  motivo: string;
  recebidoEm: Date;
}

/** A frase da base legal: o dispositivo que manda dizer as razões ao titular. */
export const BASE_LEGAL_DA_RECUSA = "LGPD, art. 18, § 4º (Lei nº 13.709/2018)";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Função PURA: não lê `env`, não manda e-mail, não toca banco. */
export function montarAvisoDeRecusaLgpd(aviso: AvisoDeRecusaLgpd): TextoDoAviso {
  const motivo = aviso.motivo.trim();
  if (motivo === "") throw new MotivoObrigatorio();

  const shortId = aviso.requestId.slice(0, 8);
  const orgName = escapeHtml(aviso.marca.nome);
  // Mesma borda do e-mail de exportação brasileiro (`email-delivery.ts`).
  const recebidoFmt = aviso.recebidoEm.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const subject = `Sua solicitação sobre dados pessoais não foi atendida #${shortId}`;
  const legenda = `font-size:12px;color:${NEUTROS_DE_SAIDA.secundario};`;

  const html = estruturaDeEmail(
    aviso.marca,
    `
  <p>Olá,</p>
  <p>Sua solicitação sobre dados pessoais, recebida em ${recebidoFmt}, <strong>não foi atendida</strong> por <strong>${orgName}</strong>.</p>
  <p><strong>Motivo:</strong> ${escapeHtml(motivo)}</p>
  <p style="${legenda}">Esta resposta indica as razões que impedem o atendimento, conforme a ${escapeHtml(BASE_LEGAL_DA_RECUSA)}.</p>
  <p style="${legenda}">Se você não fez esta solicitação, ignore este e-mail — nenhuma ação é necessária.</p>
  <p style="${legenda}">PEDIDO:${shortId}</p>
`,
    { preheader: subject },
  );

  // Texto puro sem escape: escapar mostraria `&amp;` numa marca como "Silva & Filhos".
  const text = [
    `Solicitação #${shortId} sobre dados pessoais, tratada por ${aviso.marca.nome}.`,
    "",
    `Sua solicitação, recebida em ${recebidoFmt}, NÃO foi atendida. Motivo: ${motivo}`,
    "",
    `Esta resposta indica as razões que impedem o atendimento, conforme a ${BASE_LEGAL_DA_RECUSA}.`,
    "Se você não fez esta solicitação, ignore este e-mail.",
  ].join("\n");

  return { subject, html, text };
}

/** Manda o aviso pelo transporte da instalação. Nunca grava o endereço do titular no log. */
export async function sendAvisoDeRecusaLgpd(
  aviso: AvisoDeRecusaLgpd,
  to: string,
): Promise<{ messageId: string }> {
  const { subject, html, text } = montarAvisoDeRecusaLgpd(aviso);
  const result = await sendEmail({
    to,
    subject,
    html,
    text,
    fromName: aviso.marca.nome,
    tags: [
      { name: "kind", value: "lgpd_recusa_art18" },
      { name: "request_short", value: aviso.requestId.slice(0, 8) },
    ],
  });
  if (!result.ok) {
    if (result.error === "not_configured") throw new EmailNotConfigured();
    throw new EmailSendFailed(result.details ?? result.error ?? "unknown");
  }
  return { messageId: result.id ?? "unknown" };
}
