import type { MarcaDeSaida } from "@/lib/branding/saida";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

import { botaoDeEmail, estruturaDeEmail } from "./estrutura";
import { preencher } from "./texto";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapar = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

export function buildEmailDaManifestacao(o: {
  protocolo: string;
  link: string;
  marca: MarcaDeSaida;
  idioma: Idioma;
}): { subject: string; html: string; text: string } {
  const t = (s: string) => traduzir(s, o.idioma);
  const titulo = t("Nova manifestação na Ouvidoria");
  const protocolo = preencher(t("Protocolo: {protocolo}"), { protocolo: o.protocolo });
  const sigilo = t("Por sigilo, o relato não vem neste e-mail. Abra a manifestação no sistema para ler.");
  const rodape = t("Você recebe este e-mail porque este endereço foi informado na tela da Ouvidoria.");
  const html = estruturaDeEmail(
    o.marca,
    `
    <h1 style="font-size:20px;line-height:1.3;margin:0 0 16px">${escapar(titulo)}</h1>
    <p style="margin:0 0 16px"><strong>${escapar(protocolo)}</strong></p>
    <p style="margin:0 0 16px">${escapar(sigilo)}</p>
    ${botaoDeEmail(o.marca, t("Abrir manifestação"), escapar(o.link))}
    <p style="margin:24px 0 0;font-size:12px">${escapar(rodape)}</p>
`,
    { idioma: o.idioma, preheader: protocolo },
  );
  return {
    subject: `${titulo}: ${o.protocolo}`,
    html,
    text: [protocolo, sigilo, o.link, rodape].join("\n\n"),
  };
}
