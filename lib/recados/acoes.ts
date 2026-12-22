/**
 * As escritas que a tela pede (desenho: C12). Cada uma devolve se algo MUDOU —
 * a rota audita só nesse caso. Nenhuma busca nada.
 *
 * Quem chama já conferiu `podeVerRecados`.
 */
import { gravarLinhasDaInstalacao } from "@/lib/instalacao/config";

import { recadosEmMemoria } from "./busca";
import { CHAVE, apagarFaixaEmExibicao, faixaParaGravar, gravarUmaVez, iso, lerEstadoDosRecados, marcasParaGravar } from "./estado";
import { chavesEmVigor } from "./chaves";
import type { EventoDaEstreia } from "./estreia";
import { aplicarEventoDaFaixa, aplicarMarcas, type MarcaPedida } from "./faixa";
import type { Chaves, Interruptor, PedidoDeEscolha } from "./preferencias";
import { aplicarEscolha } from "./preferencias";
import { ambienteDosRecados, lerContextoDosRecados, vistaDosRecados } from "./painel";

type Falha = { readonly ok: false; readonly motivo: "erro_interno" };
const FALHA: Falha = { ok: false, motivo: "erro_interno" };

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
 * `PATCH .../preferencias`. Grava as TRÊS linhas; com `origem: "configuracoes"` e
 * alguma chave passando a ligada, grava também o pedido para ver.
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
  const escolha = aplicarEscolha(pedido, estado.linhas, ambienteDosRecados());
  if (!escolha.ok) return escolha;
  if (!(await gravarLinhasDaInstalacao(escolha.linhas, ator))) return FALHA;
  if (escolha.pediuParaVer && (await gravarUmaVez(CHAVE.PEDIU_PARA_VER_EM, agora)) === "erro") return FALHA;
  return { ok: true, de: escolha.de, para: escolha.para, pediuParaVer: escolha.pediuParaVer };
}

/** `POST .../faixa`. Só os ids da faixa que o servidor escolhe AGORA contam. */
export async function registrarEventoDaFaixa(
  evento: "exibida" | "encerrada",
  ids: readonly string[],
  ator: string | null,
  agora: number = Date.now(),
): Promise<{ readonly ok: true; readonly mudou: boolean; readonly ids: readonly string[] } | Falha> {
  const ctx = await lerContextoDosRecados();
  if (ctx === "erro") return FALHA;
  const memoria = recadosEmMemoria();
  const { visiveis, faixa } = vistaDosRecados(ctx, memoria, agora);
  const mudanca = aplicarEventoDaFaixa(evento, ids, faixa, { ...ctx.estado, visiveis }, agora);
  if (!mudanca.mudou) return { ok: true, mudou: false, ids: mudanca.ids };

  const idsDoArquivo = new Set(memoria.arquivo?.recados.map((r) => r.id) ?? []);
  const linhas: Record<string, string> = { [CHAVE.MARCAS]: marcasParaGravar(mudanca.marcas, idsDoArquivo) };
  if (mudanca.faixaEmExibicao) linhas[CHAVE.FAIXA_EM_EXIBICAO] = faixaParaGravar(mudanca.faixaEmExibicao);
  if (mudanca.ultimaFaixaOportunidadeEm !== undefined) {
    linhas[CHAVE.ULTIMA_FAIXA_OPORTUNIDADE_EM] = iso(mudanca.ultimaFaixaOportunidadeEm);
  }
  if (!(await gravarLinhasDaInstalacao(linhas, ator))) return FALHA;
  if (mudanca.faixaEmExibicao === null && !(await apagarFaixaEmExibicao())) return FALHA;
  return { ok: true, mudou: true, ids: mudanca.ids };
}

/** `PATCH .../marcas`, em lote: abrir a gaveta marca todos os listados numa chamada. */
export async function marcarRecados(
  pedidas: Readonly<Record<string, MarcaPedida>>,
  ator: string | null,
): Promise<{ readonly ok: true; readonly mudou: boolean; readonly aplicadas: Readonly<Record<string, MarcaPedida>> } | Falha> {
  const estado = await lerEstadoDosRecados(chavesEmVigor().map((c) => c.id));
  if (estado === "erro") return FALHA;
  // Sem arquivo confirmado na memória não há o que marcar — e podar contra uma
  // lista vazia apagaria todas as marcas.
  const idsDoArquivo = new Set(recadosEmMemoria().arquivo?.recados.map((r) => r.id) ?? []);
  const { mudou, marcas, aplicadas } = aplicarMarcas(estado.marcas, pedidas, idsDoArquivo);
  if (!mudou) return { ok: true, mudou: false, aplicadas };
  if (!(await gravarLinhasDaInstalacao({ [CHAVE.MARCAS]: marcasParaGravar(marcas, idsDoArquivo) }, ator))) return FALHA;
  return { ok: true, mudou: true, aplicadas };
}
