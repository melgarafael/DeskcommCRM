import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { InboxLayout } from "@/components/inbox/InboxLayout";
import { AvisoSemOrganizacao } from "@/components/shell/AvisoSemOrganizacao";
import { createClient } from "@/lib/supabase/server";
import { lerRascunho, type AvisoDeRascunho } from "@/lib/inbox/rascunho-sugerido";
import { carregarModulosDaLateral } from "@/app/actions/inbox/modulosDaLateral";
import { carregarAbasDaInbox } from "@/app/actions/inbox/abasDaInbox";
import { carregarVistaDoInbox } from "@/app/actions/inbox/vistaDaPessoa";
import { lerLayoutDaExtensaoDaOrganizacao } from "@/lib/extensions/layout-da-organizacao";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Inbox" };

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; rascunho?: string }>;
}) {
  const user = await loadAuthUser();
  if (!user) redirect("/login");
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) {
    return (
      <AvisoSemOrganizacao
        idioma={user.idioma}
        className="flex h-full flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground"
      />
    );
  }
  const { id, rascunho } = await searchParams;
  // A preferência do painel do contato recolhido é lida AQUI, no servidor, pelo
  // mesmo motivo do `sidebar_collapsed` (`app/app/layout.tsx`): sem isto o
  // primeiro render traz o painel aberto e a grade só se ajusta depois da
  // hidratação — a conversa nasce estreita e pula para larga.
  //
  // Três estados, não dois: "1" recolheu, "0" abriu, ausente = nunca escolheu.
  // Só o ausente deixa a disposição da extensão decidir (#5977); ler apenas o
  // "1" fazia o layout da empresa fechar de novo a ficha de quem a abriu.
  const cookieDoPainel = (await cookies()).get("inbox_painel_recolhido")?.value;
  const painelRecolhido = cookieDoPainel === undefined ? undefined : cookieDoPainel === "1";
  // A LATERAL DESTA PESSOA (#3008): quais módulos e em que ordem. Vem do
  // metadata da própria pessoa, lido no servidor pela mesma razão do recolhido
  // acima — a lateral não pode nascer completa e "pular" para a escolhida
  // depois da hidratação. Sem preferência gravada (o caso comum), devolve o
  // padrão do produto, que é exatamente a lateral de hoje.
  //
  // AS ABAS DESTA PESSOA (#3313): a ordem da faixa e as que ficam no menu
  // "Mais" — a mesma casa e a mesma razão da lateral. As duas leituras correm
  // juntas: são independentes, e em série a Inbox esperaria a soma das duas.
  const [{ modulos: modulosDaLateral }, { abas: abasDaInbox }, { vista, empresa: vistaDaEmpresa }, layoutDeExtensao] =
    await Promise.all([
      carregarModulosDaLateral(),
      carregarAbasDaInbox(),
      // A vista simples/completa (fork): a escolha da pessoa, ou o padrão da empresa.
      carregarVistaDoInbox(activeOrg.interface_settings),
      // A disposição de layout escolhida pela organização (#5977) — lida no
      // SERVIDOR pela mesma razão do recolhido acima: a Inbox não pode nascer no
      // padrão e pular para a disposição da extensão depois da hidratação.
      lerLayoutDaExtensaoDaOrganizacao(activeOrg.orgId, "inbox"),
    ]);
  // ?rascunho= é a ponta da caixa de entrada da issue #1611: o texto mora no
  // servidor, e a URL só carrega o ID. Aqui a leitura acontece com a SESSÃO do
  // atendente (RLS), então um rascunho de outra organização vira
  // "não encontrado" por construção. Os três recusos (outra conversa, já usado,
  // vencido) viram aviso — a issue pede a conversa abrindo "sem texto e com
  // aviso", e silenciar faria o atendente achar que o texto nunca existiu.
  let avisoDeRascunho: AvisoDeRascunho | null = null;
  if (rascunho && id) {
    const db = await createClient();
    avisoDeRascunho = {
      conversationId: id,
      leitura: await lerRascunho(db, {
        organizationId: activeOrg.orgId,
        conversationId: id,
        draftId: rascunho,
      }),
    };
  }
  return (
    <InboxLayout
      initialSelectedId={id ?? null}
      rascunho={avisoDeRascunho}
      painelRecolhidoInicial={painelRecolhido}
      painelSemPreferencia={cookieDoPainel === undefined}
      layoutDeExtensao={layoutDeExtensao}
      modulosDaLateral={modulosDaLateral}
      abasDaInbox={abasDaInbox}
      vistaInicial={vista}
      vistaDaEmpresa={vistaDaEmpresa}
    />
  );
}
