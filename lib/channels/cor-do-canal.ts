/**
 * A COR DE CADA NÚMERO NO RÓTULO DO CANAL (issue #5469).
 *
 * ─── O defeito ──────────────────────────────────────────────────────────────
 *
 * Com dois números de WhatsApp na mesma empresa, o rótulo do canal era a mesma
 * etiqueta cinza em toda linha da Inbox (`components/inbox/ConversationListItem.tsx`)
 * e no cabeçalho da conversa. Quem atende pelo celular — ou lê texto pequeno com
 * dificuldade — não tinha como saber "por onde esta conversa entrou" sem ler o
 * nome do número em cada cartão.
 *
 * ─── Por que a cor sai do ID, e não de um índice de lista ────────────────────
 *
 * A cor precisa ser a MESMA em toda tela e em todo recarregamento. Um índice
 * (`posição na lista`, `ordem de criação`) muda quando a lista é filtrada,
 * reordenada ou quando alguém cria mais um número, e a cor passa a mentir: o
 * mesmo número aparece verde na Inbox e lilás no cabeçalho. Aqui a cor é função
 * do `channel_sessions.id` (`hashDoCanal`), com desempate pela lista de ids da
 * organização ordenada — nunca pela ordem em que as conversas chegaram na tela.
 *
 * ─── Por que a paleta das etiquetas, e não uma roda de matizes ──────────────
 *
 * `PALETA_DE_ETIQUETAS` (`lib/tags/cor-da-etiqueta.ts`) foi escolhida POR BUSCA:
 * oito tons com separação mínima de 0,1192 em OKLab e 0,0576 sob dicromacia, e
 * texto com contraste ≥ 4,5 em todos. Inventar matiz a partir do hash dá cores
 * "próprias", mas dois números podem sair em dois verdes vizinhos — que é
 * exatamente o problema que a issue pede para resolver. Reaproveitar a paleta
 * medida mantém a régua do produto e o texto legível (`estiloDoChip` escolhe a
 * frente com `escolheAFrente`).
 *
 * ─── Colisão é possível, e é tratada ────────────────────────────────────────
 *
 * Oito tons para N números: dois ids podem cair no mesmo tom. `coresDosCanais`
 * percorre os ids ORDENADOS e, na colisão, toma o próximo tom livre — para até
 * oito números da mesma organização a cor é única. Com mais de oito a paleta
 * esgota e os tons se repetem (a cor é reforço; o nome do número continua no
 * rótulo, e é ele que identifica).
 *
 * ─── Sem a lista de canais, sem cor ─────────────────────────────────────────
 *
 * `corDoCanal` exige a lista de ids da organização. Enquanto
 * `useChannelSessions` carrega, o rótulo fica exatamente como era (cinza). Pintar
 * com o palpite de um id só e repintar quando a lista chega trocaria a cor na
 * cara de quem está lendo — e "a cor mudou sozinha" é pior do que "a cor
 * apareceu um instante depois".
 */
import { normalizarCorDeEtiqueta, PALETA_DE_ETIQUETAS } from "@/lib/tags/cor-da-etiqueta";

/** Os mesmos oito tons medidos das etiquetas. Ver o cabeçalho de `cor-da-etiqueta`. */
export const CORES_DE_CANAL: readonly string[] = PALETA_DE_ETIQUETAS;

/**
 * FNV-1a de 32 bits sobre o id. Não é hash criptográfico — é só uma função
 * estável e barata: o mesmo id dá o mesmo número em qualquer aba, em qualquer
 * deploy, sem guardar nada no banco.
 */
export function hashDoCanal(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** O tom de partida do id, antes do desempate por colisão. */
export function tomBaseDoCanal(id: string): string | null {
  return CORES_DE_CANAL[hashDoCanal(id) % CORES_DE_CANAL.length] ?? null;
}

/**
 * id do canal → cor, para os canais da organização.
 *
 * A ordem de entrada NÃO importa (os ids são ordenados antes): a mesma
 * organização produz o mesmo mapa em qualquer tela. A ordem de desempate é a
 * dos ids, e não a da lista visível — filtrar a Inbox não repinta nada.
 *
 * ─── A escolha vence a derivação (item 1 da #5469) ─────────────────────────
 *
 * `escolhidas` é o `label_color` gravado na tela de Conexões, por id. Quem tem
 * cor escolhida sai com ela — o operador pediu aquele tom. Quem não tem
 * continua derivando do id, exatamente como antes: passar `{}` (ou omitir)
 * devolve o mapa byte a byte igual ao da #5500, que é o que garante "sem cor
 * escolhida, tudo continua como hoje".
 *
 * ─── A escolha também OCUPA o tom ──────────────────────────────────────────
 *
 * Sem reservar o tom escolhido, o desempate por colisão poderia entregar o
 * MESMO tom a outro número — e dois números com a mesma cor é o defeito que a
 * paleta mediu para não repetir. Por isso a primeira passada é a das escolhas;
 * a segunda (a derivação) pula os tons já tomados.
 *
 * Dois números com a MESMA cor escolhida a dedo continuam iguais: aí não há
 * colisão de acaso, há uma decisão do operador — e trocar o tom de um deles
 * seria desfazer a escolha que ele acabou de fazer.
 */
export function coresDosCanais(
  ids: readonly string[],
  escolhidas: Readonly<Record<string, string | null | undefined>> = {},
): Record<string, string> {
  const unicos = Array.from(new Set(ids.filter((id) => Boolean(id)))).sort();
  const usados = new Set<number>();
  const mapa: Record<string, string> = {};
  const semEscolha: string[] = [];

  // 1ª passada: a escolha, normalizada (tom antigo da #2373 vira o novo).
  for (const id of unicos) {
    const escolhida = normalizarCorDeEtiqueta(escolhidas[id]);
    if (escolhida === null) {
      semEscolha.push(id);
      continue;
    }
    mapa[id] = escolhida;
    const indice = CORES_DE_CANAL.indexOf(escolhida);
    if (indice >= 0) usados.add(indice);
  }

  // 2ª passada: a derivação de sempre, agora pulando os tons escolhidos.
  for (const id of semEscolha) {
    let indice = hashDoCanal(id) % CORES_DE_CANAL.length;
    for (let passo = 0; passo < CORES_DE_CANAL.length; passo++) {
      if (!usados.has(indice)) break;
      indice = (indice + 1) % CORES_DE_CANAL.length;
    }
    usados.add(indice);
    // O índice é sempre `% CORES_DE_CANAL.length` de uma paleta não vazia; a
    // guarda existe para o tipo, e sem tom o id fica fora do mapa (rótulo cinza).
    const tom = CORES_DE_CANAL[indice];
    if (tom !== undefined) mapa[id] = tom;
  }
  return mapa;
}

/**
 * A cor de um canal dentro da organização. `null` quando o id não está na lista
 * (canal removido, cache antigo) ou quando a lista ainda não chegou — os dois
 * casos em que o certo é o rótulo cinza de antes, não uma cor inventada.
 */
export function corDoCanal(
  id: string | null | undefined,
  idsDaOrganizacao: readonly string[],
): string | null {
  if (!id) return null;
  return coresDosCanais(idsDaOrganizacao)[id] ?? null;
}