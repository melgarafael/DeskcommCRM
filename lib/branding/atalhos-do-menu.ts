import { z } from "zod";

import { logger } from "@/lib/logger";

/**
 * ATALHOS EXTERNOS NO MENU — até 3 links que o administrador da INSTALAÇÃO
 * cadastra e que aparecem no menu lateral de TODAS as organizações.
 *
 * É configuração da instalação no mesmo plano da marca própria e do CSS da
 * instalação: serve ao revendedor que vende o CRM junto com outro sistema, com
 * uma central de ajuda ou um portal de faturas.
 *
 * ── Por que fora do `CATALOGO_DA_INSTALACAO` ─────────────────────────────────
 *
 * O catálogo é das variáveis de ambiente da tela Credenciais, e a ação genérica
 * `salvarConfiguracaoDaInstalacao` grava qualquer chave dele como texto cru.
 * Aqui o valor é um JSON que vai parar num `href` visto por todo mundo, e só
 * entra pela ação própria (`app/actions/settings/updateAtalhosDoMenu.ts`), que
 * valida com os esquemas abaixo. Precedentes: `APP_CUSTOM_CSS`
 * (`lib/branding/css-personalizado.ts`) e `APP_TEMA_DA_PLATAFORMA`.
 *
 * ── Só o banco vale ──────────────────────────────────────────────────────────
 *
 * Não existe variável de ambiente para isto: o leitor (`atalhos-do-menu-leitura.ts`)
 * ignora `fonte === "ambiente"`, como a cobrança faz. Sem migration — a linha mora em
 * `platform_config`, e remover o último atalho grava `[]`.
 */
// Este módulo é PURO (esquemas, host, leitura do valor): a barra lateral, que é
// client component, importa daqui. A leitura do banco, com memória, mora em
// `atalhos-do-menu-leitura.ts`, só no servidor.
export const CHAVE_ATALHOS_DO_MENU = "APP_ATALHOS_DO_MENU";
export const MAX_ATALHOS_DO_MENU = 3;
export const MAX_NOME_DO_ATALHO = 24;
export const MAX_URL_DO_ATALHO = 2048;

export type AtalhoDoMenu = { readonly nome: string; readonly url: string };

/** Controle (`\p{Cc}`) e formatação (`\p{Cf}`): bidi como U+202E/U+200E/U+061C e os de largura zero. */
const INVISIVEL_OU_CONTROLE = /[\p{Cc}\p{Cf}]/u;
/** Na URL, espaço em QUALQUER posição também: o `new URL()` apagaria o das pontas sem avisar. */
const ESPACO_OU_CONTROLE = /[\s\p{Cc}]/u;

/**
 * O esquema do ITEM — o mesmo na escrita e na leitura. A URL sai NORMALIZADA
 * (`new URL(v).href`): o que se grava e o que vai ao `href` é o que o navegador
 * entende, nunca o texto bruto.
 */
export const esquemaDoAtalho = z.object({
  nome: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length > 0, "Informe o nome do atalho.")
    .refine(
      (v) => Array.from(v).length <= MAX_NOME_DO_ATALHO,
      `O nome tem no máximo ${MAX_NOME_DO_ATALHO} caracteres.`,
    )
    .refine((v) => !INVISIVEL_OU_CONTROLE.test(v), "O nome tem um caractere invisível ou de controle."),
  url: z
    .string()
    .refine((v) => v.length <= MAX_URL_DO_ATALHO, `O endereço tem no máximo ${MAX_URL_DO_ATALHO} caracteres.`)
    .refine((v) => !ESPACO_OU_CONTROLE.test(v), "O endereço não pode ter espaços nem caracteres de controle.")
    .transform((v, ctx) => {
      let u: URL;
      try {
        u = new URL(v);
      } catch {
        ctx.addIssue({ code: "custom", message: "Endereço inválido. Use https://…" });
        return z.NEVER;
      }
      if (u.protocol !== "https:") {
        ctx.addIssue({ code: "custom", message: "O endereço precisa começar com https://" });
        return z.NEVER;
      }
      if (u.username !== "" || u.password !== "") {
        ctx.addIssue({ code: "custom", message: "O endereço não pode ter usuário nem senha." });
        return z.NEVER;
      }
      if (u.hash !== "" || v.includes("#")) {
        ctx.addIssue({ code: "custom", message: "O endereço não pode ter # (fragmento)." });
        return z.NEVER;
      }
      return u.href;
    }),
});

/** O esquema da LISTA — só na escrita: no máximo 3, sem nome repetido. */
export const esquemaDaListaDeAtalhos = z
  .array(esquemaDoAtalho)
  .max(MAX_ATALHOS_DO_MENU, `No máximo ${MAX_ATALHOS_DO_MENU} atalhos.`)
  .superRefine((lista, ctx) => {
    const vistos = new Set<string>();
    for (const item of lista) {
      const chave = item.nome.toLocaleLowerCase("pt-BR");
      if (vistos.has(chave)) {
        ctx.addIssue({ code: "custom", message: "Há atalhos com o mesmo nome." });
        return;
      }
      vistos.add(chave);
    }
  });

/**
 * O host do endereço, em punycode (o `URL` do WHATWG já converte o domínio
 * internacionalizado): é o que a tela mostra e o que vai ao `title` do item,
 * contra domínio parecido com o verdadeiro.
 */
export function hostDoAtalho(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/**
 * Lê o valor gravado, item a item, e NUNCA lança: JSON inválido, valor que não
 * é lista e item que não passa no esquema somem do menu, com o motivo no log
 * estruturado. O menu desenha normalmente com o que sobrou (no máximo 3).
 */
export function atalhosDoValor(valor: string | null): AtalhoDoMenu[] {
  if (valor === null || valor.trim() === "") return [];
  let cru: unknown;
  try {
    cru = JSON.parse(valor);
  } catch {
    logger.warn("atalhos do menu: valor gravado não é JSON — nenhum atalho", { chave: CHAVE_ATALHOS_DO_MENU });
    return [];
  }
  if (!Array.isArray(cru)) {
    logger.warn("atalhos do menu: valor gravado não é lista — nenhum atalho", { chave: CHAVE_ATALHOS_DO_MENU });
    return [];
  }
  const validos: AtalhoDoMenu[] = [];
  cru.forEach((item, indice) => {
    const r = esquemaDoAtalho.safeParse(item);
    if (r.success) validos.push(r.data);
    else
      logger.warn("atalhos do menu: item gravado inválido — fora do menu", {
        chave: CHAVE_ATALHOS_DO_MENU,
        indice,
        motivo: r.error.issues[0]?.message ?? "inválido",
      });
  });
  if (validos.length > MAX_ATALHOS_DO_MENU) {
    logger.warn("atalhos do menu: mais itens que o limite — só os primeiros", {
      chave: CHAVE_ATALHOS_DO_MENU,
      gravados: validos.length,
    });
  }
  return validos.slice(0, MAX_ATALHOS_DO_MENU);
}
