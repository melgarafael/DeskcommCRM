/**
 * A LEITURA DO TRAÇO DO TURNO — o que a tela mostra, derivado do recibo.
 *
 * O recibo (`lib/agent-engine/agent/recibo-do-traco.ts`) é o vocabulário
 * FECHADO do traço: ele já recusou PII, chave, prosa de erro e JSON
 * arbitrário na borda da rota. Esta camada não decide o que é seguro mostrar —
 * ela decide como MOSTRAR o que passou por lá: em que ordem os passos
 * aparecem, como um identificador longo vira rótulo curto e como os números
 * das ferramentas se resumem em uma linha.
 *
 * Regra que vale aqui e custa caro quando quebrada: **a tela nunca espalha o
 * objeto da linha**. Ela monta a lista de passos campo a campo, a partir
 * daquilo que o recibo declara. Um `{...traco}` numa tela é o caminho pelo
 * qual um dia entra um telefone.
 *
 * Módulo puro, sem `t()`: texto de tela mora na tela, que é onde o guarda de
 * espanhol consegue cobrá-lo.
 */
import type { reciboDoTraco } from "@/lib/agent-engine/agent/recibo-do-traco";

export type ReciboDoTraco = ReturnType<typeof reciboDoTraco>;
export type FerramentaNoRecibo = ReciboDoTraco["ferramentas"][number];
export type FonteNoRecibo = ReciboDoTraco["kb_sources"][number];

/** Quanto do identificador basta para reconhecer o turno sem virar parede de texto. */
const CARACTERES_DO_CODIGO = 8;
/** O hash do material é SHA-256: 12 caracteres já distinguem duas versões. */
const CARACTERES_DO_HASH = 12;

/**
 * O rótulo curto de um id. `null` quando não há id — a tela diz isso com todas
 * as letras em vez de inventar um número.
 *
 * Só aceita id: passa por aqui `job_id` e `preview_run_id`. Contato, conversa e
 * telefone NÃO são identificação do turno.
 */
export function codigoCurto(identificador: string | null): string | null {
  if (identificador === null || identificador === "") return null;
  const compacto = identificador.replace(/-/g, "");
  if (compacto.length <= CARACTERES_DO_CODIGO) return compacto;
  return compacto.slice(0, CARACTERES_DO_CODIGO);
}

/** O que a lista resume de um turno, sem abrir o rastro inteiro. */
export interface ResumoDasFerramentas {
  total: number;
  ok: number;
  falharam: number;
  bloqueadas: number;
}

/**
 * Conta as ferramentas por desfecho. `estado` é `null` quando o recibo não
 * reconheceu o valor — conta no total e em nenhum dos baldes, porque somar o
 * desconhecido em "ok" seria mentir a favor.
 */
export function resumoDasFerramentas(
  ferramentas: readonly FerramentaNoRecibo[],
): ResumoDasFerramentas {
  let ok = 0;
  let falharam = 0;
  let bloqueadas = 0;
  for (const ferramenta of ferramentas) {
    if (ferramenta.estado === "ok") ok += 1;
    else if (ferramenta.estado === "falhou") falharam += 1;
    else if (ferramenta.estado === "bloqueada") bloqueadas += 1;
  }
  return { total: ferramentas.length, ok, falharam, bloqueadas };
}

/**
 * Um passo do rastro: as ferramentas na sequência registrada (a única ordem de
 * tempo que o traço guarda), depois as skills que entraram (gravadas por nome),
 * depois as fontes de conhecimento ligadas ao agente, fotografadas no turno.
 *
 * A ordem importa — é ela que responde "por que o turno terminou assim". A
 * lista de ferramentas vem do vetor JSON gravado pelo próprio turno; reordenar
 * aqui (por nome, por duração) apagaria a única informação de sequência que
 * existe.
 */
export type PassoDoRastro =
  | {
      tipo: "ferramenta";
      ordem: number;
      nome: string | null;
      estado: FerramentaNoRecibo["estado"];
      erro: string | null;
      duracao_ms: number | null;
    }
  | { tipo: "skill"; versao_id: string | null }
  | { tipo: "fonte"; id: string | null; hashCurto: string | null; ligada: boolean | null };

export function passosDoRastro(
  traco: Pick<ReciboDoTraco, "ferramentas" | "skills" | "kb_sources">,
): PassoDoRastro[] {
  const passos: PassoDoRastro[] = [];
  traco.ferramentas.forEach((ferramenta, indice) => {
    passos.push({
      tipo: "ferramenta",
      ordem: indice + 1,
      nome: ferramenta.nome,
      estado: ferramenta.estado,
      erro: ferramenta.erro,
      duracao_ms: ferramenta.duracao_ms,
    });
  });
  for (const skill of traco.skills) passos.push({ tipo: "skill", versao_id: skill.versao_id });
  for (const fonte of traco.kb_sources) {
    passos.push({
      tipo: "fonte",
      id: fonte.id,
      hashCurto: fonte.hash === null ? null : fonte.hash.slice(0, CARACTERES_DO_HASH),
      ligada: fonte.ligada,
    });
  }
  return passos;
}

/** A lista de ferramentas foi cortada no teto do traço? A tela avisa, não esconde. */
export function houveCorte(traco: Pick<ReciboDoTraco, "ferramentas_truncadas">): boolean {
  return traco.ferramentas_truncadas === true;
}
