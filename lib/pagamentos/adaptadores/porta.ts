/**
 * A PORTA DE ADAPTADORES do recebimento do cliente final (desenho de pagamentos
 * na conversa, §9). Um adaptador traduz UM gateway para este contrato e nada
 * mais: não recebe cliente do banco, não grava, não emite evento, não envia
 * mensagem. Quem decide o que a leitura significa (paga, a conferir, em dobro) é
 * o serviço, pela tabela de desfechos do §8.3.
 *
 * - NÃO existe leitor padrão de chave: a credencial da empresa entra no contexto
 *   a cada chamada. É o que impede a venda de cair na conta de quem hospeda.
 * - A situação é sempre RELIDA. `verificarAviso` devolve só a pista.
 * - Erro sobe como `ErroDoProvedor` (status e código), nunca com URL, cabeçalho
 *   ou corpo. O documento do pagador vai ao gateway e não volta em lugar nenhum.
 */
import type { Modo } from "@/lib/cobranca/provedores/contrato";
import { ErroDoProvedor } from "@/lib/erro-do-provedor";

export type { Modo };

export interface ContextoDoRecebimento {
  /** A credencial da conta que criou (ou vai criar) a cobrança, já decifrada. */
  chave: string;
  /** Identifica esta instalação no User-Agent e no nome do aviso. */
  marca: string;
  fetch?: typeof fetch;
  /** Só loopback (dublê do e2e), e então só chave de teste. */
  baseUrl?: string;
  esperar?: (ms: number) => Promise<void>;
}

/** `nao_lido`: a leitura falhou (permissão, rede). A tela não pode mostrar isso como "falta". */
export type ItemDeProntidao = "ok" | "falta" | "nao_lido";

/** O que se lê na CONTA. Endereço https e aviso registrado são conferidos pelo serviço. */
export interface ProntidaoDaConta {
  conta_aprovada: ItemDeProntidao;
  chave_pix: ItemDeProntidao;
  /** `falta` = o limite de hoje foi atingido. */
  limite_diario: ItemDeProntidao;
}

export type ResultadoDaConexao =
  | { ok: true; modo: Modo; conta: { id: string; nome: string | null }; prontidao: ProntidaoDaConta }
  | { ok: false; motivo: "chave_invalida" | "sem_permissao" | "provedor_fora" };

/** `manual`: o gateway recusou o cadastro por API; a tela mostra o passo à mão. */
export type AvisoPreparado = { avisoId: string } | { manual: { url: string; eventos: string[]; /** Só onde o gateway autentica por usuário e senha. */ usuario?: string } };

/** O que um aviso autêntico diz. É ponteiro para reler, nunca prova. */
export interface PistaDoAviso {
  /** O id INTEIRO: a deduplicação é por (conta, id do evento). */
  eventoId: string;
  tipo: string;
  provedorRef: string | null;
  referencia: string | null;
}

export type SituacaoNoGateway =
  | "pendente"
  | "atrasada"
  | "paga"
  | "cancelada"
  | "em_estorno"
  | "estornada"
  | "contestada"
  /** Situação que o adaptador não conhece: o serviço avisa a equipe, nunca adivinha. */
  | "desconhecida";

export interface CobrancaLida {
  provedorRef: string;
  referencia: string | null;
  situacao: SituacaoNoGateway;
  cobradoCents: number;
  /** A SOMA do que foi pago, já calculada pelo adaptador. */
  pagoCents: number;
  estornadoCents: number;
  /** Ids dos pagamentos que compõem `pagoCents`. */
  pagamentos: string[];
  /** Data civil (`AAAA-MM-DD`) que o gateway informa; ele não dá a hora. */
  pagoNoDia: string | null;
  venceNoDia: string;
}

/** O que se entrega ao cliente. Texto opaco: só o sistema envia, nunca o modelo. */
export interface MeiosDePagar {
  linkUrl: string | null;
  pixCopiaECola: string | null;
}

export interface Pagador {
  /** Id do contato no CRM: é por ele que o adaptador reencontra o cadastro que criou. */
  contatoRef: string;
  nome: string;
  /** CPF/CNPJ. `null` quando não foi pedido (o cadastro pode já existir no gateway). */
  documento: string | null;
  /** E.164, quando o contato tem. Há gateway que o exige no Pix. */
  telefone?: string | null;
}

export interface PedidoDeCobranca {
  pagador: Pagador;
  valorCents: number;
  /** Data civil `AAAA-MM-DD`, no fuso da empresa. */
  venceNoDia: string;
  descricao: string;
  /** O código curto do CRM (até 25 letras e dígitos). */
  referencia: string;
}

export interface Instrumento {
  id: string;
  formas: readonly "pix"[];
  dadosDoPagador: readonly "documento"[];
  devolveLink: boolean;
  devolveCopiaECola: boolean;
  validade: "dia";
  usoUnico: boolean;
  cancelavel: boolean;
  conciliavel: boolean;
  minimoCents: number;

  /** Pré-voo, antes de reservar. `null` = não falta nada. */
  faltaDoPagador(ctx: ContextoDoRecebimento, pagador: Pagador): Promise<"documento" | "documento_invalido" | null>;
  /** Erro daqui: use `nadaFoiCriado` para saber se a reserva pode ser encerrada. */
  criarCobranca(ctx: ContextoDoRecebimento, pedido: PedidoDeCobranca): Promise<CobrancaLida & MeiosDePagar>;
  /** Todas as que carregam a referência, da mais antiga para a mais nova. */
  buscarPorReferencia(ctx: ContextoDoRecebimento, referencia: string): Promise<CobrancaLida[]>;
  /** `null` = o gateway não conhece esse id nesta conta. */
  lerCobranca(ctx: ContextoDoRecebimento, provedorRef: string): Promise<CobrancaLida | null>;
  lerMeiosDePagar(ctx: ContextoDoRecebimento, provedorRef: string): Promise<MeiosDePagar>;
  /** Recusa por já estar paga não é erro: devolve o que foi relido. */
  cancelarCobranca(
    ctx: ContextoDoRecebimento,
    provedorRef: string,
  ): Promise<{ cancelada: true } | { cancelada: false; lida: CobrancaLida }>;
}

export interface AdaptadorDeRecebimento {
  /** Vai em `organization_payment_gateways.provider`. */
  id: string;
  nome: string;
  /** Para limpar a chave de erros e logs. */
  padraoDaChave: RegExp;
  modoDaChave(chave: string): Modo | null;
  testarConexao(ctx: ContextoDoRecebimento): Promise<ResultadoDaConexao>;
  /** O segredo é gerado e guardado (cifrado) por quem chama, ANTES desta chamada. */
  prepararAviso(ctx: ContextoDoRecebimento, aviso: { url: string; segredo: string; email: string }): Promise<AvisoPreparado>;
  /** `null` = o aviso não existe mais no gateway. */
  lerAviso(ctx: ContextoDoRecebimento, avisoId: string): Promise<{ ligado: boolean; filaInterrompida: boolean } | null>;
  removerAviso(ctx: ContextoDoRecebimento, avisoId: string): Promise<void>;
  /** `null` = não autêntico (401). Corpo estranho com segredo certo devolve pista vazia. */
  verificarAviso(corpoCru: string, headers: Headers, segredo: string): PistaDoAviso | null;
  instrumentos: Readonly<Record<string, Instrumento>>;
}

/**
 * Depois de um erro em `criarCobranca`: o gateway garantidamente NÃO criou?
 * Só então a reserva `criando` vira `cancelada` na hora. Rede, 5xx, 408 e
 * resposta ilegível são inconclusivos: consulte pela referência, nunca repita.
 */
export function nadaFoiCriado(erro: unknown): boolean {
  if (!(erro instanceof ErroDoProvedor)) return false;
  // Sem status e sem ser transitório: parou aqui, antes de qualquer envio.
  if (erro.status === null) return !erro.transitorio;
  return erro.status >= 400 && erro.status < 500 && erro.status !== 408;
}
