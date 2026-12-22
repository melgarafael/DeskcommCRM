/**
 * O verificador do arquivo de recados — a regra de aceitação do desenho (C2),
 * passos 2 a 11, NA ORDEM. O passo 1 (a resposta HTTP) e a persistência moram em
 * `busca.ts`; o 13 (72 h) é da exibição.
 *
 * Puro: recebe as chaves, as revogações e os pisos já lidos, e devolve a decisão
 * junto com o que precisa ser gravado ANTES de o arquivo valer (revogações e
 * pisos novos). Quem chama grava numa ida só; se a gravação falhar, o arquivo não
 * vale.
 */
import { assinaturaConfere, type ChaveDeRecados } from "./chaves";
import { ArquivoSchema, EnvelopeSchema, lerRecados, type Recado } from "./conteudo";
import type { DestinoDeOportunidade } from "./destinos";

const VINTE_E_QUATRO_HORAS_MS = 24 * 60 * 60 * 1000;

export interface ContextoDaVerificacao {
  readonly chaves: readonly ChaveDeRecados[];
  readonly revogadas: ReadonlySet<string>;
  /** `RECADOS_PISO_<ID>` lido, em ms. Chave sem linha não aparece. */
  readonly pisos: ReadonlyMap<string, number>;
  readonly agora: number;
  /** Só para teste: a lista de destinos de oportunidade compilada é vazia. */
  readonly destinosDeOportunidade?: readonly DestinoDeOportunidade[];
}

export interface ArquivoAceito {
  readonly emitidoEm: string;
  readonly recados: readonly Recado[];
  readonly descartados: number;
}

export type ResultadoDaVerificacao =
  | { readonly situacao: "ilegivel" | "atualize" | "recusado" | "replay" }
  | {
      readonly situacao: "aceito";
      readonly arquivo: ArquivoAceito;
      /** Ids a acrescentar a `RECADOS_CHAVES_REVOGADAS` (já sem os que estavam lá). */
      readonly novasRevogadas: readonly string[];
      /** Só os pisos que SUBIRAM, por id de chave, em ms. */
      readonly pisos: ReadonlyMap<string, number>;
      /** `emitido_em` passou do piso anterior: conteúdo novo, e não o mesmo arquivo rebuscado. */
      readonly conteudoNovo: boolean;
    };

/**
 * O piso de uma chave (passo 8). Sem linha: a RESERVA não tem piso; uma chave de
 * USO herda o maior piso entre as de uso não revogadas — é o que impede uma chave
 * nova de reexibir um arquivo de transição já aceito.
 */
function pisoDa(chave: ChaveDeRecados, ctx: ContextoDaVerificacao): number {
  const proprio = ctx.pisos.get(chave.id);
  if (proprio !== undefined) return proprio;
  if (chave.papel === "reserva") return Number.NEGATIVE_INFINITY;
  let maior = Number.NEGATIVE_INFINITY;
  for (const outra of ctx.chaves) {
    if (outra.papel !== "uso" || ctx.revogadas.has(outra.id)) continue;
    const piso = ctx.pisos.get(outra.id);
    if (piso !== undefined && piso > maior) maior = piso;
  }
  return maior;
}

function abrirJson(texto: string): unknown {
  try {
    return JSON.parse(texto) as unknown;
  } catch {
    return undefined;
  }
}

export function verificarArquivo(corpo: unknown, ctx: ContextoDaVerificacao): ResultadoDaVerificacao {
  // 2. Envelope.
  const envelope = EnvelopeSchema.safeParse(corpo);
  if (!envelope.success) return { situacao: "ilegivel" };
  const { assinaturas, conteudo } = envelope.data;

  // 3. As revogações já vêm lidas no contexto (a falha de leitura para antes, em `busca.ts`).
  // 4. Classifica cada assinatura.
  const validas: ChaveDeRecados[] = [];
  let invalidaOuRevogada = false;
  for (const { chave: id, assinatura } of assinaturas) {
    const chave = ctx.chaves.find((c) => c.id === id);
    if (!chave) continue; // desconhecida
    if (ctx.revogadas.has(chave.id)) {
      invalidaOuRevogada = true;
      continue;
    }
    if (assinaturaConfere(chave, conteudo, Buffer.from(assinatura, "base64"))) {
      if (!validas.some((v) => v.id === chave.id)) validas.push(chave);
    } else {
      invalidaOuRevogada = true;
    }
  }

  // 5. Nenhuma válida: alguém tentou com chave errada ou revogada → recusado (segurança);
  //    só chaves desconhecidas → esta imagem ficou para trás numa troca de chave.
  if (validas.length === 0) return { situacao: invalidaOuRevogada ? "recusado" : "atualize" };

  // 6. Conteúdo. Formato maior que o conhecido pede atualização, não é defeito.
  const aberto = abrirJson(conteudo);
  if (
    typeof aberto === "object" &&
    aberto !== null &&
    "formato" in aberto &&
    typeof aberto.formato === "number" &&
    aberto.formato > 1
  ) {
    return { situacao: "atualize" };
  }
  const arquivo = ArquivoSchema.safeParse(aberto);
  if (!arquivo.success) return { situacao: "ilegivel" };
  const emitidoEm = Date.parse(arquivo.data.emitido_em);

  // 7. Janela: impede uma chave comprometida de empurrar o próprio piso para o futuro.
  if (emitidoEm > ctx.agora + VINTE_E_QUATRO_HORAS_MS) return { situacao: "recusado" };

  // 8. Piso por chave. IGUAL passa: é o mesmo arquivo de sempre, rebuscado.
  const pisosAntes = new Map(validas.map((c) => [c.id, pisoDa(c, ctx)]));
  if (!validas.some((c) => emitidoEm >= (pisosAntes.get(c.id) ?? Number.NEGATIVE_INFINITY))) {
    return { situacao: "replay" };
  }

  // 9. Revogação: só com a reserva entre as válidas, só de chave embutida, e nunca
  //    de uma chave que assinou este arquivo.
  const comReserva = validas.some((c) => c.papel === "reserva");
  const novasRevogadas = comReserva
    ? arquivo.data.chaves_revogadas.filter(
        (id) =>
          ctx.chaves.some((c) => c.id === id) &&
          !validas.some((c) => c.id === id) &&
          !ctx.revogadas.has(id),
      )
    : [];

  // 10. Pisos, sempre com `max`. Com a reserva, sobe também o de toda chave de uso:
  //     um arquivo de uso anterior à intervenção da reserva não volta.
  const pisos = new Map<string, number>();
  const subir = (chave: ChaveDeRecados) => {
    const atual = ctx.pisos.get(chave.id);
    const efetivo = Math.max(pisoDa(chave, ctx), emitidoEm);
    if (atual === undefined || efetivo > atual) pisos.set(chave.id, efetivo);
  };
  for (const chave of validas) subir(chave);
  if (comReserva) for (const chave of ctx.chaves) if (chave.papel === "uso") subir(chave);

  // 11. Itens, um a um.
  const { recados, descartados } = lerRecados(arquivo.data.recados, ctx.destinosDeOportunidade);

  return {
    situacao: "aceito",
    arquivo: { emitidoEm: arquivo.data.emitido_em, recados, descartados },
    novasRevogadas,
    pisos,
    conteudoNovo: validas.some((c) => emitidoEm > (pisosAntes.get(c.id) ?? Number.NEGATIVE_INFINITY)),
  };
}
