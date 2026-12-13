"use server";

import { headers } from "next/headers";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { loadAuthUser } from "@/lib/auth/server";
import {
  CHAVE_ATALHOS_DO_MENU,
  esquemaDaListaDeAtalhos,
  hostDoAtalho,
  type AtalhoDoMenu,
} from "@/lib/branding/atalhos-do-menu";
import { atalhosDoMenu, invalidarAtalhosDoMenu } from "@/lib/branding/atalhos-do-menu-leitura";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { gravarPelaTela } from "@/lib/instalacao/config";

export type UpdateAtalhosDoMenuResult =
  | { ok: true; atalhos: AtalhoDoMenu[] }
  | { ok: false; erros: Record<string, string> }
  | { ok: false; erro: string };

const entrada = z.object({ atalhos: z.array(z.unknown()) });

/**
 * Grava os ATALHOS EXTERNOS NO MENU da instalação (`APP_ATALHOS_DO_MENU`).
 *
 * ── Guardas: as mesmas de `updatePlatformTheme` ─────────────────────────────
 *
 * Portão `escritaDeAdminOuRecusa()` — quem não é platform admin nem chega aqui
 * (o portão lança o `redirect("/admin/forbidden")`); platform admin somente
 * leitura e com MFA devido recebem `{ ok: false, erro }` — e recusa quando há
 * acompanhamento administrativo (`loadAuthUser().support`). Tudo ANTES de olhar
 * a entrada: quem não pode gravar nunca vê as mensagens do validador.
 *
 * ── Três saídas, sem status HTTP (é Server Action) ───────────────────────────
 *
 *  - sucesso: `{ ok: true, atalhos }`, RELIDO do banco depois da escrita;
 *  - recusa de validação: `{ ok: false, erros }`, por campo
 *    (`atalhos.<i>.nome` / `atalhos.<i>.url`) ou `atalhos` para regra da lista
 *    (4º item, nome repetido);
 *  - recusa de portão: `{ ok: false, erro }`.
 *
 * Grava a URL NORMALIZADA (`new URL(v).href`), nunca o texto bruto. Remover o
 * último atalho grava `[]` (não apaga a linha: não existe valor de ambiente
 * para onde "voltar").
 *
 * Auditoria: a MESMA ação das outras gravações de `/admin/marca`,
 * `platform_branding.updated`, com `fields_changed: ["menu_shortcuts"]`, os
 * nomes e os HOSTS — nunca a query, que pode carregar identificador.
 */
export async function updateAtalhosDoMenu(input: unknown): Promise<UpdateAtalhosDoMenuResult> {
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) {
    return {
      ok: false,
      erro:
        escrita.error === "mfa_required"
          ? "Confirme a verificação em duas etapas."
          : "Esta ação exige acesso completo à instalação.",
    };
  }
  const { user } = escrita.ctx;
  const usuarioAtual = await loadAuthUser();
  if (usuarioAtual?.support) {
    return { ok: false, erro: "Saia do acompanhamento administrativo antes de mudar a marca." };
  }

  const forma = entrada.safeParse(input);
  if (!forma.success) return { ok: false, erros: { atalhos: "Envie a lista de atalhos." } };
  const lista = esquemaDaListaDeAtalhos.safeParse(forma.data.atalhos);
  if (!lista.success) {
    const erros: Record<string, string> = {};
    for (const problema of lista.error.issues) {
      const chave = ["atalhos", ...problema.path.map(String)].join(".");
      erros[chave] ??= problema.message;
    }
    return { ok: false, erros };
  }

  const resultado = await gravarPelaTela(CHAVE_ATALHOS_DO_MENU, JSON.stringify(lista.data), {
    ehSegredo: false,
    ator: user.id,
  });
  if (!resultado.ok) {
    return { ok: false, erro: "Não foi possível gravar os atalhos no banco da instalação." };
  }

  invalidarAtalhosDoMenu();
  const hdrs = await headers();
  await audit({
    action: "platform_branding.updated",
    actorUserId: user.id,
    resourceType: "platform_branding",
    resourceId: null,
    requestId: hdrs.get("x-request-id"),
    ip: ipDoCliente(hdrs),
    userAgent: hdrs.get("user-agent"),
    actingAsPlatformAdmin: true,
    metadata: {
      fields_changed: ["menu_shortcuts"],
      menu_shortcuts: lista.data.map((a) => ({ nome: a.nome, host: hostDoAtalho(a.url) })),
    },
  });

  // Relido depois da escrita (já sem memo): a tela mostra o que ficou valendo.
  return { ok: true, atalhos: await atalhosDoMenu() };
}
