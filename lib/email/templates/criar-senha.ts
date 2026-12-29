/**
 * O primeiro e-mail de quem ganhou a conta sem escolher uma senha: pediu o teste
 * num formulário de fora (`POST /api/v1/tenants/provision` com `access_email`). O
 * molde "redefinir senha" do GoTrue diria "você pediu para trocar a senha" a quem
 * nunca teve uma.
 */
import { NEUTROS_DE_SAIDA, type MarcaDeSaida } from "@/lib/branding/saida";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { fusoUtilizavel } from "@/lib/tempo/fusos";

import { botaoDeEmail, estruturaDeEmail } from "./estrutura";
import { preencher } from "./texto";

/** Até quando ela usa sem pagar, no fuso da empresa; `ate: null` = a conta não está em teste. */
export type TesteDoAcesso = { ate: Date | null; fuso: string | null };

const escapar = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function montarEmailDeCriarSenha(o: { link: string; marca: MarcaDeSaida; idioma: Idioma; teste: TesteDoAcesso }): {
  subject: string;
  html: string;
  text: string;
} {
  const { ate, fuso } = o.teste;
  const data = ate ? new Intl.DateTimeFormat(o.idioma, { day: "numeric", month: "long", timeZone: fusoUtilizavel(fuso) }).format(ate) : "";
  const t = (texto: string) => preencher(traduzir(texto, o.idioma), { marca: o.marca.nome, data });
  const subject = t("Sua conta no {marca} está pronta: crie sua senha");
  const corpo = t(
    ate
      ? "Seu teste grátis no {marca} vai até {data}, sem cartão. Crie sua senha para entrar e conectar seu WhatsApp."
      : "Sua conta no {marca} já existe. Crie sua senha para entrar e conectar seu WhatsApp.",
  );
  const validade = t("O link vale por tempo limitado. Se ele expirar, use “Esqueci minha senha” na tela de entrada, com este mesmo e-mail.");
  const html = estruturaDeEmail(
    o.marca,
    `    <h1 style="font-size:22px;line-height:1.3;margin:0 0 16px;color:${NEUTROS_DE_SAIDA.texto}">${escapar(t("Sua conta está pronta"))}</h1>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.5">${escapar(corpo)}</p>
    ${botaoDeEmail(o.marca, t("Criar minha senha"), escapar(o.link))}
    <p style="margin:0 0 8px;font-size:13px;color:${NEUTROS_DE_SAIDA.secundario}">${escapar(t("Ou copie e cole este link no navegador:"))}<br>
      <span style="word-break:break-all;color:${o.marca.accent}">${escapar(o.link)}</span></p>
    <p style="margin:24px 0 0;font-size:13px;color:${NEUTROS_DE_SAIDA.secundario}">${escapar(validade)}</p>`,
    { idioma: o.idioma, preheader: subject },
  );
  return { subject, html, text: [corpo, "", `${t("Criar minha senha")}: ${o.link}`, "", validade].join("\n") };
}
