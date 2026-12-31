/**
 * As regras de TELA dos recados: puras, sem React, para o servidor (o selo do
 * hub de Configurações) e o navegador lerem a mesma coisa. Quem escolhe faixa,
 * filtra recado e decide o que é buscado é `lib/recados/`, no servidor.
 */
import type { PainelDosRecados, RecadoNaTela } from "@/lib/recados/painel";
import type { Preferencias } from "@/lib/recados/preferencias";

/**
 * O vídeo da apresentação abre no YouTube, em outra aba — nunca embutido.
 *
 * ponytail: o endereço ainda não existe. Vazio = a entrada do vídeo não é
 * desenhada (nem a capa, nem "≈ 1 min"). Ao preencher, declare o host em
 * `HOSTS_DECLARADOS` de `tests/unit/branding.test.ts`.
 */
export const URL_DO_VIDEO_DA_APRESENTACAO: string = "";

export type TipoDeChave = "avisos" | "oportunidades";

/** O que cada chave da tela vale de fato: o tipo E a geral. */
export function chavesNaTela(p: Preferencias): Record<TipoDeChave, boolean> {
  return { avisos: p.geral && p.avisos, oportunidades: p.geral && p.oportunidades };
}

export function chavesTravadas(p: Preferencias): Record<TipoDeChave, boolean> {
  return {
    avisos: p.travadas.geral || p.travadas.avisos,
    oportunidades: p.travadas.geral || p.travadas.oportunidades,
  };
}

export type PedidoDeChaves = Partial<Record<"geral" | TipoDeChave, boolean>>;

/**
 * O corpo do PATCH para a tela ficar como pedido, nomeando SÓ o que o gesto
 * muda: o servidor sobrescreve apenas as chaves nomeadas, e uma chave repetida
 * aqui "por garantia" desfaria a escolha feita em outra aba um instante antes.
 *
 * A chave geral acompanha os tipos: desliga quando o último tipo desliga (é ela
 * que impede um tipo novo, numa versão futura, de nascer ligado para quem
 * desligou tudo) e religa quando algum volta. Ao RELIGAR a geral vão as três:
 * com ela desligada a tela mostra os dois tipos desligados, e mandar só
 * `geral: true` religaria por tabela o tipo que estava gravado como ligado.
 * O mesmo sem `atual` (a tela ainda não leu o painel).
 *
 * Vazio = nada a mudar: quem chama não grava nada.
 */
export function pedidoDeChaves(desejadas: Record<TipoDeChave, boolean>, atual: Preferencias | undefined): PedidoDeChaves {
  const geral = desejadas.avisos || desejadas.oportunidades;
  if (!atual || (geral && !atual.geral)) return { geral, ...desejadas };
  const naTela = chavesNaTela(atual);
  const pedido: PedidoDeChaves = {};
  if (geral !== atual.geral) pedido.geral = geral;
  if (desejadas.avisos !== naTela.avisos) pedido.avisos = desejadas.avisos;
  if (desejadas.oportunidades !== naTela.oportunidades) pedido.oportunidades = desejadas.oportunidades;
  return pedido;
}

export type EstadoCurto = "ligado" | "so_avisos" | "so_oportunidades" | "desligado" | "travado";

/**
 * O que a pessoa recebe de fato. Com marca própria, oportunidade nenhuma chega,
 * esteja a chave dela como estiver: sobram `so_avisos`, `desligado` e `travado`
 * — e `travado` é a chave dos avisos travada, a única que essa tela tem.
 * (`chavesNaTela` segue sendo a escolha gravada — é ela que as escritas mandam.)
 */
export function estadoCurto(p: Preferencias, marcaPropria: boolean): EstadoCurto {
  const travadas = chavesTravadas(p);
  if (travadas.avisos && (travadas.oportunidades || marcaPropria)) return "travado";
  const { avisos, oportunidades } = chavesNaTela(p);
  if (avisos && oportunidades && !marcaPropria) return "ligado";
  if (avisos) return "so_avisos";
  return oportunidades && !marcaPropria ? "so_oportunidades" : "desligado";
}

export const ehCritico = (r: RecadoNaTela): boolean => r.tipo === "aviso" && r.gravidade === "critico";

/** O crítico primeiro; o resto na ordem em que o servidor mandou. */
export function ordenarRecados(recados: readonly RecadoNaTela[]): RecadoNaTela[] {
  return [...recados.filter(ehCritico), ...recados.filter((r) => !ehCritico(r))];
}

export type PontoDoIcone = "erro" | "cheio" | "vazado" | null;

/**
 * O ponto do ícone. `recusaVista`: a gaveta já foi aberta nesta sessão do
 * navegador depois da recusa — estado só de tela, como o X do `AvisoFechavel`.
 */
export function pontoDoIcone(painel: PainelDosRecados, recusaVista: boolean): PontoDoIcone {
  const novos = painel.recados.filter((r) => !r.visto);
  if (novos.some(ehCritico)) return "erro";
  if (painel.estado.situacao === "recusado" && !recusaVista) return "erro";
  if (novos.some((r) => r.tipo === "aviso")) return "cheio";
  return novos.length > 0 ? "vazado" : null;
}

/** Destino que começa com "/" é tela deste sistema; o resto é o domínio de fora. */
export const ehDestinoInterno = (destino: string): boolean => destino.startsWith("/");

/** As situações em que a busca falhou sem nada de segurança a dizer. */
export function buscaFalhou(situacao: PainelDosRecados["estado"]["situacao"]): boolean {
  return situacao === "indisponivel" || situacao === "ilegivel" || situacao === "replay" || situacao === "erro_interno";
}
