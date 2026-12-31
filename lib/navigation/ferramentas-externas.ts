/**
 * FERRAMENTAS EXTERNAS NO MENU DO CRM (issue #6197).
 *
 * O pedido da comunidade: colocar um painel, formulário ou sistema de terceiro
 * como ITEM DO MENU, sem escrever código. A Spec 33 já resolvia isso para
 * módulos conectados — pacote publicado, `service_origin` admitido na
 * instalação, endpoint `/embed`, ponte `postMessage` e JWT de contexto. Para
 * uma planilha, um portal de fornecedor ou um sistema interno nada disso cabe.
 *
 * Aqui mora a configuração da EMPRESA, no mesmo `organizations.interface_settings`
 * que já guarda o menu lateral (sem tabela nova):
 *  - `modo: "link"` — item de menu que abre a URL em nova aba;
 *  - `modo: "iframe"` — item de menu que abre `/app/ferramenta/<slug>`, e a
 *    rota desenha a URL na MESMA moldura/sandbox do módulo conectado, porém sem
 *    ponte, sem token e sem `postMessage`.
 *
 * `papelMinimo` é o que faz "item sem permissão continua escondido": a projeção
 * do menu, o ⌘K e a rota do iframe filtram pelo mesmo papel, e a rota devolve
 * 404 para quem não alcança.
 *
 * O módulo é PURO (zod + papéis): o Sidebar, que é client component, importa
 * daqui. As regras de URL são as mesmas de `lib/branding/atalhos-do-menu.ts`
 * (https, sem credencial, sem fragmento, sem espaço/controle), porque o destino
 * é visto por todos os membros da empresa.
 */
import { z } from "zod";

import { ROLE_RANK, type Role } from "@/lib/auth/types";

export const MAX_FERRAMENTAS_EXTERNAS = 5;
export const MAX_NOME_DA_FERRAMENTA = 40;
export const MAX_URL_DA_FERRAMENTA = 2048;

/** Só papéis humanos podem ser escolhidos; `ai_operator` nunca é pessoa. */
export const PAPEIS_DA_FERRAMENTA = ["viewer", "agent", "manager", "admin"] as const;
export type PapelDaFerramenta = (typeof PAPEIS_DA_FERRAMENTA)[number];

export type FerramentaExterna = {
  readonly nome: string;
  readonly url: string;
  readonly modo: "link" | "iframe";
  readonly papelMinimo: PapelDaFerramenta;
};

/** Controle (`\p{Cc}`) e formatação (`\p{Cf}`): bidi e largura zero inclusive. */
const INVISIVEL_OU_CONTROLE = /[\p{Cc}\p{Cf}]/u;
/** Na URL, espaço em qualquer posição também: `new URL()` apagaria o das pontas. */
const ESPACO_OU_CONTROLE = /[\s\p{Cc}]/u;

export const esquemaDaFerramentaExterna = z.object({
  nome: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length > 0, "Informe o nome da ferramenta.")
    .refine(
      (v) => Array.from(v).length <= MAX_NOME_DA_FERRAMENTA,
      `O nome tem no máximo ${MAX_NOME_DA_FERRAMENTA} caracteres.`,
    )
    .refine((v) => !INVISIVEL_OU_CONTROLE.test(v), "O nome tem um caractere invisível ou de controle."),
  url: z
    .string()
    .refine(
      (v) => v.length <= MAX_URL_DA_FERRAMENTA,
      `O endereço tem no máximo ${MAX_URL_DA_FERRAMENTA} caracteres.`,
    )
    .refine(
      (v) => !ESPACO_OU_CONTROLE.test(v),
      "O endereço não pode ter espaços nem caracteres de controle.",
    )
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
  // Sem `.default()`: ele faz o tipo de ENTRADA divergir do de saída e quebra o
  // resolver do formulário que valida `interfaceSettingsSchema` inteiro. O
  // editor manda os dois campos sempre.
  modo: z.enum(["link", "iframe"]),
  papelMinimo: z.enum(PAPEIS_DA_FERRAMENTA),
});

/**
 * O `slug` é derivado do nome (não é campo gravado): nome repetido — ou dois
 * nomes que normalizam para o mesmo slug, como "Ação" e "Acao" — é recusado,
 * para que `/app/ferramenta/<slug>` nunca fique ambíguo.
 */
export function slugDaFerramenta(nome: string): string {
  const base = nome
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return base || "ferramenta";
}

export const esquemaDaListaDeFerramentasExternas = z
  .array(esquemaDaFerramentaExterna)
  .max(MAX_FERRAMENTAS_EXTERNAS, `No máximo ${MAX_FERRAMENTAS_EXTERNAS} ferramentas externas.`)
  .superRefine((lista, ctx) => {
    const nomes = new Set<string>();
    const slugs = new Set<string>();
    for (const item of lista) {
      const nome = item.nome.toLocaleLowerCase("pt-BR");
      if (nomes.has(nome)) {
        ctx.addIssue({ code: "custom", message: "Há ferramentas com o mesmo nome." });
        return;
      }
      nomes.add(nome);
      const slug = slugDaFerramenta(item.nome);
      if (slugs.has(slug)) {
        ctx.addIssue({ code: "custom", message: "Há ferramentas com nomes equivalentes na URL." });
        return;
      }
      slugs.add(slug);
    }
  });

/** As ferramentas que ESTE papel enxerga — a mesma regra no menu, no ⌘K e na rota. */
export function ferramentasVisiveis(
  ferramentas: readonly FerramentaExterna[] | undefined,
  platform: boolean,
  role: Role | null,
): FerramentaExterna[] {
  // Sem `Array.isArray`: num array `readonly` ele estreita para `any[]` (TS7053).
  if (!ferramentas || ferramentas.length === 0) return [];
  // A lista chega validada pelo zod em `lerInterface`; aqui só o papel decide.
  return ferramentas.filter((f) => {
    if (platform) return true;
    if (!role) return false;
    return ROLE_RANK[role] >= ROLE_RANK[f.papelMinimo];
  });
}

/** A ferramenta da URL `/app/ferramenta/<slug>`, já filtrada pelo papel de quem abriu. */
export function ferramentaPorSlug(
  ferramentas: readonly FerramentaExterna[] | undefined,
  slug: string,
  platform: boolean,
  role: Role | null,
): FerramentaExterna | null {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  return (
    ferramentasVisiveis(ferramentas, platform, role).find(
      (f) => f.modo === "iframe" && slugDaFerramenta(f.nome) === slug,
    ) ?? null
  );
}
