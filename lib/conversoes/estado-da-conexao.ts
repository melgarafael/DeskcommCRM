/**
 * O que a TELA precisa saber — e nada além.
 *
 * ⚠️ O TOKEN NUNCA SAI DAQUI. A leitura devolve apenas SE existe credencial
 * gravada, nunca o valor. É o mesmo contrato da tela do Google (0201): o campo
 * de segredo volta vazio e "vazio" significa "mantenha o que está lá". Devolver
 * o token para pré-preencher o input o colocaria no HTML de uma página que o
 * browser cacheia — e o segredo passaria a viver em disco de cliente.
 *
 * ─── Por que as pendências vêm junto ────────────────────────────────────────
 *
 * Invariante 6 da doutrina: "o que acontece quando falta configuração é
 * VISÍVEL". Uma tela que só mostrasse os campos do formulário responderia
 * "está conectado?" e deixaria a pergunta que importa sem resposta — "então por
 * que minhas vendas não aparecem no gerenciador?". As duas moram na mesma tela
 * porque são a mesma pergunta do ponto de vista de quem paga a mídia.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { PlataformaDeAnuncio } from "@/lib/plataformas-de-anuncio/types";
import { EVENTOS_DE_ETAPA_NO_CANAL, rotuloDoEventoDaMeta } from "./regras-meta";

export interface EstadoDaConexao {
  conectada: boolean;
  datasetId: string | null;
  temToken: boolean;
  habilitada: boolean;
  testEventCode: string | null;
}

export interface PendenciaDeEnvio {
  plataforma: string;
  leadId: string;
  evento: string;
  status: string;
  motivo: string | null;
  detalhe: string | null;
  valorCentavos: number | null;
  tentadoEm: string;
  tituloDoLead: string | null;
}

export async function lerEstadoDaConexao(
  admin: SupabaseClient,
  organizationId: string,
  plataforma: PlataformaDeAnuncio = "meta_ads",
): Promise<EstadoDaConexao> {
  const { data } = await admin
    .from("ad_platform_connections")
    // `access_token_encrypted` NÃO entra no select: o que não é lido não vaza
    // por descuido de quem serializar a resposta depois.
    .select("dataset_id, test_event_code, enabled, access_token_encrypted")
    .eq("organization_id", organizationId)
    .eq("platform", plataforma)
    .maybeSingle();

  const linha = data as {
    dataset_id: string | null;
    test_event_code: string | null;
    enabled: boolean;
    access_token_encrypted: string | null;
  } | null;

  return {
    conectada: Boolean(linha),
    datasetId: linha?.dataset_id ?? null,
    // Booleano derivado, e o valor morre nesta função.
    temToken: Boolean(linha?.access_token_encrypted),
    habilitada: linha?.enabled ?? false,
    testEventCode: linha?.test_event_code ?? null,
  };
}

/**
 * As vendas de anúncio que NÃO foram reportadas, mais recentes primeiro.
 *
 * Só linhas com atribuição chegam ao livro-razão (ver o cabeçalho de
 * `envio.handler.ts`), então tudo que aparece aqui é uma venda que DEVERIA ter
 * ido e não foi. Sem esse filtro na origem, a tela mostraria toda venda orgânica
 * como pendência e ninguém leria a lista duas vezes.
 */
export async function lerPendencias(
  admin: SupabaseClient,
  organizationId: string,
  limite = 20,
): Promise<PendenciaDeEnvio[]> {
  const { data } = await admin
    .from("ad_conversion_dispatches")
    .select(
      "lead_id, event_name, platform, status, reason, detail, value_cents, attempted_at, crm_leads(title)",
    )
    .eq("organization_id", organizationId)
    .neq("status", "sent")
    .order("attempted_at", { ascending: false })
    .limit(limite);

  return ((data ?? []) as unknown[]).map((linha) => {
    const l = linha as {
      lead_id: string;
      event_name: string;
      platform: string;
      status: string;
      reason: string | null;
      detail: string | null;
      value_cents: number | null;
      attempted_at: string;
      crm_leads: { title: string | null } | { title: string | null }[] | null;
    };
    const lead = Array.isArray(l.crm_leads) ? l.crm_leads[0] : l.crm_leads;
    return {
      leadId: l.lead_id,
      evento: l.event_name ?? "Purchase",
      plataforma: l.platform,
      status: l.status,
      motivo: l.reason,
      detalhe: l.detail,
      valorCentavos: l.value_cents,
      tentadoEm: l.attempted_at,
      tituloDoLead: lead?.title ?? null,
    };
  });
}

/** Quantas vendas foram reportadas com sucesso — o contraponto da lista acima. */
export async function contaEnviadas(
  admin: SupabaseClient,
  organizationId: string,
): Promise<number> {
  const { count } = await admin
    .from("ad_conversion_dispatches")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .eq("status", "sent");
  return count ?? 0;
}

/** Os rótulos da tela, da MESMA lista que o envio usa, unidos com "ou" no fim. */
const EVENTOS_QUE_O_CANAL_REPASSA = EVENTOS_DE_ETAPA_NO_CANAL.map(
  (e) => `"${rotuloDoEventoDaMeta(e)}"`,
)
  .join(", ")
  .replace(/, ([^,]*)$/, " ou $1");

/**
 * O texto que o operador lê. O banco guarda slug estável; a tradução mora aqui,
 * para a contagem não depender do idioma de quem salvou — e para cada motivo
 * dizer O QUE FAZER, não só o que houve. "sem_valor" sem a instrução seguinte
 * manda a pessoa procurar um defeito que não existe.
 */
export const MOTIVO_LEGIVEL: Record<string, string> = {
  aguardando_processamento:
    "A plataforma recebeu o envio. A confirmação será consultada automaticamente.",
  processamento_demorado:
    "A plataforma não concluiu em 24 horas. Consulte o gerenciador e use o botão para verificar novamente.",
  reprocessamento_solicitado: "Reprocessamento agendado. Acompanhe o resultado nesta tela.",
  nova_tentativa_agendada: "Falha temporária. Uma nova tentativa foi agendada automaticamente.",
  evento_de_teste:
    "Evento recebido em modo de teste. Desative o teste antes de reportar conversões reais.",
  sem_valor:
    'A venda fechou sem valor preenchido. A Meta exige valor e moeda em uma compra — preencha o valor do negócio e use o botão de reprocessamento. No Google, você também pode escolher enviar a venda sem valor em "Valor do negócio".',
  sem_conexao:
    "Nenhuma conta de anúncios conectada nesta organização. Preencha o formulário acima.",
  conta_google_do_clique_ausente:
    "O clique não tem um ID de conta do Google Ads válido. Confira o parâmetro google_customer_id no link de rastreamento.",
  conta_google_do_clique_divergente:
    "O clique pertence a outra conta do Google Ads. A conversão não foi enviada a este destino.",
  google_sem_clique_sem_telefone:
    "A origem Google não tem identificador de clique e o evento sairia sem nenhum identificador: o telefone em hash não está ativo na conexão Google, a regra da etapa não envia o telefone ou o contato não tem telefone válido. Ajuste o que faltar e use o botão de reprocessamento.",
  origem_google_do_negocio_ausente:
    "Não foi possível ligar esta venda ao clique que originou o negócio. Confira a origem no negócio e o rastreamento; com vários destinos, a origem do contato não é usada como substituta.",
  destino_google_venda_pausado:
    "O destino de venda da conta deste clique está pausado. Confira Vendas por conta do Google Ads; a venda não é encaminhada a outra conta.",
  anterior_a_configuracao:
    "O evento ocorreu antes da configuração ou reativação deste destino. Não foi enviado automaticamente; confira a origem antes de solicitar reprocessamento.",
  // Este motivo é lido em quatro situações, e o texto tem de ser verdade em todas:
  //   1. o canal ainda não repassa o evento (o `Lead` de quem veio pela página);
  //   2. o canal PASSOU a repassar depois (pendência antiga de um evento que
  //      entrou na lista): a nova tentativa já pode sair pelo canal, sem conexão
  //      direta;
  //   3. a conexão direta foi configurada depois: a nova tentativa vai por ela;
  //   4. nada mudou: a nova tentativa volta para cá.
  // Por isso ele fala da ÚLTIMA TENTATIVA (não de um "não sai" permanente), manda
  // tentar de novo pelo botão e só pede a conexão direta quando o canal não
  // repassa o evento. O registro guarda o evento com que nasceu (o retrato,
  // `meta_event_name`) e a nova tentativa o respeita: mudar os EVENTOS da etapa
  // vale para os PRÓXIMOS movimentos e não troca o evento DESTE registro. O texto
  // fala em eventos, e não em "escolhas": os identificadores e o mínimo exigido
  // são lidos da regra atual a cada tentativa (terceira auditoria).
  evento_fora_do_canal: `Na última tentativa, este evento de etapa não saiu pelo canal da conversa. Este registro mantém o evento com que foi criado. Para tentar de novo, use o botão “Verificar ou tentar novamente”; se o canal não repassar o evento (é o caso do Lead de quem veio pela página do anúncio), configure antes a conexão direta da Meta no formulário acima. Mudar os eventos da etapa vale só para os próximos movimentos: pelo canal saem ${EVENTOS_QUE_O_CANAL_REPASSA}.`,
  identificadores_exigidos_ausentes:
    "A etapa exige identificadores que este evento não leva. Complete o contato ou reduza o mínimo exigido na regra da etapa; o evento não foi enviado.",
  conexao_desabilitada: "A conexão existe mas está desligada. Ligue o envio no formulário acima.",
  credencial_incompleta:
    "Falta o identificador do destino ou o token. Complete o formulário acima.",
  cifra_indisponivel:
    "Esta instalação está sem a chave mestra de criptografia — quem instalou o sistema precisa configurá-la. Reconectar pela tela não resolve.",
  plataforma_sem_transporte:
    "O lead veio de uma plataforma para a qual ainda não sabemos reportar conversão.",
  recusado_pela_plataforma: "A plataforma recusou o envio. O detalhe ao lado é a resposta dela.",
};
