/**
 * O cartão "Contatos novos" (#5627): quantas pessoas CHEGARAM no período e de
 * qual anúncio de primeiro toque vieram — montagem PURA, sem banco.
 *
 * ## De onde vem o dado
 *
 * `contacts.source_metadata`, no formato que `estamparAtribuicaoDoContato`
 * grava (`ad_id`, `ad_title`, `ad_captured_at`) e que a inbox já lê com
 * `lerAnuncioDoContato`. Reusar o MESMO leitor é o ponto: se o cartão "Anúncio
 * de origem" da conversa não mostra anúncio, o relatório também não pode
 * inventar um.
 *
 * ## A janela é a ENTRADA, não o clique
 *
 * Quem decide se o contato é novo é `contacts.created_at`, filtrado na consulta
 * — nunca `ad_captured_at`. Um cadastro antigo que clica num anúncio novo hoje
 * continua sendo um contato antigo; contá-lo aqui inflaria a entrada do dia com
 * quem já estava na base. O clique recente não some do produto: ele aparece no
 * cartão "Anúncio de origem" da conversa, que é sobre a mensagem, não sobre a
 * entrada.
 *
 * ## O total não pode engolir ninguém
 *
 * `sem_anuncio` é uma LINHA, não sobra: contato importado, cadastro manual ou
 * clique já anonimizado não têm anúncio legível, mas chegaram. A tela mostra a
 * linha "Sem anúncio" e o rodapé "Total"; a soma das linhas por anúncio mais
 * `sem_anuncio` é exatamente `total`. Descartar quem não tem anúncio faria o
 * número fechar sozinho e mentir sobre a entrada do período.
 */
import { lerAnuncioDoContato } from "@/lib/leads/atribuicao-de-anuncio";

/** A linha crua da consulta: só o que a conta precisa. */
export interface ContatoNovoBruto {
  created_at?: string | null;
  /** `contacts.source_metadata` — lido sem confiar na forma. */
  source_metadata?: unknown;
}

/** Uma linha do cartão: um anúncio (pelo id, ou pelo título quando não há id). */
export interface LinhaDeAnuncio {
  ad_id: string | null;
  /** Nome do anúncio; `null` quando o payload só trouxe o id. */
  titulo: string | null;
  total: number;
}

export interface ContatosNovos {
  /** O total do período: soma das linhas por anúncio + `sem_anuncio`. */
  total: number;
  com_anuncio: number;
  /** A linha explícita de quem chegou sem anúncio legível — nunca desaparece. */
  sem_anuncio: number;
  /** Ordenado por volume (maior primeiro); desempate pelo rótulo. */
  anuncios: LinhaDeAnuncio[];
}

function rotuloDe(linha: LinhaDeAnuncio): string {
  return linha.titulo ?? linha.ad_id ?? "";
}

/**
 * Agrupa os contatos do período por anúncio de primeiro toque.
 *
 * O `ad_id` manda: o mesmo anúncio em títulos diferentes (o Meta repete o
 * anúncio em conjuntos distintos) é UMA linha. Sem id — o caso do Google Ads
 * lido do formulário —, o par título+texto identifica, a mesma régua de
 * `mesmoAnuncio`. Metadata sem plataforma não é anúncio para a inbox e também
 * não é aqui: cai em `sem_anuncio`, contada no total.
 */
export function contarContatosNovos(brutos: ContatoNovoBruto[] | null | undefined): ContatosNovos {
  const baldes = new Map<string, LinhaDeAnuncio>();
  let comAnuncio = 0;
  let semAnuncio = 0;

  for (const bruto of Array.isArray(brutos) ? brutos : []) {
    const anuncio = lerAnuncioDoContato(bruto?.source_metadata);
    if (!anuncio) {
      semAnuncio += 1;
      continue;
    }

    const titulo = anuncio.titulo?.trim() || anuncio.texto?.trim() || null;
    const chave = anuncio.ad_id
      ? `id:${anuncio.ad_id}`
      : `texto:${titulo ?? ""}\u0000${anuncio.texto ?? ""}`;
    const balde = baldes.get(chave);
    if (balde) {
      balde.total += 1;
      // O primeiro título não vazio vira o rótulo; os seguintes só somam.
      if (!balde.titulo) balde.titulo = titulo;
    } else {
      baldes.set(chave, { ad_id: anuncio.ad_id, titulo, total: 1 });
    }
    comAnuncio += 1;
  }

  const anuncios = [...baldes.values()].sort(
    (a, b) => b.total - a.total || rotuloDe(a).localeCompare(rotuloDe(b)),
  );

  return {
    total: comAnuncio + semAnuncio,
    com_anuncio: comAnuncio,
    sem_anuncio: semAnuncio,
    anuncios,
  };
}
