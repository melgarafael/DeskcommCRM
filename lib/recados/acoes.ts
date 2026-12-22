/**
 * As escritas que a tela pede (desenho: C12). Cada uma devolve se algo MUDOU —
 * a rota audita só nesse caso. Nenhuma busca nada.
 *
 * Quem chama já conferiu `podeVerRecados`.
 */
import { gravarLinhasDaInstalacao, gravarSeAusente } from "@/lib/instalacao/config";

import { recadosEmMemoria } from "./busca";
import {
  CHAVE,
  apagarFaixaEmExibicao,
  faixaParaGravar,
  gravarUmaVez,
  iso,
  lerEstadoDosRecados,
  marcasParaGravar,
  trocarMarcas,
} from "./estado";
import { chavesEmVigor } from "./chaves";
import type { EventoDaEstreia } from "./estreia";
import { aplicarEventoDaFaixa, aplicarMarcas, type MarcaPedida } from "./faixa";
import type { Chaves, Interruptor, PedidoDeEscolha } from "./preferencias";
import { CHAVE_DO_INTERRUPTOR, INTERRUPTORES, aplicarEscolha, resolverPreferencias } from "./preferencias";
import { ambienteDosRecados, lerContextoDosRecados, vistaDosRecados } from "./painel";

type Falha = { readonly ok: false; readonly motivo: "erro_interno" };
const FALHA: Falha = { ok: false, motivo: "erro_interno" };

/** Quantas vezes uma gravação das marcas relê e refaz a conta quando outro pedido gravou no meio. */
const TENTATIVAS = 3;

/** As linhas que cada evento da estreia grava, uma vez só. */
const GRAVA: Readonly<Record<EventoDaEstreia, readonly string[]>> = {
  aviso_exibido: [CHAVE.AVISO_EXIBIDO_EM],
  estreia_fechada: [CHAVE.ESTREIA_FECHADA_EM],
  // Abrir a apresentação também conta como a estreia ter sido mostrada.
  apresentacao_aberta: [CHAVE.APRESENTACAO_VISTA_EM, CHAVE.AVISO_EXIBIDO_EM],
  pediu_para_ver: [CHAVE.PEDIU_PARA_VER_EM],
};

/** `POST .../estreia`. `gravou` = a primeira gravação do evento (só ela audita). */
export async function registrarEventoDaEstreia(
  evento: EventoDaEstreia,
  agora: number = Date.now(),
): Promise<{ readonly ok: true; readonly gravou: boolean } | Falha> {
  const [principal, ...outras] = GRAVA[evento];
  if (principal === undefined) return FALHA;
  const gravou = await gravarUmaVez(principal, agora);
  if (gravou === "erro") return FALHA;
  for (const chave of outras) if ((await gravarUmaVez(chave, agora)) === "erro") return FALHA;
  return { ok: true, gravou };
}

/**
 * `PATCH .../preferencias`. Depois da primeira escolha as TRÊS linhas existem;
 * com `origem: "configuracoes"` e alguma chave passando a ligada, grava também o
 * pedido para ver.
 *
 * Só as chaves que o pedido NOMEOU são sobrescritas. As outras são gravadas
 * apenas se ainda não têm linha: entre a leitura e a gravação cabe outra escolha
 * (outra aba, outro aparelho), e regravar o que este pedido não nomeou com o
 * valor lido antes religaria o que a outra acabou de desligar.
 */
export async function alterarPreferencias(
  pedido: PedidoDeEscolha,
  ator: string | null,
  agora: number = Date.now(),
): Promise<
  | { readonly ok: true; readonly de: Chaves; readonly para: Chaves; readonly pediuParaVer: boolean }
  | { readonly ok: false; readonly motivo: "travado"; readonly interruptor: Interruptor }
  | Falha
> {
  const estado = await lerEstadoDosRecados(chavesEmVigor().map((c) => c.id));
  if (estado === "erro") return FALHA;
  const ambiente = ambienteDosRecados();
  const escolha = aplicarEscolha(pedido, estado.linhas, ambiente);
  if (!escolha.ok) return escolha;

  const ficaram = new Map(estado.linhas);
  const nomeadas: Record<string, string> = {};
  for (const interruptor of INTERRUPTORES) {
    const linha = CHAVE_DO_INTERRUPTOR[interruptor];
    const valor = escolha.linhas[linha];
    if (valor === undefined) return FALHA;
    if (pedido[interruptor] !== undefined) {
      nomeadas[linha] = valor;
      ficaram.set(linha, valor);
    } else if (!estado.linhas.has(linha)) {
      // Sem linha na leitura: grava o que valia, e fica com o que estiver lá se
      // outra escolha chegou primeiro.
      const ficou = await gravarSeAusente(linha, valor, { ehSegredo: false });
      if (ficou === null) return FALHA;
      ficaram.set(linha, ficou);
    }
  }
  if (!(await gravarLinhasDaInstalacao(nomeadas, ator))) return FALHA;
  if (escolha.pediuParaVer && (await gravarUmaVez(CHAVE.PEDIU_PARA_VER_EM, agora)) === "erro") return FALHA;

  const { geral, avisos, oportunidades } = resolverPreferencias(ficaram, ambiente);
  return { ok: true, de: escolha.de, para: { geral, avisos, oportunidades }, pediuParaVer: escolha.pediuParaVer };
}

/** `POST .../faixa`. Só os ids da faixa que o servidor escolhe AGORA contam. */
export async function registrarEventoDaFaixa(
  evento: "exibida" | "encerrada",
  ids: readonly string[],
  ator: string | null,
  agora: number = Date.now(),
): Promise<{ readonly ok: true; readonly mudou: boolean; readonly ids: readonly string[] } | Falha> {
  for (let tentativa = 0; tentativa < TENTATIVAS; tentativa++) {
    const ctx = await lerContextoDosRecados();
    if (ctx === "erro") return FALHA;
    const memoria = recadosEmMemoria();
    const { visiveis, faixa } = vistaDosRecados(ctx, memoria, agora);
    const mudanca = aplicarEventoDaFaixa(evento, ids, faixa, { ...ctx.estado, visiveis }, agora);
    if (!mudanca.mudou) return { ok: true, mudou: false, ids: mudanca.ids };

    // As marcas primeiro, e só se ninguém gravou desde a leitura: a faixa relida
    // pode já não existir (a lista foi aberta), e aí não há o que anunciar.
    const idsDoArquivo = new Set(memoria.arquivo?.recados.map((r) => r.id) ?? []);
    const trocou = await trocarMarcas(ctx.estado.linhas, marcasParaGravar(mudanca.marcas, idsDoArquivo));
    if (trocou === "erro") return FALHA;
    if (!trocou) continue;

    const linhas: Record<string, string> = {};
    if (mudanca.faixaEmExibicao) linhas[CHAVE.FAIXA_EM_EXIBICAO] = faixaParaGravar(mudanca.faixaEmExibicao);
    if (mudanca.ultimaFaixaOportunidadeEm !== undefined) {
      linhas[CHAVE.ULTIMA_FAIXA_OPORTUNIDADE_EM] = iso(mudanca.ultimaFaixaOportunidadeEm);
    }
    if (!(await gravarLinhasDaInstalacao(linhas, ator))) return FALHA;
    if (mudanca.faixaEmExibicao === null && !(await apagarFaixaEmExibicao())) return FALHA;
    return { ok: true, mudou: true, ids: mudanca.ids };
  }
  return FALHA;
}

/** `PATCH .../marcas`, em lote: abrir a gaveta marca todos os listados numa chamada. */
export async function marcarRecados(
  pedidas: Readonly<Record<string, MarcaPedida>>,
): Promise<{ readonly ok: true; readonly mudou: boolean; readonly aplicadas: Readonly<Record<string, MarcaPedida>> } | Falha> {
  for (let tentativa = 0; tentativa < TENTATIVAS; tentativa++) {
    const estado = await lerEstadoDosRecados(chavesEmVigor().map((c) => c.id));
    if (estado === "erro") return FALHA;
    // Sem arquivo confirmado na memória não há o que marcar — e podar contra uma
    // lista vazia apagaria todas as marcas.
    const idsDoArquivo = new Set(recadosEmMemoria().arquivo?.recados.map((r) => r.id) ?? []);
    const { mudou, marcas, aplicadas } = aplicarMarcas(estado.marcas, pedidas, idsDoArquivo);
    if (!mudou) return { ok: true, mudou: false, aplicadas };
    const trocou = await trocarMarcas(estado.linhas, marcasParaGravar(marcas, idsDoArquivo));
    if (trocou === "erro") return FALHA;
    if (trocou) return { ok: true, mudou: true, aplicadas };
  }
  return FALHA;
}
