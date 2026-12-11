import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { Kanban } from "@/lib/ui/icons";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { FunisClient, type FunilDaLista } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Funis" };

/**
 * A lista de funis — e o lugar onde eles se gerenciam.
 *
 * ⚠️ O FILTRO DE `organization_id` NÃO É REDUNDANTE COM A RLS, e a falta dele era
 * um bug visível: a policy `crm_pipelines_select` libera TODAS as organizações do
 * usuário (`organization_id in fn_user_org_ids()`) e libera tudo para
 * `fn_is_platform_admin()`. Quem participa de duas organizações via as duas
 * listas misturadas — e como o gatilho `trg_seed_default_pipeline_for_org` semeia
 * um funil "Pedidos" em toda organização nova, a tela mostrava várias linhas
 * idênticas, indistinguíveis, cada uma levando a um quadro diferente. A RLS
 * responde "pode ver?"; a tela precisa responder "quer ver agora?".
 *
 * ⚠️ A LEITURA É ABERTA, A ESCRITA É manager+. Ver a lista e abrir o quadro é
 * trabalho de qualquer papel; criar, renomear, reordenar e arquivar é
 * configuração — e é o que `requireRole("manager")` cobra nas rotas.
 * `podeGerenciar` usa o MESMO critério delas (o papel na organização ativa, sem
 * atalho de platform admin, que as rotas não concedem por padrão): mostrar um
 * botão que o servidor recusaria seria prometer o que não se cumpre.
 *
 * ⚠️ COM UM FUNIL SÓ, ESTA ROTA ENTREGA O QUADRO (#5769). A lista existe para
 * ESCOLHER; numa instalação de um funil ela tem um item, e o único caminho até
 * o quadro custava um clique a mais. O desvio é daqui, do servidor, e não de um
 * efeito no cliente: `useEffect` que troca de rota depois de pintar mostraria a
 * lista por um quadro. A régua é a QUANTIDADE de funis não arquivados — com
 * dois vivos, um deles `is_default`, a tela continua sendo a lista. E
 * `?lista=1` é a porta de volta, porque é aqui que se cria, reordena, arquiva e
 * importa funil: o cabeçalho do quadro oferece "Todos os funis" a quem gerencia
 * apontando para ela.
 */
export default async function KanbanPickerPage({
  searchParams,
}: {
  searchParams?: Promise<{ lista?: string }>;
}) {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  const supabase = await createClient();
  const { data } = await supabase
    .from("crm_pipelines")
    // `is_client_pipeline` entra: sem ela o selo "Clientes" não aparecia ao
    // carregar a página e o botão sempre oferecia "Funil de clientes", mesmo no
    // funil já marcado — só o corpo de um PATCH trazia a coluna.
    //
    // ⚠️ `is_archived` DEIXOU DE SER FILTRO E VIROU COLUNA (#979). Antes a
    // consulta cortava os arquivados no banco, e o resultado era um funil
    // invisível e indestrutível: quem arquivou não tinha como ver, tirar do
    // arquivo nem excluir o que arquivou. A separação passou para a partição
    // abaixo — a lista de trabalho continua só com os vivos.
    .select("id, name, slug, description, position, is_default, is_client_pipeline, is_archived")
    .eq("organization_id", activeOrg.orgId)
    .order("position");

  const todos = (data ?? []) as Array<FunilDaLista & { is_archived: boolean }>;
  const funis = todos.filter((f) => !f.is_archived);
  // A DECISÃO DE QUAL TELA ESTA ROTA ENTREGA (#5769). Depois da partição, e não
  // antes: arquivado não conta para a quantidade — um funil vivo e um na gaveta
  // é o caso de um funil só. `?lista=1` vence a contagem porque a lista é onde
  // se cria o segundo funil (e se tira o arquivado da gaveta).
  const pediuALista = (await searchParams)?.lista === "1";
  const funilUnico = funis.length === 1 ? (funis[0] ?? null) : null;
  if (funilUnico && !pediuALista) redirect(`/app/pipelines/${funilUnico.id}`);

  const podeGerenciar = ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;
  // O arquivo só vai para quem pode mexer nele: tirar do arquivo e excluir são
  // `requireRole("manager")` nas rotas, e mostrar a gaveta a quem receberia 403
  // seria prometer o que não se cumpre — mesmo critério de `podeGerenciar`.
  const arquivados = podeGerenciar ? todos.filter((f) => f.is_archived) : [];
  // Importar planilha é ESCRITA DE OPERAÇÃO, não configuração: quem atende
  // sobe a lista que recebeu. Espelha o `requireRole("agent")` da rota.
  const podeImportar = ROLE_RANK[activeOrg.role] >= ROLE_RANK.agent;
  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);

  return (
    <div className="flex h-full flex-col gap-4 p-6">
      <header className="flex items-center gap-3">
        <Kanban size={28} className="text-muted-foreground" weight="duotone" />
        {/* Era "Pipelines" — nome de quem construiu o sistema, não de quem
            vende. O comentário anterior aqui listava o preço de trocá-lo
            (`rbac-roles.spec.ts` e `invite-lifecycle.spec.ts`) e dizia que
            uniformizar era decisão do dono do produto. Ela foi tomada, e o preço
            era maior do que o comentário contava: são QUATRO assertions em TRÊS
            specs, e `pipelines-gestao.spec.ts` — a spec da própria feature que
            gerou o comentário — é uma delas. Todas atualizadas junto. */}
        <h1 className="text-2xl font-semibold tracking-tight">{t("Funis")}</h1>
      </header>

      <FunisClient
        funis={funis}
        arquivados={arquivados}
        podeGerenciar={podeGerenciar}
        podeImportar={podeImportar}
      />
    </div>
  );
}
