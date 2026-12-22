/**
 * As chaves do canal de recados (desenho: C6). Puro: recebe as linhas do banco e
 * o `.env`, devolve a decisão.
 *
 * Resolução de cada chave: o `.env` que desliga vence e trava; linha no banco
 * vale (só `ligado` liga); sem linha, ligado — e só chega aqui quem nunca
 * escolheu nada, porque toda escolha grava as TRÊS linhas. A leitura do banco
 * que falhou é tratada antes, por quem chama: tudo desligado.
 */
import { CHAVE } from "./estado";

export type Interruptor = "geral" | "avisos" | "oportunidades";

export const INTERRUPTORES: readonly Interruptor[] = ["geral", "avisos", "oportunidades"];

export const CHAVE_DO_INTERRUPTOR: Readonly<Record<Interruptor, string>> = {
  geral: CHAVE.GERAL,
  avisos: CHAVE.AVISOS,
  oportunidades: CHAVE.OPORTUNIDADES,
};

const LIGADO = "ligado";
const DESLIGADO = "desligado";

/** O que o `.env` diz das três chaves (`env.RECADOS_*`). */
export type AmbienteDosRecados = Readonly<Record<string, string | undefined>>;

export type Chaves = Readonly<Record<Interruptor, boolean>>;

export interface Preferencias extends Chaves {
  /** Desligada pelo `.env`: a tela mostra travada e não religa. */
  readonly travadas: Chaves;
}

/** O que, no `.env`, deixa a decisão com a tela. Um "ligado" aqui nunca religa nada. */
const DEIXA_COM_A_TELA: ReadonlySet<string> = new Set(["", LIGADO, "on", "true", "1"]);

/**
 * O `.env` desliga e trava com QUALQUER valor que não seja vazio nem um "ligado"
 * — `desligado`, `off`, `false`, `0`, em maiúsculas ou não, e também o erro de
 * digitação. É a mesma regra da linha do banco (só `ligado` liga): quem escreveu
 * algo nesta variável quis desligar, e o valor que não reconhecemos cai do lado
 * de não buscar. A tela mostra a chave travada, então o engano fica à vista.
 */
function travadaPeloAmbiente(chave: string, ambiente: AmbienteDosRecados): boolean {
  return !DEIXA_COM_A_TELA.has((ambiente[chave] ?? "").trim().toLowerCase());
}

/** A escolha registrada para uma chave, ou `null` quando ninguém escolheu. */
function escolha(chave: string, linhas: ReadonlyMap<string, string>, ambiente: AmbienteDosRecados): boolean | null {
  if (travadaPeloAmbiente(chave, ambiente)) return false;
  const linha = linhas.get(chave);
  if (linha !== undefined) return linha === LIGADO;
  return null;
}

export function resolverPreferencias(linhas: ReadonlyMap<string, string>, ambiente: AmbienteDosRecados): Preferencias {
  const valor = (i: Interruptor) => escolha(CHAVE_DO_INTERRUPTOR[i], linhas, ambiente) ?? true;
  const travada = (i: Interruptor) => travadaPeloAmbiente(CHAVE_DO_INTERRUPTOR[i], ambiente);
  return {
    geral: valor("geral"),
    avisos: valor("avisos"),
    oportunidades: valor("oportunidades"),
    travadas: { geral: travada("geral"), avisos: travada("avisos"), oportunidades: travada("oportunidades") },
  };
}

/**
 * A regra de um tipo de recado. Um tipo novo, numa versão futura, entra nesta
 * tabela; se for comercial e ainda não tiver linha própria, herda Oportunidades.
 * Sempre exige a chave geral: um tipo novo nunca nasce ligado para quem desligou tudo.
 */
export interface RegraDoTipo {
  readonly chave: string;
  readonly comercial: boolean;
}

export const TIPOS = {
  aviso: { chave: CHAVE.AVISOS, comercial: false },
  oportunidade: { chave: CHAVE.OPORTUNIDADES, comercial: true },
} as const satisfies Record<string, RegraDoTipo>;

export function tipoLigado(regra: RegraDoTipo, linhas: ReadonlyMap<string, string>, ambiente: AmbienteDosRecados): boolean {
  if (!(escolha(CHAVE.GERAL, linhas, ambiente) ?? true)) return false;
  const propria = escolha(regra.chave, linhas, ambiente);
  if (propria !== null) return propria;
  return regra.comercial ? (escolha(CHAVE.OPORTUNIDADES, linhas, ambiente) ?? true) : true;
}

export type OrigemDaEscolha = "configuracoes" | "estreia" | "recado";

export interface PedidoDeEscolha {
  readonly geral?: boolean;
  readonly avisos?: boolean;
  readonly oportunidades?: boolean;
  readonly origem: OrigemDaEscolha;
}

export type EscolhaAplicada =
  | {
      readonly ok: true;
      readonly de: Chaves;
      readonly para: Chaves;
      /** As TRÊS linhas, sempre: nenhuma fica para cair no padrão. */
      readonly linhas: Readonly<Record<string, string>>;
      /** Só ligar uma chave em Configurações conta como pedir para ver (C5, a). */
      readonly pediuParaVer: boolean;
    }
  | { readonly ok: false; readonly motivo: "travado"; readonly interruptor: Interruptor };

/**
 * Aplica uma escolha feita pela tela sobre o estado EFETIVO atual. O que o pedido
 * não toca fica como está — inclusive quando "como está" veio do padrão —, e é
 * isso que impede "ligar avisos" de religar oportunidades por omissão.
 */
export function aplicarEscolha(
  pedido: PedidoDeEscolha,
  linhas: ReadonlyMap<string, string>,
  ambiente: AmbienteDosRecados,
): EscolhaAplicada {
  const atual = resolverPreferencias(linhas, ambiente);
  for (const i of INTERRUPTORES) {
    if (pedido[i] === true && atual.travadas[i]) return { ok: false, motivo: "travado", interruptor: i };
  }
  const de: Chaves = { geral: atual.geral, avisos: atual.avisos, oportunidades: atual.oportunidades };
  const para: Chaves = {
    geral: pedido.geral ?? de.geral,
    avisos: pedido.avisos ?? de.avisos,
    oportunidades: pedido.oportunidades ?? de.oportunidades,
  };
  return {
    ok: true,
    de,
    para,
    linhas: Object.fromEntries(INTERRUPTORES.map((i) => [CHAVE_DO_INTERRUPTOR[i], para[i] ? LIGADO : DESLIGADO])),
    pediuParaVer: pedido.origem === "configuracoes" && INTERRUPTORES.some((i) => !de[i] && para[i]),
  };
}
