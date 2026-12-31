/**
 * O verificador do arquivo de recados — a regra de aceitação do desenho (C2),
 * passos 2 a 11, NA ORDEM. O passo 1 (a resposta HTTP) e a persistência moram em
 * `busca.ts`; o 13 (72 h) é da exibição.
 *
 * Puro: recebe as chaves, as revogações e as marcas de piso já lidas, e devolve a
 * decisão junto com o que precisa ser gravado ANTES de o arquivo valer
 * (revogações e marcas novas). Quem chama grava numa ida só; se a gravação
 * falhar, o arquivo não vale.
 */
import { assinaturaConfere, type ChaveDeRecados } from "./chaves";
import { ArquivoSchema, EnvelopeSchema, lerRecados, type Recado } from "./conteudo";
import type { DestinoDeOportunidade } from "./destinos";

const VINTE_E_QUATRO_HORAS_MS = 24 * 60 * 60 * 1000;

export interface ContextoDaVerificacao {
  readonly chaves: readonly ChaveDeRecados[];
  readonly revogadas: ReadonlySet<string>;
  /**
   * A marca de cada chave, em ms: o maior `emitido_em` de um arquivo aceito que
   * ela assinou. Inclui chave que já saiu da imagem — a marca dela continua
   * valendo como piso.
   */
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
      /** Ids a acrescentar às chaves revogadas (já sem os que estavam lá). */
      readonly novasRevogadas: readonly string[];
      /** Só as marcas que SUBIRAM, por id de chave, em ms. */
      readonly pisos: ReadonlyMap<string, number>;
      /** Passou do piso, ou revogou uma chave: é novidade, e não o mesmo arquivo rebuscado. */
      readonly conteudoNovo: boolean;
    };

/**
 * O piso é UM, para qualquer assinatura: o maior `emitido_em` já aceito sob uma
 * chave que continua valendo. Não importa quem assina o arquivo que chega — mais
 * velho que isso é um arquivo que já foi substituído.
 *
 * A marca de uma chave revogada sai da conta. É o que deixa a reserva tirar do
 * caminho uma data adiantada por uma chave vazada, e é a ÚNICA coisa que desce o
 * piso: só a reserva revoga.
 */
function pisoEmVigor(pisos: ReadonlyMap<string, number>, revogada: (id: string) => boolean): number {
  let maior = Number.NEGATIVE_INFINITY;
  for (const [id, marca] of pisos) if (!revogada(id) && marca > maior) maior = marca;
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

  // 7. Janela: limita a 24 h o quanto uma chave comprometida adianta a própria marca.
  if (emitidoEm > ctx.agora + VINTE_E_QUATRO_HORAS_MS) return { situacao: "recusado" };

  // 8. Revogação: só com a reserva entre as válidas, só de chave que esta
  //    instalação conhece — a que a imagem traz, ou a que já saiu da imagem mas
  //    deixou marca — e nunca de quem assinou este arquivo. Vem ANTES do piso
  //    porque decide quais marcas ainda contam.
  const comReserva = validas.some((c) => c.papel === "reserva");
  const novasRevogadas = comReserva
    ? [...new Set(arquivo.data.chaves_revogadas)].filter(
        (id) =>
          (ctx.chaves.some((c) => c.id === id) || ctx.pisos.has(id)) &&
          !validas.some((c) => c.id === id) &&
          !ctx.revogadas.has(id),
      )
    : [];

  // 9. Piso. IGUAL passa: é o mesmo arquivo de sempre, rebuscado. Mais velho não
  //    passa, e não revoga nada: o arquivo vale inteiro ou não vale.
  const piso = pisoEmVigor(ctx.pisos, (id) => ctx.revogadas.has(id) || novasRevogadas.includes(id));
  if (emitidoEm < piso) return { situacao: "replay" };

  // 10. Marcas: sobe a de cada chave que assinou, nunca para trás.
  const pisos = new Map<string, number>();
  for (const chave of validas) {
    if (emitidoEm > (ctx.pisos.get(chave.id) ?? Number.NEGATIVE_INFINITY)) pisos.set(chave.id, emitidoEm);
  }

  // 11. Itens, um a um.
  const { recados, descartados } = lerRecados(arquivo.data.recados, ctx.destinosDeOportunidade);

  return {
    situacao: "aceito",
    arquivo: { emitidoEm: arquivo.data.emitido_em, recados, descartados },
    novasRevogadas,
    pisos,
    conteudoNovo: emitidoEm > piso || novasRevogadas.length > 0,
  };
}
