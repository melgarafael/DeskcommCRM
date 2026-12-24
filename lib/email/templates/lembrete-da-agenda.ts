/**
 * O e-mail do lembrete de compromisso. O texto é o MESMO que sairia no WhatsApp (o do tipo de
 * agendamento, ou a frase de fábrica); este molde só o veste com a marca da organização.
 */
import type { MarcaDeSaida } from "@/lib/branding/saida";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

import { botaoDeEmail, estruturaDeEmail } from "./estrutura";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapar = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

export function buildEmailDoLembrete(o: {
  corpo: string;
  titulo: string;
  quando: string;
  link: string | null;
  marca: MarcaDeSaida;
  idioma: Idioma;
}): { subject: string; html: string; text: string } {
  const t = (s: string) => traduzir(s, o.idioma);
  const rodape = t("Você recebe este e-mail porque tem um compromisso marcado conosco.");
  // Só https vira botão: o link pode ter sido digitado à mão no tipo de agendamento.
  const botao = o.link?.startsWith("https://")
    ? botaoDeEmail(o.marca, t("Entrar na reunião"), escapar(o.link))
    : "";
  const html = estruturaDeEmail(
    o.marca,
    `
    <h1 style="font-size:20px;line-height:1.3;margin:0 0 16px">${escapar(t("Lembrete do seu compromisso"))}</h1>
    <p style="margin:0 0 16px">${escapar(o.corpo).replace(/\r?\n/g, "<br>")}</p>
    ${botao}
    <p style="margin:24px 0 0;font-size:12px">${escapar(rodape)}</p>
`,
    { idioma: o.idioma, preheader: `${o.titulo} — ${o.quando}` },
  );
  const subject = `${t("Lembrete:")} ${o.titulo} — ${o.quando}`.replace(/[\r\n]+/g, " ").slice(0, 200);
  return { subject, html, text: `${o.corpo}\n\n${rodape}` };
}
