/**
 * Camadas das ligações nos canvases (follow-up e automações).
 *
 * Desde o @xyflow 13, `elevateEdgesOnSelect` nasce ligado: a ligação selecionada
 * sobe +1000 no z-index, e a faixa de clique dela (`.react-flow__edge-interaction`,
 * 20px) passa a cobrir o rótulo das vizinhas que dividem o mesmo trecho — como as
 * saídas de "Classificar resposta", que descem juntas. Quem clica no rótulo de
 * uma seleciona a outra. Na v12 o padrão era desligado; aqui fica como era.
 */
export const CAMADAS_DO_CANVAS = { elevateEdgesOnSelect: false } as const;
