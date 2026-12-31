import { NEUTROS_DE_SAIDA, type MarcaDeSaida } from "@/lib/branding/saida";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { botaoDeEmail, estruturaDeEmail } from "./estrutura";

interface Base {
  marca: MarcaDeSaida;
  idioma: Idioma;
  data: string;
  linkDeRedefinir: string;
}

export interface EmailMontado {
  subject: string;
  html: string;
  text: string;
}

export function buildAvisoDeContaTrancada(opts: Base): EmailMontado {
  const t = (texto: string) => traduzir(texto, opts.idioma);
  return montar(opts, {
    subject: t("Seu acesso foi trancado"),
    abertura: t("Houve 20 senhas erradas na sua conta em 24 horas, e o acesso por senha foi trancado em {data}.").replace(
      "{data}",
      opts.data,
    ),
    detalhes: [],
    oQueFazer: t("Para destrancar, redefina a senha pelo botão abaixo ou peça a um administrador da sua empresa."),
    rodape: t("Se não foi você, alguém tentou adivinhar a sua senha. Escolha uma senha nova que você não use em outro lugar."),
  });
}

export function buildAvisoDeDispositivoNovo(
  opts: Base & { navegador: string | null; ip: string | null },
): EmailMontado {
  const t = (texto: string) => traduzir(texto, opts.idioma);
  return montar(opts, {
    subject: t("Novo acesso à sua conta"),
    abertura: t("Sua conta entrou em um navegador que ainda não tinha sido usado, em {data}.").replace("{data}", opts.data),
    detalhes: [
      `${t("Navegador")}: ${opts.navegador ?? t("Navegador desconhecido")}`,
      ...(opts.ip ? [`IP: ${opts.ip}`] : []),
    ],
    oQueFazer: t("Se não foi você, redefina a senha agora e avise um administrador da sua empresa."),
    rodape: t("Se foi você, não precisa fazer nada."),
  });
}

function montar(
  opts: Base,
  c: { subject: string; abertura: string; detalhes: string[]; oQueFazer: string; rodape: string },
): EmailMontado {
  const botao = traduzir("Redefinir a senha", opts.idioma);
  const paragrafo = (texto: string) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.5">${texto}</p>`;
  const html = estruturaDeEmail(
    opts.marca,
    `
    <h1 style="font-size:20px;line-height:1.3;margin:0 0 16px;color:${NEUTROS_DE_SAIDA.texto}">${escapeHtml(c.subject)}</h1>
    ${paragrafo(escapeHtml(c.abertura))}
    ${c.detalhes.length > 0 ? paragrafo(c.detalhes.map(escapeHtml).join("<br>")) : ""}
    ${paragrafo(`<strong>${escapeHtml(c.oQueFazer)}</strong>`)}
    ${botaoDeEmail(opts.marca, botao, escapeHtml(opts.linkDeRedefinir))}
    <p style="margin:24px 0 0;font-size:13px;color:${NEUTROS_DE_SAIDA.secundario}">${escapeHtml(c.rodape)}</p>
`,
    { idioma: opts.idioma, preheader: c.abertura },
  );
  const text = [c.abertura, ...(c.detalhes.length > 0 ? ["", ...c.detalhes] : []), "", c.oQueFazer, "", `${botao}: ${opts.linkDeRedefinir}`, "", c.rodape].join("\n");
  return { subject: c.subject, html, text };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
