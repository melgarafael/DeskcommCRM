/**
 * O PEDIDO DE COBRANÇA QUE VEM DO AGENTE (desenho §11.1). O modelo aponta o quê;
 * quem decide o valor é o servidor: preço do catálogo ou total da proposta
 * aceita. Valor combinado na conversa, ou agente freado, vira sugestão para uma
 * pessoa. O link e o código nunca voltam ao modelo: quem os entrega é o sistema.
 *
 * Sem conta, ou com a recusa certa do meio de pagamento, cobra pela chave Pix que a
 * empresa cadastrou. Gateway que não respondeu NÃO cai na chave: a cobrança pode
 * existir lá, e o cliente pagaria duas vezes. Conta de teste também não: a chave é real.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { canalGuardaAnexoDoCliente } from "@/lib/channels/capabilities";
import { comercialExigeHumanoViaSupabase } from "@/lib/escalacao/assunto-comercial";
import { idiomaDoAviso } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";
import { MOEDA_PADRAO, formatCents } from "@/lib/money";

import { lerAjustes } from "./ajustes";
import { avisarSobreCobranca, avisarSobreConta } from "./avisos";
import { COLUNAS_DA_COBRANCA, PIX_DA_EMPRESA, TABELA_DE_COBRANCAS, FalhaDaCobranca, pelaChaveDaEmpresa, type Cobranca } from "./cobranca";
import { criarCobranca, type MotivoDaRecusaDaCobranca, type PedidoDaCobranca, type ResultadoDaCobranca } from "./cobrar";
import { contaAtiva } from "./conta";
import { hojeNaEmpresa } from "./dia";
import { carimbarEnvio, mensagensDaCobranca, prepararEntrega, type MotivoDeNaoEnviar } from "./entregar";
import { agenteFreado } from "./freio";
import { sugerirCobranca } from "./sugestao";
import { VALOR_MAXIMO_CENTS } from "./vocabulario";

/** Quem leva as mensagens ao cliente, pela cadeia de travas do turno. `false` = a primeira não saiu. */
export type EntregadorDaCobranca = (cobrancaId: string, mensagens: readonly string[]) => Promise<boolean>;

export type OQueCobrar =
  | { tipo: "proposta_aceita" }
  | { tipo: "itens"; itens: readonly { codigo: string; quantidade: number }[] }
  | { tipo: "valor_combinado"; valorCents: number; descricao: string };

export interface PedidoDaIa {
  organizationId: string;
  conversationId: string;
  contactId: string;
  agentId: string;
  ator: Actor;
  requestId: string;
  oque: OQueCobrar;
  documento: string | null;
  entregar: EntregadorDaCobranca;
}

/**
 * O que o modelo recebe. `valor_cents` é o lastro do que ele disser ao cliente, então
 * só acompanha preço do servidor: o combinado na conversa volta sem ele.
 */
export type RespostaAoModelo =
  | { situacao: "a_caminho" | "a_equipe_confirma" | "ja_paga"; valor_cents?: number; mensagem: string }
  | { permitido: false; motivo: string; mensagem: string };

const recusa = (motivo: string, mensagem: string): RespostaAoModelo => ({ permitido: false, motivo, mensagem });
const COM_A_EQUIPE = "Não prometa o link: passe a conversa para uma pessoa da equipe, que cuida do pagamento.";

const FRASE_DO_IMPEDIMENTO: Record<MotivoDeNaoEnviar, string> = {
  contato_bloqueado: "este contato não recebe mensagens.",
  contato_pessoal: "este contato é pessoal de alguém da equipe.",
  conversa_de_grupo: "não se cobra em conversa de grupo.",
  janela_fechada: "este canal não aceita mensagem livre agora.",
  canal_desconectado: "o canal desta conversa está desconectado.",
  numero_de_outro_atendente: "esta conversa está no número de uma pessoa da equipe.",
};
const FRASE_DA_RECUSA: Record<MotivoDaRecusaDaCobranca, string> = {
  falta_documento: "Falta o CPF ou CNPJ de quem vai pagar. Peça ao cliente e chame de novo com o campo documento.",
  documento_invalido: "O CPF ou CNPJ não é válido. Peça ao cliente para conferir e chame de novo.",
  valor_abaixo_do_minimo: "O valor está abaixo do mínimo que o meio de pagamento aceita. " + COM_A_EQUIPE,
  valor_invalido: "O valor cadastrado não pode ser cobrado. " + COM_A_EQUIPE,
  limite_de_abertas: "Este cliente já tem cobranças abertas demais. " + COM_A_EQUIPE,
  limite_do_dia: "Este cliente já recebeu cobranças demais hoje. " + COM_A_EQUIPE,
  gateway_fora: "O meio de pagamento não respondeu e nada foi criado. " + COM_A_EQUIPE,
  gateway_recusou: "O meio de pagamento recusou a cobrança. " + COM_A_EQUIPE,
  sem_conta: "A empresa não tem conta para receber. " + COM_A_EQUIPE,
  sem_chave_pix: "A empresa não tem conta para receber. " + COM_A_EQUIPE,
  conta_nao_abre: "A conta de recebimento da empresa precisa de atenção. " + COM_A_EQUIPE,
  chave_recusada: "A conta de recebimento da empresa precisa de atenção. " + COM_A_EQUIPE,
  prazo_invalido: "O prazo não pôde ser definido. " + COM_A_EQUIPE,
  contato_indisponivel: "Este contato não pode ser cobrado. " + COM_A_EQUIPE,
  negocio_invalido: "O negócio desta proposta não está mais aberto. " + COM_A_EQUIPE,
  proposta_ja_cobrada: "Esta proposta já tem uma cobrança aberta. " + COM_A_EQUIPE,
  sugestao_ja_decidida: "A equipe já decidiu esta cobrança. " + COM_A_EQUIPE,
};

/** Nada existe no gateway, e o cliente não tem o que corrigir. */
const CAI_NA_CHAVE: ReadonlySet<string> = new Set<MotivoDaRecusaDaCobranca>(["sem_conta", "conta_nao_abre", "chave_recusada", "gateway_fora", "gateway_recusou", "valor_abaixo_do_minimo"]);
/** As que não passam sozinhas: alguém precisa olhar a conta. */
const PEDEM_A_EQUIPE: ReadonlySet<string> = new Set<MotivoDaRecusaDaCobranca>(["conta_nao_abre", "chave_recusada", "gateway_recusou"]);

interface Resolvido {
  valorCents: number;
  descricao: string;
  /** `undefined` = o único negócio aberto. */
  leadId: string | null | undefined;
  propostaId: string | null;
  soSugere: boolean;
}

/** O pedido com o que a conversa diz do canal: `comprovanteAqui` = o canal guarda o arquivo do cliente. */
type PedidoNoCanal = PedidoDaIa & { comprovanteAqui: boolean };

export async function solicitarPagamento(admin: SupabaseClient, pedidoDaIa: PedidoDaIa): Promise<RespostaAoModelo> {
  let p: PedidoNoCanal = { ...pedidoDaIa, comprovanteAqui: true };
  if (await comercialExigeHumanoViaSupabase(admin, p.organizationId)) {
    return recusa("valores_com_a_equipe", "Nesta empresa, valores e negociação são com a equipe. " + COM_A_EQUIPE);
  }
  const [conta, ajustes] = await Promise.all([contaAtiva(admin, p.organizationId), lerAjustes(admin, p.organizationId)]);
  if (!conta && !ajustes.pix) return recusa("sem_conta", FRASE_DA_RECUSA.sem_conta);
  const entrega = await prepararEntrega(admin, { organizationId: p.organizationId, conversationId: p.conversationId, userId: null });
  if (!entrega || entrega.contactId !== p.contactId) return recusa("fora_da_conversa", "Só dá para cobrar o cliente desta conversa.");
  if (entrega.impedimento) return recusa(entrega.impedimento, `Não dá para cobrar aqui: ${FRASE_DO_IMPEDIMENTO[entrega.impedimento]} ${COM_A_EQUIPE}`);
  // Sem número, quem escreve é um visitante que ninguém identificou: no chat do site só sai o que
  // tem preço no catálogo, que é público. Proposta mostraria o total de outra pessoa.
  if (!entrega.porTelefone && p.oque.tipo !== "itens") return recusa("canal_sem_numero", "Neste canal a cobrança é feita pela equipe. " + COM_A_EQUIPE);

  p = { ...p, comprovanteAqui: canalGuardaAnexoDoCliente(entrega.provider) };

  // Uma cobrança por mensagem do cliente: a reexecução do turno cai na mesma chave.
  const pedidaNa = await ultimaDoCliente(admin, p);
  if (!pedidaNa) return recusa("sem_pedido", "O cliente ainda não escreveu nesta conversa. Não cobre sem ele pedir.");

  const r = await resolver(admin, p);
  if ("permitido" in r || "situacao" in r) return r;
  if (r.valorCents <= 0 || r.valorCents > VALOR_MAXIMO_CENTS) return recusa("valor_invalido", FRASE_DA_RECUSA.valor_invalido);
  const valor = formatCents(r.valorCents, MOEDA_PADRAO);

  // Antes de sugerir: "manda de novo" vale também para o agente freado e para o valor que uma pessoa já aprovou.
  const aberta = await abertaIgual(admin, p, r);
  if (aberta?.status === "criando") return demorando(aberta);
  if (aberta) return entregarAoCliente(admin, p, aberta);

  if (r.soSugere || (await agenteFreado(admin, p.organizationId, p.agentId))) {
    await sugerirCobranca(admin, {
      organizationId: p.organizationId,
      conversationId: p.conversationId,
      contactId: p.contactId,
      leadId: r.leadId ?? null,
      propostaId: r.propostaId,
      agentId: p.agentId,
      provedor: conta?.provider ?? PIX_DA_EMPRESA,
      valorCents: r.valorCents,
      descricao: r.descricao,
      chave: `ia-sugestao:${pedidaNa}`,
    });
    return {
      situacao: "a_equipe_confirma",
      ...(r.soSugere ? {} : { valor_cents: r.valorCents }),
      mensagem: `Uma pessoa da equipe vai confirmar a cobrança de ${valor} e enviar a forma de pagar nesta conversa. Diga isso ao cliente, sem dizer que vai chamar ou passar para alguém. Não diga que ela já foi enviada.`,
    };
  }

  const pedido: PedidoDaCobranca = {
    organizationId: p.organizationId,
    conversationId: p.conversationId,
    contactId: p.contactId,
    ...(r.leadId === undefined ? {} : { leadId: r.leadId }),
    valorCents: r.valorCents,
    descricao: r.descricao,
    venceEm: somarDias(await hojeNaEmpresa(admin, p.organizationId), ajustes.prazo_dias),
    venceSozinha: true,
    // Item avulso só registra: pagar um item não prova que o negócio inteiro fechou.
    aoPagar: r.propostaId && conta?.mode !== "teste" ? "ganhar_negocio" : "so_registrar",
    documento: p.documento,
    chaveDeIdempotencia: `ia:${pedidaNa}`,
    origem: "ia",
    criadoPorAgenteId: p.agentId,
    propostaId: r.propostaId,
    criadoPorUserId: null,
    ator: p.ator,
    requestId: p.requestId,
  };
  const criada = await criarPorOndeDer(admin, pedido, ajustes.pix !== null && conta?.mode !== "teste");
  if (!criada.ok) {
    if (criada.motivo === "ainda_criando") return demorando(criada.cobranca);
    return recusa(criada.motivo, FRASE_DA_RECUSA[criada.motivo]);
  }
  const c = criada.cobranca;
  if (c.valor_cents !== r.valorCents || c.descricao !== r.descricao) {
    return recusa("ja_cobrou_nesta_mensagem", `Já saiu uma cobrança de ${formatCents(c.valor_cents, c.moeda)} em resposta a esta mensagem do cliente. Para cobrar outra coisa, espere ele responder.`);
  }
  return entregarAoCliente(admin, p, c);
}

async function criarPorOndeDer(admin: SupabaseClient, pedido: PedidoDaCobranca, temChave: boolean): Promise<ResultadoDaCobranca> {
  const pelaChave: PedidoDaCobranca = { ...pedido, pelaChaveDaEmpresa: true, chaveDeIdempotencia: `${pedido.chaveDeIdempotencia}:chave` };
  // Esta mensagem já saiu pela chave: tentar o gateway de novo abriria a segunda cobrança dela.
  if (await jaSaiuPelaChave(admin, pelaChave)) return criarCobranca(admin, pelaChave);
  const r = await criarCobranca(admin, pedido);
  if (r.ok || r.motivo === "ainda_criando") return r;
  // `gateway_recusou` sem código é a que ficou sem resposta e a conferência encerrou: a equipe já foi avisada lá.
  if (PEDEM_A_EQUIPE.has(r.motivo) && !(r.motivo === "gateway_recusou" && !r.detalhe?.codigo)) {
    await avisarSobreConta(admin, pedido.organizationId, {
      titulo: "O meio de pagamento recusou uma cobrança da IA",
      corpo: "Motivo informado: {codigo}. Abra Receber pagamentos e confira a conta.",
      valores: { codigo: r.detalhe?.codigo ?? r.motivo },
    });
  }
  return temChave && CAI_NA_CHAVE.has(r.motivo) ? criarCobranca(admin, pelaChave) : r;
}

async function jaSaiuPelaChave(admin: SupabaseClient, p: PedidoDaCobranca): Promise<boolean> {
  const { data, error } = await admin.from(TABELA_DE_COBRANCAS).select("id").eq("organization_id", p.organizationId).eq("chave_de_idempotencia", p.chaveDeIdempotencia).maybeSingle();
  if (error) throw new FalhaDaCobranca("cobrança ilegível pela chave", error.code);
  return data !== null;
}

/** A conferência periódica a reencontra e avisa a equipe, que manda o link. */
const demorando = (c: Cobranca): RespostaAoModelo => ({
  situacao: "a_equipe_confirma",
  valor_cents: c.valor_cents,
  mensagem: "O meio de pagamento está demorando. Diga ao cliente que o link chega em alguns minutos por aqui e não peça outra cobrança.",
});

async function ultimaDoCliente(admin: SupabaseClient, p: PedidoDaIa): Promise<string | null> {
  const { data, error } = await admin
    .from("messages")
    .select("id")
    .eq("organization_id", p.organizationId)
    .eq("conversation_id", p.conversationId)
    .eq("direction", "inbound")
    .order("sent_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new FalhaDaCobranca("mensagem do cliente ilegível", error.code);
  return (data as { id: string } | null)?.id ?? null;
}

async function resolver(admin: SupabaseClient, p: PedidoNoCanal): Promise<Resolvido | RespostaAoModelo> {
  if (p.oque.tipo === "valor_combinado") {
    return { valorCents: p.oque.valorCents, descricao: p.oque.descricao, leadId: undefined, propostaId: null, soSugere: true };
  }
  if (p.oque.tipo === "itens") return daLoja(admin, p.organizationId, p.oque.itens);
  return daProposta(admin, p);
}

async function daLoja(admin: SupabaseClient, organizationId: string, itens: readonly { codigo: string; quantidade: number }[]): Promise<Resolvido | RespostaAoModelo> {
  const quantidades = new Map<string, number>();
  for (const i of itens) quantidades.set(i.codigo, (quantidades.get(i.codigo) ?? 0) + i.quantidade);
  const { data, error } = await admin
    .from("catalog_products")
    .select("codigo, nome, preco_cents, moeda")
    .eq("organization_id", organizationId)
    .eq("ativo", true)
    .in("codigo", [...quantidades.keys()]);
  if (error) throw new FalhaDaCobranca("catálogo ilegível", error.code);
  const produtos = new Map(((data ?? []) as { codigo: string; nome: string; preco_cents: number; moeda: string }[]).map((x) => [x.codigo, x]));
  const faltando = [...quantidades.keys()].filter((c) => !produtos.has(c));
  if (faltando.length > 0) {
    return recusa("item_nao_encontrado", `Não achei no catálogo: ${faltando.join(", ")}. Procure o produto antes e use o código que a busca devolve.`);
  }
  let valorCents = 0;
  const nomes: string[] = [];
  for (const [codigo, quantidade] of quantidades) {
    const produto = produtos.get(codigo)!;
    // Preço zero é preço que ninguém cadastrou; outra moeda, o Pix não cobra.
    if (produto.preco_cents <= 0 || produto.moeda !== MOEDA_PADRAO) return recusa("item_sem_preco", `${produto.nome} não tem preço que dê para cobrar por aqui. ${COM_A_EQUIPE}`);
    valorCents += Number(produto.preco_cents) * quantidade;
    nomes.push(quantidade > 1 ? `${quantidade}x ${produto.nome}` : produto.nome);
  }
  return { valorCents, descricao: nomes.join(", ").slice(0, 200), leadId: undefined, propostaId: null, soSugere: false };
}

async function daProposta(admin: SupabaseClient, p: PedidoNoCanal): Promise<Resolvido | RespostaAoModelo> {
  const { data, error } = await admin
    .from("crm_proposals")
    .select("id, lead_id, titulo, total_cents, moeda, lead:crm_leads!inner(status)")
    .eq("organization_id", p.organizationId)
    .eq("contact_id", p.contactId)
    .eq("status", "aceita")
    .order("decided_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new FalhaDaCobranca("proposta ilegível", error.code);
  const proposta = data as unknown as { id: string; lead_id: string; titulo: string; total_cents: number; moeda: string; lead: { status: string } | null } | null;
  if (!proposta) return recusa("sem_proposta_aceita", "Este cliente não tem proposta aceita. Cobre pelo código do produto, ou informe o valor combinado para a equipe confirmar.");
  if (proposta.moeda !== MOEDA_PADRAO) return recusa("moeda_nao_cobravel", "A proposta está em outra moeda. " + COM_A_EQUIPE);
  // Em qualquer conversa do contato, criada pela IA ou por uma pessoa.
  // ponytail: as 200 mais novas; passa a filtrar no banco se um contato tiver mais que isso.
  const { data: doContato, error: erroDasCobrancas } = await admin
    .from(TABELA_DE_COBRANCAS)
    .select(COLUNAS_DA_COBRANCA)
    .eq("organization_id", p.organizationId)
    .eq("contact_id", p.contactId)
    .in("status", ["paga", "a_conferir", "pendente", "criando", "sugerida"])
    .order("created_at", { ascending: false })
    .limit(200);
  if (erroDasCobrancas) throw new FalhaDaCobranca("cobranças da proposta ilegíveis", erroDasCobrancas.code);
  const cobrancas = (doContato ?? []) as unknown as Cobranca[];
  const desta = (status: Cobranca["status"]) => cobrancas.find((c) => c.proposta_id === proposta.id && c.status === status);

  // A pessoa pode ter cobrado só um sinal: quitada é a soma chegar ao total.
  const pagoCents = cobrancas.filter((c) => c.proposta_id === proposta.id && c.status === "paga").reduce((soma, c) => soma + Number(c.valor_cents), 0);
  if (pagoCents > 0 && pagoCents >= Number(proposta.total_cents)) return { situacao: "ja_paga", valor_cents: pagoCents, mensagem: "O pagamento desta proposta já foi recebido. Diga isso ao cliente e não cobre de novo." };
  if (desta("a_conferir")) return recusa("pagamento_em_conferencia", "Já chegou dinheiro desta proposta e a equipe está conferindo. Não cobre de novo.");
  const aberta = desta("pendente");
  if (aberta) return entregarAoCliente(admin, p, aberta);
  const emAndamento = desta("criando") ?? desta("sugerida");
  if (emAndamento) {
    return { situacao: "a_equipe_confirma", valor_cents: emAndamento.valor_cents, mensagem: "A cobrança desta proposta já está com a equipe, que envia o link por aqui. Diga isso ao cliente e não peça outra cobrança." };
  }
  // Negócio já encerrado, ou com outra cobrança nele: pode ser o mesmo dinheiro. Uma pessoa decide.
  const negocioAberto = proposta.lead?.status === "open";
  return {
    valorCents: Number(proposta.total_cents),
    descricao: proposta.titulo.trim().slice(0, 200) || "Proposta",
    leadId: negocioAberto ? proposta.lead_id : null,
    propostaId: proposta.id,
    soSugere: !negocioAberto || cobrancas.some((c) => c.lead_id === proposta.lead_id || c.proposta_id === proposta.id),
  };
}

/**
 * "Manda de novo", nesta ou em outra conversa do contato: a cobrança aberta igual, criada
 * pela IA ou por uma pessoa, inclusive a que o gateway ainda não confirmou.
 * ponytail: ler e criar não é atômico; dois turnos do mesmo contato no mesmo instante ainda
 * criam duas. A proposta tem índice único; itens ganham um se isso aparecer.
 */
async function abertaIgual(admin: SupabaseClient, p: PedidoDaIa, r: Resolvido): Promise<Cobranca | null> {
  const { data, error } = await admin
    .from(TABELA_DE_COBRANCAS)
    .select(COLUNAS_DA_COBRANCA)
    .eq("organization_id", p.organizationId)
    .eq("contact_id", p.contactId)
    .in("status", ["criando", "pendente"])
    .eq("valor_cents", r.valorCents)
    .eq("descricao", r.descricao)
    .or(`gateway_id.not.is.null,provedor.eq.${PIX_DA_EMPRESA}`)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new FalhaDaCobranca("cobranças abertas ilegíveis", error.code);
  return (data as unknown as Cobranca | null) ?? null;
}

async function entregarAoCliente(admin: SupabaseClient, p: PedidoNoCanal, c: Cobranca): Promise<RespostaAoModelo> {
  const valor = formatCents(c.valor_cents, c.moeda);
  if (c.status !== "pendente") return recusa("cobranca_encerrada", `A cobrança de ${valor} pedida nesta mensagem não está mais aberta. ${COM_A_EQUIPE}`);
  const textos = mensagensDaCobranca(c, await idiomaDoAviso(admin, p.organizationId), p.comprovanteAqui);
  let saiu = false;
  try {
    saiu = textos.length > 0 && (await p.entregar(c.id, textos));
  } catch (e) {
    // A cobrança existe: falha de envio não pode virar "não cobrou".
    logger.warn("pagamentos.entrega_da_ia_falhou", { cobranca_id: c.id, erro: e instanceof Error ? e.name : "desconhecido" });
  }
  if (saiu) {
    await carimbarEnvio(admin, c);
    if (pelaChaveDaEmpresa(c)) {
      if (c.enviado_em === null) {
        await avisarSobreCobranca(admin, c.organization_id, c.id, {
          titulo: "A IA cobrou {valor} pela chave Pix da empresa",
          corpo: "O sistema não fica sabendo quando este Pix cai. Confira o extrato e marque a cobrança como paga.",
          valores: { valor },
          severity: "info",
        });
      }
      return {
        situacao: "a_caminho",
        valor_cents: c.valor_cents,
        mensagem: `O sistema está enviando ao cliente o código Pix de ${valor}. Não escreva código nem chave: diga só que está enviando, em uma frase curta. Quem confirma este pagamento é uma pessoa da equipe: nunca diga que ele foi recebido, nem se o cliente mandar o comprovante.`,
      };
    }
    return {
      situacao: "a_caminho",
      valor_cents: c.valor_cents,
      mensagem: `O sistema está enviando ao cliente a cobrança de ${valor}, com o link e o código Pix. Não escreva link nem código: diga só que está enviando, em uma frase curta.`,
    };
  }
  await avisarSobreCobranca(admin, c.organization_id, c.id, {
    titulo: "Uma cobrança ficou pronta e não foi enviada",
    corpo: "A IA criou a cobrança, mas a mensagem não saiu. Abra a cobrança e envie de novo, ou copie o link e mande ao cliente.",
    teste: c.conta?.mode === "teste",
  });
  return { situacao: "a_equipe_confirma", valor_cents: c.valor_cents, mensagem: `A cobrança de ${valor} foi criada, mas a mensagem não saiu. A equipe já foi avisada e vai enviar o link. Não diga que enviou.` };
}

export const somarDias = (dia: string, dias: number) => new Date(Date.parse(`${dia}T00:00:00Z`) + dias * 86_400_000).toISOString().slice(0, 10);
