/**
 * A menção em grupo DENTRO do compositor (#5879) — a parte pura, testável sem
 * DOM: a lista de opções do `@` e o corpo que sai.
 *
 * O compositor já tinha o `@` da nota interna (#2372), com a escolha guardada
 * por posição (`MencaoEscolhida`) e a poda quando o `@Nome` é apagado. A
 * resposta em grupo usa o MESMO estado e o MESMO menu; o que muda é a fonte
 * da lista (os participantes do grupo, não os atendentes) e o token que sai no
 * corpo (`@<dígitos>`, não `@[Nome](mencao:id)`). As duas listas convivem no
 * mesmo estado e se separam pelo formato do id: JID ou `todos` é do grupo;
 * qualquer outro (o `user_id` da nota) não é.
 */
import {
  digitosDoJid,
  ID_DE_TODOS,
  JID_DE_MENCAO,
  ROTULO_DE_TODOS,
  jidsDeMencao,
} from "@/lib/grupos/mencao-no-envio";
import { termoSemAcento } from "@/lib/inbox/termo-de-busca";
import { embutirMencoesCom, type MencaoEscolhida } from "@/lib/notifications/mentions";

type Tradutor = (texto: string) => string;

/**
 * Uma opção do menu de menção — a mesma forma do `OpcaoDeMencao` do menu
 * (`components/inbox/composer/MentionMenu.tsx`), escrita aqui para a regra pura
 * não depender de um arquivo de tela.
 */
export interface OpcaoDeMencaoDoGrupo {
  membro: { user_id: string; full_name: string | null };
  rotulo: string;
  detalhe?: string;
}

/** Um participante como a rota `group-members` devolve. */
export interface MembroDoGrupoNaTela {
  jid: string;
  lid: string | null;
  phone: string | null;
  name: string | null;
}

/** A escolha pertence à menção em grupo? (JID ou "todos") */
export function ehMencaoDeGrupo(mencao: Pick<MencaoEscolhida, "id">): boolean {
  return mencao.id === ID_DE_TODOS || JID_DE_MENCAO.test(mencao.id);
}

/**
 * Como o participante aparece na lista e no campo: o nome do contato no CRM,
 * senão o telefone, senão a palavra do dicionário. O identificador interno do
 * WhatsApp (o LID) nunca vai à tela — a mesma regra da bolha (#3566).
 */
export function rotuloDoParticipante(m: MembroDoGrupoNaTela, t: Tradutor): string {
  return m.name?.trim() || m.phone || t("Participante");
}

/**
 * As opções do `@` numa resposta em grupo: "todos" no topo (quando a busca
 * casa com ele e há alguém a mencionar), depois os participantes cujo rótulo
 * casa com o que foi digitado — sem acento e sem caixa, a régua da busca do
 * Inbox (`termoSemAcento`), igual ao menu da nota.
 */
export function opcoesDeMencaoDoGrupo(
  membros: readonly MembroDoGrupoNaTela[],
  query: string,
  t: Tradutor,
): OpcaoDeMencaoDoGrupo[] {
  const q = termoSemAcento(query.trim());
  const pessoas: OpcaoDeMencaoDoGrupo[] = membros
    .map((m) => ({ membro: { user_id: m.jid, full_name: m.name }, rotulo: rotuloDoParticipante(m, t) }))
    .filter((o) => termoSemAcento(o.rotulo).includes(q));
  const rotuloDeTodos = t(ROTULO_DE_TODOS);
  const todosCasa = membros.length > 0 && termoSemAcento(rotuloDeTodos).includes(q);
  if (!todosCasa) return pessoas;
  return [
    {
      membro: { user_id: ID_DE_TODOS, full_name: null },
      rotulo: rotuloDeTodos,
      detalhe: t("Menciona todos os participantes do grupo"),
    },
    ...pessoas,
  ];
}

/**
 * O corpo que sai e a lista de quem é mencionado.
 *
 * Cada `@Nome` escolhido vira `@<dígitos>` (o que o WhatsApp desenha como
 * menção); `@todos` fica escrito como está e põe o grupo inteiro na lista.
 * Escolha cujo `@Nome` foi apagado não entra — quem saiu do texto não é
 * notificado. Escolhas da nota (ids que não são de grupo) são ignoradas.
 */
export function corpoComMencoesDoGrupo(
  texto: string,
  mencoes: readonly MencaoEscolhida[],
  membros: readonly MembroDoGrupoNaTela[],
): { corpo: string; mentions: string[] } {
  const doGrupo = mencoes.filter(ehMencaoDeGrupo);
  if (doGrupo.length === 0) return { corpo: texto, mentions: [] };
  const { texto: corpo, encontradas } = embutirMencoesCom(texto, doGrupo, (m) =>
    m.id === ID_DE_TODOS ? `@${m.nome.trim()}` : `@${digitosDoJid(m.id) ?? m.nome.trim()}`,
  );
  const comTodos = encontradas.some((m) => m.id === ID_DE_TODOS);
  const individuais = encontradas.filter((m) => m.id !== ID_DE_TODOS).map((m) => m.id);
  return {
    corpo,
    mentions: jidsDeMencao([...individuais, ...(comTodos ? membros.map((m) => m.jid) : [])]),
  };
}
