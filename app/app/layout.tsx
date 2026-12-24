import { InterfaceRefresh } from "@/hooks/auth/InterfaceRefresh";
import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import {
  exigirProvaDeMfa,
  isMfaEnrolled,
  loadAuthUser,
  requiresMfa,
  resolveActiveOrg,
} from "@/lib/auth/server";
import { DEFAULT_VISIBILITY_MODE, roleAtLeast, type VisibilityMode } from "@/lib/auth/types";
import { clientePelaAgendaLigado, clientePelaVendaLigado } from "@/lib/schemas/settings";
import { AuthProvider } from "@/hooks/auth/AuthProvider";
import { ProvedorDeCoresDasEtiquetas } from "@/components/tags/CoresDasEtiquetas";
import { AssistenteFlutuante } from "@/components/assistente-gerencial/AssistenteFlutuante";
import { homeDaInterface } from "@/lib/navigation/interface";
import { AppShell } from "./_components/AppShell";
import { EstiloDaMarcaDaOrganizacao } from "./_components/EstiloDaMarcaDaOrganizacao";
import { EstiloDoTemaDaExtensao } from "./_components/EstiloDoTemaDaExtensao";
import { EstiloDaAparencia } from "./_components/EstiloDaAparencia";
import "./aparencia.css";
import { MfaEnrollGate } from "@/components/auth/MfaEnrollGate";
import { cssDaMarca, ESCOPO_DA_ORGANIZACAO } from "@/lib/branding/css";
import { cssDaExtensaoDeTema, linhaBrutaDeTema, temaAplicavel } from "@/lib/extensions/tema";
import { marcaDaInstalacao } from "@/lib/branding/instalacao";
import { resolverMarcaDaOrganizacao } from "@/lib/branding/organizacao";
import { AJUSTES_PADRAO, aparenciaDeSettings, atributosDaAparencia, type Aparencia } from "@/lib/aparencia/ajustes";
import { cssDaAparenciaDaOrganizacao } from "@/lib/aparencia/css";
import { env } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { capacidadesLigadas } from "@/lib/organizacao/capacidades";
import { modulosNaTela } from "@/lib/extensions/modulos-na-tela";
import { telefoniaEmUso } from "@/lib/telefonia/em-uso";
import { redeSocialEmUso } from "@/lib/channels/social/em-uso";
import { ehOperante } from "@/lib/organizacao/operante";
import {
  ImpersonateBanner,
} from "@/components/app/ImpersonateBanner";
import { ConexaoCaidaBanner } from "@/components/app/ConexaoCaidaBanner";
import { AtualizacaoAgendadaBanner } from "@/components/app/AtualizacaoAgendadaBanner";
import { AtualizacaoAgendadaModal } from "@/components/app/AtualizacaoAgendadaModal";
import { SaldoDaIaBanner } from "@/components/app/SaldoDaIaBanner";
import { FaixaDeVersaoNova } from "@/components/app/FaixaDeVersaoNova";
import { FaixaDaCobranca } from "@/components/cobranca/FaixaDaCobranca";
import { FaixaDeRecado } from "@/components/recados/FaixaDeRecado";
import { FaixasDeCima } from "@/components/shell/FaixasDeCima";
import { faixaDaCobranca, type FaixaDaCobranca as Faixa } from "@/lib/cobranca/faixa";
import { recadosNoCabecalho } from "@/lib/recados/painel";
import { logger } from "@/lib/logger";
import type { AtalhoDoMenu } from "@/lib/branding/atalhos-do-menu";
import { atalhosDoMenu } from "@/lib/branding/atalhos-do-menu-leitura";
import { AtalhosDoMenuProvider } from "@/lib/branding/atalhos-contexto";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { listarConexoesCaidas, type ConexaoCaida } from "@/lib/channels/health";
import { VoiceCallProvider } from "@/components/voice/VoiceCallContext";
import { ProvedorDaOcupacaoDoRodape } from "@/lib/ui/rodape-ocupado";
import { acessoFoiRevogado } from "@/lib/auth/vinculo-revogado";
import { NovidadesModal } from "@/components/shell/NovidadesModal";
import { releasesAteAVersao } from "@/lib/novidades/selecionar";
import { ARQUIVO_VAZIO, lerArquivoDeNovidades } from "@/lib/novidades/tipos";
import novidadesDaVersao from "@/lib/novidades/novidades.json";

/**
 * O arquivo de novidades é lido e validado UMA vez, quando o módulo carrega, e
 * não a cada renderização do layout. Arquivo torto vira "sem novidades" (a casca
 * nunca cai por causa dele) e deixa o aviso no log, para quem opera ver.
 */
const ARQUIVO_DE_NOVIDADES = (() => {
  try {
    return lerArquivoDeNovidades(novidadesDaVersao);
  } catch (erro) {
    logger.warn("app: novidades.json ilegível — sem modal de novidades", {
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return ARQUIVO_VAZIO;
  }
})();

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await loadAuthUser();
  if (!user) redirect("/login");

  let activeOrg = await resolveActiveOrg(user);

  // Sem organização ativa existem DOIS estados, e eles pedem telas opostas:
  //
  //  - nunca teve  → provisionamento que falhou no signup. `/get-started`
  //                  existe exatamente para isso e continua sendo o caminho.
  //  - teve e foi revogada → precisa SABER disso. Até 2026-09-10 essa pessoa
  //                  caía aqui mesmo, via a casca vazia e a oferta "Configure
  //                  sua organização" — uma revogação virando criação de
  //                  tenant. Medido numa instalação real.
  //
  // A consulta só roda neste ramo, que é o raro: quem tem organização não paga
  // nada por ela.
  if (!activeOrg && !user.support && (await acessoFoiRevogado(user.id))) {
    redirect("/acesso-revogado");
  }

  /**
   * A cor desta organização, serializada, ou `null` quando ela não tem uma.
   *
   * Resolvida no MESMO `settings` que o gate de onboarding logo abaixo já lê —
   * zero consulta nova. A ordem das camadas (organização acima, instalação no
   * meio, arquivo de instalação embaixo) mora em `lib/branding/organizacao.ts`,
   * e não aqui: a precedência é regra do produto, não detalhe deste layout.
   */
  let cssDaOrganizacao: string | null = null;
  // O tema de extensão, se a organização escolheu um. `null` = quem não
  // escolheu — e aí o `EstiloDoTemaDaExtensao` não renderiza nada.
  let cssDoTemaDaExtensao: string | null = null;
  // A tela Aparência: template e ajustes, do MESMO `settings` lido abaixo.
  let aparencia: Aparencia = AJUSTES_PADRAO;
  let cssDaAparencia: string | null = null;

  // EPIC-02: gate /app/* on completed onboarding.
  // EPIC-11: gate /app/* on org not being suspended (S-11.08).
  let conexoesCaidas: ConexaoCaida[] = [];
  let faixa: Faixa = null;
  let orgFuso: string | null = null;
  // Quando a organização terminou o onboarding: o modal de novidades não abre em instalação nova.
  let empresaConfiguradaEm: string | null = null;
  let enrolled = false;
  let needsMfaGate = false;
  // Os atalhos externos da INSTALAÇÃO (até 3, `/admin/marca`): lidos uma vez por
  // render, no MESMO `Promise.all` de cada ramo abaixo — nunca em fila. A leitura
  // é memoizada por 30 s e nunca rejeita (`lib/branding/atalhos-do-menu-leitura.ts`).
  let atalhos: AtalhoDoMenu[] = [];

  if (activeOrg) {
    const admin = createAdminClient();
    // O tema de extensão NUNCA derruba a casca. A leitura ARRANCA aqui, junto
    // com o lote abaixo, mas só é ESPERADA depois do portão de organização
    // (suspensa / onboarding / ilegível): o portão continua decidindo o destino
    // antes de qualquer resultado dela ser usado. Em fila, depois do lote, ela
    // somava mais uma ida ao banco a TODA tela de `/app`. `lerCssDoTemaDaExtensao`
    // nunca rejeita — uma falha (tabela ausente numa instalação antiga, RLS,
    // formato inesperado) desce para `null`, e quem a escolheu só perde a pintura
    // naquele render. No caminho raro do `redirect`, a leitura corre à toa.
    const temaDaExtensao = lerCssDoTemaDaExtensao(admin, activeOrg.orgId);

    /**
     * A faixa lê com a identidade da sessão, como GET /api/v1/channel-sessions,
     * para respeitar a RLS em vez de atravessá-la com o cliente de serviço.
     *
     * A SELECT nativa de channel_sessions é por organização, com o acesso de
     * plataforma previsto na policy. Ela não divide canais por atendente.
     * O relato #3088 veio de uma instalação adaptada: esta passagem de cliente
     * respeita uma restrição adicional se ela estiver na RLS. Um filtro local
     * apenas na rota não é herdado por esta consulta direta do layout.
     *
     * Sem linhas visíveis, a lista fica vazia. Não acrescentamos uma regra de
     * papel ou vínculo; a consulta abaixo mantém o filtro da organização ativa.
     * createClient monta o cliente com os cookies, sem uma consulta extra aqui.
     */
    const daSessao = await createClient();

    /**
     * As cinco consultas que TODA página de `/app` paga, disparadas juntas.
     *
     * Elas eram sequenciais e independentes: cada uma esperava a anterior sem
     * precisar do resultado dela, e a soma aparecia como a tela que não reage ao
     * clique. Em paralelo, o custo passa a ser o da mais lenta.
     *
     * Duas consequências que valem estar escritas, porque não são acidente:
     *
     *  - `listarConexoesCaidas` e `requiresMfa` agora rodam ANTES dos `redirect`
     *    de onboarding e de suspensão. Quem vai ser redirecionado paga duas
     *    consultas a mais — um caminho raro, que termina numa navegação de
     *    qualquer forma. O caminho normal, que é todo render de todo usuário,
     *    deixa de pagar três esperas em fila.
     *  - A consulta das conexões continua morando no seam
     *    (`lib/channels/health`), não aqui: tela que monta o select de
     *    `channel_sessions` à mão foi o que deixou três seletores oferecendo
     *    canal arquivado (invariante `canais-selecionaveis`), e de quebra o
     *    filtro de estados fica LITERALMENTE o mesmo que decide o aviso da
     *    Central. Vigiado por
     *    `tests/unit/faixa-de-conexao-caida-vem-do-seam.test.tsx`, que EXECUTA
     *    este layout — a cerca anterior lia o texto-fonte e reprovava esta
     *    refatoração sem que nada tivesse quebrado.
     *  - QUEM enxerga o quê é decidido pelo cliente que o seam recebe
     *    (`daSessao`, acima): a mesma RLS que a rota do seletor de canais
     *    aplica. Vigiado por
     *    `tests/unit/faixa-respeita-os-canais-do-atendente.test.tsx`.
     */
    const [orgRes, conexoes, isEnrolled, mfaRequired, modulos, telefonia, redeSocial, conectados, atalhosLidos] = await Promise.all([
      admin
        .from("organizations")
        .select("onboarded_at, status, settings, timezone")
        .eq("id", activeOrg.orgId)
        .maybeSingle(),
      listarConexoesCaidas(daSessao, activeOrg.orgId),
      isMfaEnrolled(),
      requiresMfa(
        activeOrg.role,
        user.is_platform_admin,
        user.id,
        activeOrg.orgId,
      ),
      // Da INSTALAÇÃO, com a exceção DESTA empresa (#3868): decide se a porta de
      // um módulo opcional entra no menu. Sem linha da empresa = herda a instalação.
      modulosLigados(admin, activeOrg.orgId),
      // Da ORGANIZAÇÃO (#1290): a telefonia não tem chave de instalação que o app
      // leia — o que se mede é o tronco SIP que esta empresa salvou. Entra no
      // mesmo `Promise.all`, então custa a consulta mais lenta, não uma espera.
      telefoniaEmUso(admin, activeOrg.orgId),
      // #4075: conta social conectada — decide se o gatilho do comentário no
      // Instagram aparece no editor de regras. Pela SESSÃO: a leitura de canal
      // respeita a policy de quem pergunta, como a faixa de conexão caída.
      redeSocialEmUso(daSessao, activeOrg.orgId),
      // Módulos CONECTADOS desta organização (Spec 33, F4): alimenta o grupo "Módulos" do menu e
      // o ⌘K. Uma vez por requisição, no mesmo `Promise.all`. Lado seguro: erro vira lista vazia
      // e o CRM segue inteiro.
      modulosNaTela(activeOrg.orgId, user.idioma ? { locale: user.idioma } : {}).catch(
        (): Awaited<ReturnType<typeof modulosNaTela>> => [],
      ),
      atalhosDoMenu(),
    ]);
    atalhos = atalhosLidos;

    const orgRow = orgRes.data;
    // Erro de leitura LANÇA: `orgRow` nulo passava por "sem onboarding pendente
    // e não suspensa" e renderizava a casca de uma org que ninguém conseguiu ler.
    if (orgRes.error) {
      throw new Error(`organizacao_ilegivel: ${orgRes.error.message}`);
    }
    empresaConfiguradaEm = (orgRow?.onboarded_at as string | null | undefined) ?? null;
    conexoesCaidas = conexoes;
    enrolled = isEnrolled;
    needsMfaGate = mfaRequired;

    // Suspensão ANTES de onboarding: a org suspensa que nunca terminou o
    // onboarding ia para `/onboarding` e escapava da tela da suspensão.
    if (!ehOperante(orgRow?.status)) redirect("/account-suspended");
    if (orgRow && !orgRow.onboarded_at && !user.support) {
      // #5127: quem ACEITOU UM CONVITE não é mandado ao wizard da empresa. Numa
      // instalação nova o dono convida o time antes de terminar a configuração,
      // e o convidado caía em `/onboarding/welcome` — o assistente que configura
      // uma empresa que não é dele (o passo da chave da IA, por exemplo, exige
      // `admin`). Ele segue para o CRM; o wizard continua acessível pela URL.
      //
      // A marca de "entrou por convite" é `user_organizations.invited_by`, que
      // o aceite de convite (`fn_accept_team_invite`) e a criação de membro pela
      // Equipe (`app/api/v1/team/users/route.ts`) preenchem. Ficam no
      // wizard os vínculos sem `invited_by` (dono criado pelo cadastro,
      // `bootstrap-owner`, provisionamento externo, vínculo antigo ou criado à
      // mão) e o DONO de um tenant aberto pelo painel de plataforma, que entra
      // como `admin` convidado por quem abriu.
      //
      // Esse dono convidado é reconhecido pelo CONVIDADOR, não pelo papel: o
      // convite dele veio do administrador de plataforma, e o aceite como
      // admin APAGA o vínculo provisório desse administrador
      // (`fn_accept_team_invite`, migration 0237). Quem convida alguém que
      // continua na empresa — o dono que convida um admin no meio do wizard
      // (#5127), ou o próprio dono convidando o time — manda o convidado para
      // o CRM. Só o admin cujo convidador já não é membro fica com o wizard:
      // ele é o único que pode terminar a configuração.
      //
      // A leitura é SÓ neste ramo raro: organização já configurada não paga
      // nenhuma consulta a mais, e o caminho normal de `/app` não muda.
      const { data: vinculo } = await admin
        .from("user_organizations")
        .select("invited_by")
        .eq("organization_id", activeOrg.orgId)
        .eq("user_id", user.id)
        .maybeSingle();
      const convidadorId = (vinculo?.invited_by as string | null | undefined) ?? null;
      let vaiAoWizard = convidadorId === null;
      if (!vaiAoWizard && roleAtLeast(activeOrg.role, "admin")) {
        const { data: convidador } = await admin
          .from("user_organizations")
          .select("user_id")
          .eq("organization_id", activeOrg.orgId)
          .eq("user_id", convidadorId)
          .is("revoked_at", null)
          .maybeSingle();
        vaiAoWizard = !convidador;
      }
      if (vaiAoWizard) redirect("/onboarding");
    }
    // G4-02: expõe visibility_mode ao client (inbox decide visões visíveis).
    // Fonte confiável (admin client, org do cookie validado) — nunca do body.
    const mode = (orgRow?.settings as { visibility_mode?: VisibilityMode } | null)
      ?.visibility_mode;
    activeOrg = {
      ...activeOrg,
      visibility_mode: mode ?? DEFAULT_VISIBILITY_MODE,
      // Mesma linha de `settings` já lida acima — nenhuma consulta a mais.
      cliente_pela_agenda: clientePelaAgendaLigado(orgRow?.settings),
      // #3644 — a regra da venda também decide se o funil de clientes está em
      // uso: o menu e o selo do quadro não podem sumir de uma organização que
      // roteia por ela. Mesma linha de `settings`, nenhuma consulta a mais.
      cliente_pela_venda: clientePelaVendaLigado(orgRow?.settings),
      modulos_ligados: modulos,
      // Mesma linha de `settings` já lida acima — nenhuma consulta a mais.
      capacidades_ligadas: capacidadesLigadas(orgRow?.settings, modulos, telefonia, redeSocial),
      // Só slug e título descem ao navegador; o endereço do serviço fica no servidor.
      modulos_conectados: conectados.map((m) => ({ slug: m.slug, titulo: m.titulo })),
    };

    // A faixa do teste grátis (spec da cobrança §9): uma consulta a mais SÓ com
    // a cobrança ligada (quem não administra só vê o atraso). Falha aberta na INFORMAÇÃO: sem a
    // leitura, nenhuma faixa — o que ela diz não trava nada.
    if (modulos.includes("cobranca")) {
      const { data, error } = await admin
        .from("cobranca_assinaturas")
        .select("estado, trial_ate, vencida_desde, cancela_no_fim, proximo_vencimento, link_de_pagamento, provedor")
        .eq("organization_id", activeOrg.orgId)
        .maybeSingle();
      if (error) {
        logger.warn("app: assinatura ilegível — sem faixa da cobrança", {
          organization_id: activeOrg.orgId,
          codigo: error.code,
        });
      } else {
        orgFuso = orgRow?.timezone ?? null;
        faixa = faixaDaCobranca(data, new Date(), roleAtLeast(activeOrg.role, "admin"));
      }
    }

    // `marcaDaInstalacao()` é memoizada por TTL no PROCESSO (`lib/branding/
    // instalacao.ts`), e a derivação da cor é cacheada por régua+semente em
    // `resolve.ts` — a marca custa uma consulta a cada 30s e um lookup de Map
    // por render, não uma derivação de rampa por requisição.
    const marca = resolverMarcaDaOrganizacao(
      orgRow?.settings ?? null,
      await marcaDaInstalacao(),
      env,
    );

    // SÓ quando a cor veio mesmo da organização. Se ela não configurou nada, a
    // resolução devolve a cor da instalação — e reemiti-la aqui, escopada no
    // `<body>`, seria repetir no documento um bloco que já vale pela raiz. Além
    // de bytes, custaria a única pergunta que a presença do bloco responde.
    if (marca.origens.cor === "organizacao") {
      // Os `motivos` de uma cor recusada NÃO são registrados aqui de propósito:
      // este caminho roda para todo tenant a cada render, e um aviso por
      // organização no log da instalação é como um alarme deixa de ser lido. O
      // laço de retorno desta feature é a tela `/app/settings/marca`, que mostra
      // os motivos para quem pode consertá-los — o admin daquela organização.
      cssDaOrganizacao = cssDaMarca(marca.cor, ESCOPO_DA_ORGANIZACAO).css;
    }

    // A cor que a empresa definiu na tela Marca vence a cor de ação do template.
    aparencia = aparenciaDeSettings(orgRow?.settings);
    cssDaAparencia = cssDaAparenciaDaOrganizacao(aparencia, marca.origens.cor === "organizacao");

    cssDoTemaDaExtensao = await temaDaExtensao;

    // Desce para o menu CAMPO A CAMPO, e só o campo que a organização definiu.
    // Sem a condição por campo, `marca.name` seria o nome da instalação (ou o
    // padrão do produto) e o menu passaria a ler um caminho novo para exibir
    // exatamente o que já exibia — trocando a fonte sem trocar o valor, que é
    // como se cria uma regressão invisível. E, com o logo no mesmo objeto, uma
    // condição só (a do nome) faria a organização que definiu apenas a cor
    // arrastar junto um `logoUrl` que ela não escolheu.
    //
    // `origens` é a resposta de `primeiroDefinido` (`lib/branding/resolve.ts`),
    // que ignora valor vazio e desce: quando ele diz "organizacao", o valor é
    // não-vazio e já veio trimado — por isso a barra lateral nunca recebe `""`
    // desta origem.
    //
    // `origens.logoUrl === "organizacao"` passou a ser ALCANÇÁVEL na onda do
    // upload: `camadaDaOrganizacao` declara o logo a partir de
    // `settings.branding.logo_path`. A condição foi escrita aqui uma onda ANTES
    // do produtor existir, de propósito — foi o que fez o upload por organização
    // ser só a camada, sem mais uma passada pela casca inteira.
    const marcaDoTenant = {
      logoDarkUrl: marca.logoDarkUrl ?? null,
      ...(marca.origens.nome === "organizacao" ? { nome: marca.name } : {}),
      ...(marca.origens.logoUrl === "organizacao" && marca.logoUrl !== null
        ? { logoUrl: marca.logoUrl }
        : {}),
    };
    if (Object.keys(marcaDoTenant).length > 0) {
      activeOrg = { ...activeOrg, marca: marcaDoTenant };
    }
  } else {
    const [isEnrolled, mfaRequired, atalhosLidos] = await Promise.all([
      isMfaEnrolled(),
      requiresMfa(undefined, user.is_platform_admin, user.id, undefined),
      atalhosDoMenu(),
    ]);
    atalhos = atalhosLidos;
    enrolled = isEnrolled;
    needsMfaGate = mfaRequired;
  }

  // Cadastrar e provar são perguntas diferentes: o `MfaEnrollGate` abaixo cuida
  // de quem a política obriga a cadastrar; isto, de quem JÁ tem fator e ainda
  // não o provou nesta sessão — com ou sem política.
  await exigirProvaDeMfa();

  // A entrada `/app` redireciona AQUI, e não só em `page.tsx`: a página vive
  // dentro do Suspense de `loading.tsx`, e um `redirect()` ali sai DEPOIS de o
  // Next ter respondido 200 com a casca — vira redireção no navegador, segundo
  // documento, e as chamadas do primeiro são abortadas. O layout fica fora
  // dessa fronteira, então aqui ainda dá 307. Depois de todas as guardas acima,
  // para nenhuma delas (onboarding, suspensão, MFA) ser pulada.
  //
  // SÓ na carga de documento, que o navegador marca com `Sec-Fetch-Dest:
  // document` (Fetch Metadata). Num pedido RSC — navegação do cliente, prefetch,
  // e o `redirect("/app")` de uma Server Action, que o Next busca por dentro — o
  // redirect no layout entrou em laço: medido depois do login, 1.346 pedidos a
  // `/app/inbox` abortados com `ERR_INSUFFICIENT_RESOURCES` (provável: o roteador
  // reusa nas rotas irmãs o layout que guardou com o redirect). Filtrar pelo
  // cabeçalho `rsc` NÃO bastou — a resposta da Server Action seguiu trazendo o
  // redirect do layout e o laço continuou. Fora da carga de documento, quem
  // redireciona segue sendo `page.tsx`, como antes.
  const pedido = await headers();
  if (pedido.get("x-pathname") === "/app" && pedido.get("sec-fetch-dest") === "document") {
    redirect(
      homeDaInterface(
        activeOrg?.interface_settings,
        user.is_platform_admin && !user.support,
        activeOrg?.role ?? null,
      ),
    );
  }

  // Read sidebar collapsed state SSR to avoid flash.
  const store = await cookies();
  const collapsed = store.get("sidebar_collapsed")?.value === "1";

  const impersonating = user.support ? {
    agencyId: user.support.agency_id, tenantId: user.support.organization_id, tenantName: user.support.name,
    expiresAt: user.support.expires_at, accessMode: user.support.access_mode,
  } : null;

  // O CONTRATO DE OCUPAÇÃO DO RODAPÉ (issue #1305) envolve a casca E as peças de
  // voz. O `VoiceCallProvider` desenha o painel de chamada DEPOIS dos children,
  // ou seja: o painel é IRMÃO do `AppShell`, não filho dele. Um provedor por
  // dentro do `VoiceCallProvider` deixaria o painel de fora — ele declararia o
  // que ocupa e ninguém descontaria, que é exatamente o defeito da #1305.
  // Os recados de quem mantém o sistema: decidido AQUI, no servidor, para o
  // cabeçalho não pular e para o navegador de quem não vê não pedir rota
  // nenhuma. Com o canal dormente (sem chave), é `false` sem tocar no banco;
  // com ele ativo, só o dono da instalação paga a leitura.
  const comRecados = await recadosNoCabecalho(user);

  const shell = (
    <ProvedorDaOcupacaoDoRodape>
      <AtalhosDoMenuProvider atalhos={atalhos}>
      <VoiceCallProvider>
        <AppShell
          sidebarCollapsed={collapsed}
          podeAtender={Boolean(activeOrg && roleAtLeast(activeOrg.role, "agent"))}
          recados={comRecados}
        >
          {children}
        </AppShell>
        {activeOrg?.capacidades_ligadas?.includes("assistente_do_crm") &&
          user.support?.access_mode !== "support_readonly" &&
          roleAtLeast(activeOrg.role, "manager") && (
            <AssistenteFlutuante
              key={`${activeOrg.orgId}:${user.id}`}
              organizacao={activeOrg.orgId}
              usuario={user.id}
            />
          )}
      </VoiceCallProvider>
      </AtalhosDoMenuProvider>
    </ProvedorDaOcupacaoDoRodape>
  );

  return (
    // O idioma envolve a árvore inteira e recebe o código PRONTO — ele não
    // pergunta quem está logado. Ver `lib/i18n/IdiomaProvider`: foi o
    // acoplamento com a autenticação que derrubou 32 casos.
    <IdiomaProvider locale={user.idioma}>
    <AuthProvider user={user} activeOrg={activeOrg}>
      {/*
        A COR DA ETIQUETA, uma leitura por tela.

        O chip aparece em LISTA — uma fila de duzentas conversas desenha quatro
        centenas deles — e todos consultam o mesmo mapa, montado uma vez aqui.
        Um `useQuery` por chip seria o mesmo cache (o react-query deduplica a
        rede), mas cada atualização acordaria todas as assinaturas.

        Dentro do `AuthProvider` porque a leitura é da organização ativa, e FORA
        do `AppShell` porque o gate de MFA substitui a casca: o mapa precisa
        sobreviver ao portão, e não ser relido quando ele sai.
      */}
      <ProvedorDeCoresDasEtiquetas>
      <InterfaceRefresh userId={user.id} org={activeOrg} support={!!user.support} />
      {/*
        O MARCADOR da marca da organização — o elemento cuja existência define o
        escopo `body:has([data-marca-org])` (lib/branding/css.ts).

        `contents` não gera caixa: no box tree os filhos continuam sendo filhos
        diretos do `<body>`, então nada de layout, `position` ou `flex` muda. O
        que este elemento existe para fazer é EXISTIR — e sumir junto com esta
        subárvore quando o logout navega para `/login`.

        Envolve TUDO, e não a div do `AppShell`, porque aquela div é irmã dos dois
        banners e é SUBSTITUÍDA quando o `MfaEnrollGate` bloqueia (ele renderiza
        um `fixed inset-0` no lugar dos children). O admin de tenant recém-criado
        veria a tela de cadastro de MFA — a PRIMEIRA tela dele — com a cor da
        instalação, e depois o resto do produto com a dele.
      */}
      <div data-marca-org="" {...atributosDaAparencia(aparencia)} className="contents">
        <EstiloDaAparencia css={cssDaAparencia} />
        <EstiloDaMarcaDaOrganizacao css={cssDaOrganizacao} />
        <EstiloDoTemaDaExtensao css={cssDoTemaDaExtensao} />
        {/* As faixas medidas: a casca e o Inbox descontam a altura delas. */}
        <FaixasDeCima>
          <ImpersonateBanner impersonating={impersonating} />
          <ConexaoCaidaBanner caidas={conexoesCaidas} />
          <SaldoDaIaBanner />
          <AtualizacaoAgendadaBanner />
          {faixa !== null && <FaixaDaCobranca faixa={faixa} fuso={orgFuso} />}
          {/* Montada UMA vez, e só para quem vê recados. A de segurança e a de
              estreia empilham; as outras esperam o topo livre. */}
          {comRecados && <FaixaDeRecado />}
          {/* Sempre a ÚLTIMA: não disputa o topo com os avisos de cobrança e de conexão. */}
          <FaixaDeVersaoNova versaoCarregada={process.env.APP_VERSION ?? ""} />
        </FaixasDeCima>
        {/* Sempre montado: quem tem o cadastro obrigatório de MFA por fazer não
            recebe o modal (a faixa já avisa), e o modal TRAVA essa decisão no
            primeiro render — a revalidação da Server Action de cadastro vira
            `enrolled` e abriria o modal por cima dos códigos de recuperação. */}
        <AtualizacaoAgendadaModal
          suporte={!!user.support}
          mfaPendente={needsMfaGate && !enrolled}
        />
        {needsMfaGate ? (
          // Gate always mounted for MFA-required roles; it latches the blocking
          // decision client-side so the enroll Server Action's revalidation
          // can't tear down the recovery-codes screen mid-flow.
          <MfaEnrollGate enrolled={enrolled}>{shell}</MfaEnrollGate>
        ) : (
          shell
        )}
        {/* Fora do gate: o "cadastro de MFA pendente" é travado na primeira renderização.
            Impersonação e sessão de suporte não montam (ver o componente). */}
        {!user.support && (
          <NovidadesModal
            arquivo={releasesAteAVersao(ARQUIVO_DE_NOVIDADES, process.env.APP_VERSION)}
            versaoInstalada={process.env.APP_VERSION}
            cadastroDeMfaPendente={needsMfaGate && !enrolled}
            empresaConfiguradaEm={empresaConfiguradaEm}
          />
        )}
      </div>
      </ProvedorDeCoresDasEtiquetas>
    </AuthProvider>
    </IdiomaProvider>
  );
}

/** O CSS do tema de extensão escolhido pela organização, ou `null`. Nunca rejeita. */
async function lerCssDoTemaDaExtensao(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
): Promise<string | null> {
  try {
    const temaTrace = await admin
      .from("organization_extensions")
      .select(
        "configuration," +
          "extension_installations!organization_extensions_installation_id_fkey(" +
          "extension_artifacts!extension_installations_artifact_id_fkey(manifest))",
      )
      .eq("organization_id", orgId)
      .eq("enabled", true)
      .limit(50);
    if (temaTrace.error) return null;
    const linhas = (temaTrace.data ?? [])
      .map(linhaBrutaDeTema)
      .filter((linha): linha is NonNullable<typeof linha> => linha !== null);
    const temaEscolhido = temaAplicavel(linhas);
    return temaEscolhido === null ? null : cssDaExtensaoDeTema(temaEscolhido).css;
  } catch {
    return null;
  }
}
