/**
 * A BUSCA DA LISTA DE AGENTES — função pura, fora do componente (#4165).
 *
 * ═══ O defeito ═══
 *
 * `AgentsList` filtrava com `a.name.toLowerCase().includes(q)`. Isso dobra a
 * CAIXA e não dobra o ACENTO: quem digita `pos-venda` — o gesto de quem digita
 * rápido — fica com a lista vazia e conclui que o agente não existe.
 *
 * ═══ A regra ═══
 *
 * Os DOIS lados passam por `termoSemAcento` (`lib/inbox/termo-de-busca.ts`), a
 * mesma régua da busca do Inbox. Normalizar só o termo não bastaria:
 * `"São João".includes("sao joao")` continua falso, e é esse o erro clássico
 * deste defeito.
 *
 * ═══ Por que função pura e exportada ═══
 *
 * A filtragem morava num `useMemo` de um componente que depende de i18n e de
 * rede. Aqui ela é testável sem DOM, no padrão que o #4078 fixou para
 * `lib/inbox/filtrar-destinos.ts`.
 */
import { casaTodasAsPalavras, palavrasDaBusca, termoSemAcento } from "@/lib/inbox/termo-de-busca";

/** O mínimo que a busca enxerga do agente: o nome do cartão e a descrição (#4593). */
export interface AgenteBuscavel {
  name: string;
  /**
   * Coluna `description` de `ai_agents` (`text`, nula). Opcional porque a
   * interface também serve a chamadores que só carregam o nome.
   */
  description?: string | null;
}

/**
 * Filtra os agentes pelo termo digitado, preservando a ordem recebida.
 *
 * Termo vazio (ou só espaços) devolve a lista inteira, na mesma referência: o
 * filtro por status e por arquivados continua sendo do componente.
 *
 * O termo casa com o NOME **ou** com a DESCRIÇÃO, pela mesma régua
 * (`termoSemAcento`) dos dois lados — não há segunda régua. Descrição nula vira
 * string vazia, que nunca casa com termo não vazio: não derruba a função.
 *
 * Cada PALAVRA digitada precisa aparecer no MESMO texto (nome ou descrição),
 * em qualquer ordem: «pre vendas» acha «Retomada de pré-vendas» mesmo com o
 * hífen da descrição no meio — o mesmo casamento por palavra das listas de
 * fluxos e de funis (#4593), sem somar palavra de um campo com a de outro.
 *
 * O termo INTEIRO, quando acha, vence: «PÓS VENDA» continua trazendo só a
 * variante escrita com espaço, e cada palavra só entra quando o termo inteiro
 * não achou nada. É o menor passo que conserta «pre vendas» sem mudar o que já
 * casava antes.
 */
export function filtrarAgentes<T extends AgenteBuscavel>(agentes: T[], busca: string): T[] {
  const palavras = palavrasDaBusca(busca);
  if (palavras.length === 0) return agentes;
  const termo = termoSemAcento(busca.trim());
  const casaTermoInteiro = (agente: T) =>
    termoSemAcento(agente.name).includes(termo) ||
    termoSemAcento(agente.description ?? "").includes(termo);
  const literal = agentes.filter(casaTermoInteiro);
  if (literal.length > 0) return literal;
  return agentes.filter((agente) =>
    [agente.name, agente.description].some((texto) =>
      casaTodasAsPalavras(palavras, [texto]),
    ),
  );
}
