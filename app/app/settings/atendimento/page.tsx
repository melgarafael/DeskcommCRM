/**
 * Configurações → Distribuição de atendimento (issue #144).
 *
 * A TELA QUE FALTAVA. O rodízio entre atendentes (`settings.routing.mode =
 * round_robin`, worker em `lib/routing/`) e a restrição de visibilidade por
 * atendente (`settings.visibility_mode`, RLS em `fn_can_view_lead` /
 * `fn_can_view_conversation`) existem inteiros no backend desde a fase G4/G5 —
 * e não havia UMA tela no produto que os ligasse. Medido antes de escrever:
 * nenhum arquivo de `app/` ou `components/` consumia `/api/v1/settings/routing`,
 * e `visibility_mode` só aparecia sendo LIDO em `app/app/layout.tsx`.
 *
 * Num produto self-host isso equivale a a feature não existir: a única forma de
 * ligar era `UPDATE` à mão no Postgres. É o anti-exemplo literal de "toda
 * configuração tem superfície" (`docs/doctrine/restricao-de-canal.md`).
 *
 * Gate = manager+, que é o que a matriz da spec 13 §4 dá para
 * "atendimento/routing" — a mesma linha cobre as duas chaves.
 */
import { redirect } from "next/navigation";

import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { DEFAULT_VISIBILITY_MODE, ROLE_RANK, type VisibilityMode } from "@/lib/auth/types";
import { routingConfigSchema } from "@/lib/schemas";
import { destinoDoHandoffDaOrg } from "@/lib/schemas/routing";
import { createClient } from "@/lib/supabase/server";
import { loadChannelRoutingSettings } from "@/lib/routing/channel-policies";
import { avisoDeQuemAtende } from "@/lib/atendimento/aviso-de-quem-atende";
import { configAssinatura } from "@/lib/messaging/assinatura";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { regrasDeCliente, telefoneDeFichaVaziaLigado, nomeInformadoLigado, duplicadosPorNomeLigado, esconderContatosDeOutrosVendedoresLigado, atendenteRemovePessoaSemContatoLigado } from "@/lib/schemas/settings";
import { AssinaturaForm } from "./_assinatura-form";
import { AvisoDeQuemAtende } from "./_avisoDeQuemAtende";
import { ClientePelaVenda } from "./_clientePelaVenda";
import { ChannelRoutingForm } from "./_channels-form";
import { AtendimentoForm } from "./_form";
import { TelefoneDeFichaVazia } from "./_telefoneDeFichaVazia";
import { NomeInformado } from "./_nomeInformado";
import { DuplicadosPorNome } from "./_duplicadosPorNome";
import { AtendenteRemovePessoaSemContato } from "./_atendenteRemovePessoaSemContato";
import { EncerramentoPorInatividade } from "./_encerramentoPorInatividade";
import { PesquisaDeSatisfacao } from "./_pesquisaDeSatisfacao";
import { encerramentoPorInatividade, MINUTOS_SUGERIDOS } from "@/lib/atendimento/encerramento-por-inatividade";
import {
  fecharPedidosVencidos,
  lerOpcaoDaSatisfacao,
  perguntaDaPesquisa,
  resumoDaSatisfacao,
  type ResumoDaSatisfacao,
} from "@/lib/atendimento/satisfacao";
import { traduzir } from "@/lib/i18n/dicionario";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export default async function AtendimentoSettingsPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!(user.is_platform_admin && !user.support) && ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect("/403");
  }

  const supabase = await createClient();
  const { data } = await supabase
    .from("organizations")
    .select("settings, locale")
    .eq("id", activeOrg.orgId)
    .maybeSingle();

  const settings = ((data?.settings as Record<string, unknown> | null) ?? {}) as {
    routing?: unknown;
    visibility_mode?: VisibilityMode;
    crm?: unknown;
  };
  // `.catch(...)`: config antiga ou corrompida no jsonb não pode derrubar a
  // tela que serve justamente para consertá-la.
  const routing = routingConfigSchema.catch(routingConfigSchema.parse({})).parse(settings.routing ?? {});
  const idioma = user.idioma;
  const channels = await loadChannelRoutingSettings(supabase, activeOrg.orgId);
  const assinatura = configAssinatura(settings);
  const assinaturaInicial = {
    humanos: assinatura.humanos,
    ia: assinatura.ia,
    nome_ia: assinatura.nomeIa,
    por_agente: assinatura.porAgente,
  };
  const aviso = avisoDeQuemAtende(settings);
  // #2593 — a opção lida pela MESMA régua que o servidor aplica
  // (`telefoneDeFichaVaziaLigado`): a tela não pode mostrar ligado o que o
  // `proporDadoDoContato` lê como desligado.
  const telefoneDeFichaVazia = telefoneDeFichaVaziaLigado({ crm: settings.crm });
  // #3644 — as duas chaves da regra da venda, lidas pela MESMA régua que o
  // nascimento do lead aplica (`regrasDeCliente`): a tela não pode mostrar
  // ligado o que o roteamento lê como desligado.
  const venda = regrasDeCliente({ crm: settings.crm });
  // #4138 — a sugestão de duplicado pelo nome, lida pela MESMA régua que a rota
  // da varredura aplica (`duplicadosPorNomeLigado`): a tela não pode dizer
  // ligado o que a lista trata como desligado.
  const duplicadosPorNome = duplicadosPorNomeLigado({ crm: settings.crm });
  // #4381 — a opção de recortar Contatos no modo "Só os seus", lida pela MESMA
  // régua que a policy aplica (`fn_contact_scope()`): a caixa não pode mostrar
  // desmarcado o que a RLS trata como marcado.
  const contatosSoOsSeus = esconderContatosDeOutrosVendedoresLigado({ crm: settings.crm });
  // #4023 — a pesquisa lida pela MESMA régua do encerramento
  // (`lerOpcaoDaSatisfacao`), e o resultado pela MESMA função da rota
  // `/api/v1/metrics/satisfacao`, com a varredura de vencidos antes.
  const satisfacao = lerOpcaoDaSatisfacao(data?.settings);
  const inatividade = encerramentoPorInatividade(data?.settings);
  const admin = createAdminClient();
  const setoresLigado = await moduloLigado(admin, "setores");
  // Doc 544 (#6399): a opção só existe para quem tem Empresas e pessoas ligado
  // nesta empresa, e é lida pela MESMA régua que `pessoa-vazia.ts` aplica.
  const empresasEPessoasLigado = await moduloLigado(admin, "crm_b2b", activeOrg.orgId);
  // Fila de entrada do número (ADR-0008): o seletor só existe com o módulo
  // ligado e para quem pode defini-la (admin). Sem ele, a tela não manda o
  // campo e a rota preserva a fila que já estava gravada.
  const setores = setoresLigado && podeAdministrarEmpresa(user, activeOrg)
    ? await supabase.from("attendant_sectors").select("id, name").eq("organization_id", activeOrg.orgId).order("name")
    : null;
  let resumoDaPesquisa: ResumoDaSatisfacao | null = null;
  try {
    await fecharPedidosVencidos(admin, activeOrg.orgId);
    resumoDaPesquisa = await resumoDaSatisfacao(admin, {
      organizationId: activeOrg.orgId,
      de: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
    });
  } catch {
    // A leitura falhou: `resumoDaPesquisa` fica `null` e o cartão diz "não foi
    // possível calcular" em vez de mostrar zero — e a tela, que serve para as
    // outras opções, continua de pé.
  }

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-6">
      <CabecalhoDaSubTela titulo={traduzir("Distribuição de atendimento", idioma)} idioma={idioma}>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {traduzir(
            "Quem recebe cada cliente novo, e o que cada atendente enxerga. As duas decisões andam juntas: distribuir sem restringir deixa todo mundo vendo a carteira do colega; restringir sem distribuir deixa o funil de cada um vazio.",
            idioma,
          )}
        </p>
      </CabecalhoDaSubTela>

      <AtendimentoForm
        initial={{
          ...routing,
          visibility_mode: settings.visibility_mode ?? DEFAULT_VISIBILITY_MODE,
          esconder_contatos_de_outros_vendedores: contatosSoOsSeus,
          // #3804 item 3 — o destino do handoff da IA, lido pela mesma régua da
          // rota: a tela não pode mostrar desligado o que o handoff pratica.
          destino_do_handoff: destinoDoHandoffDaOrg(settings),
        }}
        setoresLigado={setoresLigado}
      />
      <ChannelRoutingForm initial={channels} setores={setores?.data ?? undefined} />
      <AssinaturaForm initial={assinaturaInicial} />
      <AvisoDeQuemAtende
        ativo={aviso?.ativo ?? false}
        texto={aviso?.texto ?? null}
        podeMudar={podeAdministrarEmpresa(user, activeOrg)}
      />
      <NomeInformado ligada={nomeInformadoLigado({ crm: settings.crm })} idioma={idioma} podeMudar={podeAdministrarEmpresa(user, activeOrg)} />
      <TelefoneDeFichaVazia
        ligada={telefoneDeFichaVazia}
        idioma={idioma}
        podeMudar={podeAdministrarEmpresa(user, activeOrg)}
      />
      <ClientePelaVenda
        ligada={venda.pelaVenda}
        posVendaDias={venda.posVendaDias}
        idioma={idioma}
        podeMudar={podeAdministrarEmpresa(user, activeOrg)}
      />
      <DuplicadosPorNome
        ligada={duplicadosPorNome}
        idioma={idioma}
        podeMudar={podeAdministrarEmpresa(user, activeOrg)}
        pais={activeOrg.country}
      />
      {empresasEPessoasLigado && (
        <AtendenteRemovePessoaSemContato
          ligada={atendenteRemovePessoaSemContatoLigado({ crm: settings.crm })}
          idioma={idioma}
          podeMudar={podeAdministrarEmpresa(user, activeOrg)}
        />
      )}
      <EncerramentoPorInatividade
        ativo={inatividade?.ativo ?? false}
        minutos={inatividade?.minutos ?? MINUTOS_SUGERIDOS}
        podeMudar={podeAdministrarEmpresa(user, activeOrg)}
      />
      <PesquisaDeSatisfacao
        key={activeOrg.orgId}
        ligada={satisfacao.ligado}
        pergunta={perguntaDaPesquisa(satisfacao.pergunta, data?.locale ?? null)}
        janelaHoras={satisfacao.janela_horas}
        resumo={resumoDaPesquisa}
        idioma={idioma}
        podeMudar={podeAdministrarEmpresa(user, activeOrg)}
      />
    </div>
  );
}
