/**
 * A LATERAL DO INBOX DE CADA PESSOA (#3008) — a régua pura.
 *
 * Este arquivo mede o que a feature promete sem passar por tela nem por banco:
 *
 *   1. o PADRÃO é a lista e a ordem de hoje — quem nunca abriu o diálogo não
 *      pode ver a lateral mudar por causa desta issue (o controle que a issue
 *      chama de "organização original");
 *   2. a ordem gravada é respeitada, e reordenar NÃO perde módulo nem duplica;
 *   3. valor torto no metadata degrada para o padrão em vez de esconder seções
 *      em silêncio — o metadata é dado alheio, e é dele que sai o que a pessoa
 *      vê da conversa.
 *
 * O diálogo e a lateral são medidos em `CRMSidePanel.modulos.test.tsx`; a
 * gravação por pessoa, em `app/actions/inbox/modulosDaLateral.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";
import {
  CHAVE_DOS_MODULOS,
  MODULOS_DA_LATERAL,
  ROTULO_DO_MODULO,
  lerModulosDaLateral,
  modulosDisponiveis,
  moverModuloOferecido,
  modulosPadrao,
  moverModulo,
  normalizarModulos,
  type ModuloDaLateral,
} from "./modulos-da-lateral";

/**
 * A LATERAL DE HOJE, escrita À MÃO de propósito.
 *
 * Se este array mudar, a tela de quem nunca configurou nada muda — e é
 * exatamente isso que o teste existe para impedir que aconteça por acidente.
 * Comparar com `MODULOS_DA_LATERAL` (a própria fonte) provaria só que a
 * constante é igual a si mesma.
 */
const LATERAL_DE_HOJE = [
  "contato",
  // O bloco de notas da equipe: logo abaixo do contato, à mão.
  "anotacoes",
  // As duas fontes de etiqueta viraram UM bloco (#5212, item 3), na posição
  // em que as do contato já estavam: agrupar não reordena a lateral.
  "tags",
  "carteira",
  "anuncio",
  "perfil-enriquecido",
  "demandas",
  "tarefas",
  "followup",
  "memoria",
  "roteiros",
  "leads",
  "compras",
  // A estadia do contato (hotelaria, T7): só desenha com a capacidade ligada.
  "hospedagem",
  "pedidos",
  "atividade",
  "acervo",
];

const ids = (modulos: readonly ModuloDaLateral[]) => modulos.map((m) => m.id);

describe("#3008 — o padrão é a lateral de hoje", () => {
  it("o catálogo está na ordem em que a lateral desenha, e todos nascem visíveis", () => {
    const padrao = modulosPadrao();

    expect(ids(padrao)).toEqual(LATERAL_DE_HOJE);
    expect(padrao.every((m) => m.visivel)).toBe(true);
  });

  it("quem nunca gravou (metadata ausente) vê exatamente a lateral de hoje", () => {
    expect(ids(lerModulosDaLateral(undefined))).toEqual(LATERAL_DE_HOJE);
    expect(ids(lerModulosDaLateral({}))).toEqual(LATERAL_DE_HOJE);
    // O caso REAL: a pessoa tem metadata (nome, idioma) e nenhuma escolha disto.
    expect(ids(lerModulosDaLateral({ full_name: "Maria", locale: "es" }))).toEqual(LATERAL_DE_HOJE);
  });

  it("`modulosPadrao` devolve cópias: mexer numa lista não muda o padrão do próximo", () => {
    const primeira = modulosPadrao();
    primeira[0]!.visivel = false;
    primeira.reverse();

    expect(ids(modulosPadrao())).toEqual(LATERAL_DE_HOJE);
    expect(modulosPadrao().every((m) => m.visivel)).toBe(true);
  });

  it("cobre os módulos que a issue nomeia", () => {
    // A lista da issue, traduzida para os ids do catálogo. Um bloco novo que
    // não caiba aqui é escolha de produto; um bloco da issue que falte é
    // entrega incompleta.
    const daIssue = [
      "contato",
      "tags",
      "demandas",
      "tarefas",
      "memoria",
      "leads",
      "pedidos",
      "atividade",
      "acervo",
    ];
    expect(daIssue.every((id) => (MODULOS_DA_LATERAL as readonly string[]).includes(id))).toBe(true);
  });
});

describe("#3008 — a ordem gravada manda, sem perder e sem duplicar", () => {
  it("respeita a ordem escolhida e o que ficou desligado", () => {
    const gravado = {
      [CHAVE_DOS_MODULOS]: [
        { id: "acervo", visivel: true },
        { id: "atividade", visivel: false },
        { id: "contato", visivel: true },
      ],
    };

    const lido = lerModulosDaLateral(gravado);

    expect(lido.slice(0, 3)).toEqual([
      { id: "acervo", visivel: true },
      { id: "atividade", visivel: false },
      { id: "contato", visivel: true },
    ]);
  });

  it("id repetido não duplica: a PRIMEIRA ocorrência manda", () => {
    const lido = normalizarModulos([
      { id: "atividade", visivel: false },
      { id: "atividade", visivel: true },
      { id: "contato", visivel: true },
    ]);

    expect(lido.filter((m) => m.id === "atividade")).toEqual([{ id: "atividade", visivel: false }]);
    expect(new Set(ids(lido)).size).toBe(lido.length);
    expect(lido).toHaveLength(MODULOS_DA_LATERAL.length);
  });

  it("módulo do catálogo que NÃO veio no metadata entra no fim e VISÍVEL", () => {
    // O caso do módulo novo: quem já tinha preferência não pode receber o bloco
    // recém-criado escondido — ele nasce aparecendo para todo mundo.
    const lido = normalizarModulos([{ id: "acervo", visivel: false }]);

    expect(lido[0]).toEqual({ id: "acervo", visivel: false });
    expect(new Set(ids(lido))).toEqual(new Set(MODULOS_DA_LATERAL));
    // Nada foi perdido: os quinze ausentes entraram, todos visíveis.
    expect(lido.slice(1).every((m) => m.visivel)).toBe(true);
    expect(lido).toHaveLength(MODULOS_DA_LATERAL.length);
  });

  it("id que não existe mais no catálogo é descartado, sem levar o resto junto", () => {
    const lido = normalizarModulos([
      { id: "modulo-aposentado", visivel: true },
      { id: "contato", visivel: false },
    ]);

    expect(ids(lido)).not.toContain("modulo-aposentado");
    expect(lido[0]).toEqual({ id: "contato", visivel: false });
  });
});

describe("#3008 — valor torto não esconde módulo", () => {
  it.each([
    ["texto no lugar da lista", "contato,acervo"],
    ["objeto no lugar da lista", { contato: false }],
    ["lista vazia", []],
    ["lista só de lixo", [{ id: 42 }, null, "acervo"]],
    ["lista de chips sem id", [{ visivel: false }]],
  ])("%s → o padrão inteiro", (_caso, entrada) => {
    expect(ids(normalizarModulos(entrada))).toEqual(LATERAL_DE_HOJE);
    expect(normalizarModulos(entrada).every((m) => m.visivel)).toBe(true);
  });

  it("só `false` esconde: qualquer outra coisa deixa o módulo visível", () => {
    const lido = normalizarModulos([
      { id: "contato", visivel: "false" },
      { id: "acervo", visivel: 0 },
      { id: "memoria", visivel: null },
      { id: "leads" },
      { id: "atividade", visivel: false },
    ]);
    const porId = new Map(lido.map((m) => [m.id, m.visivel]));

    expect(porId.get("contato")).toBe(true);
    expect(porId.get("acervo")).toBe(true);
    expect(porId.get("memoria")).toBe(true);
    expect(porId.get("leads")).toBe(true);
    expect(porId.get("atividade")).toBe(false);
  });
});

describe("#3008 — mover módulo é conta de índice, e ela não pode errar", () => {
  const base = modulosPadrao();

  it("desce e sobe sem perder nem duplicar ninguém", () => {
    const desceu = moverModulo(base, 0, 3);
    const subiu = moverModulo(desceu, 3, 0);

    expect(ids(desceu).slice(0, 4)).toEqual(["anotacoes", "tags", "carteira", "contato"]);
    expect(new Set(ids(desceu)).size).toBe(base.length);
    expect(ids(subiu)).toEqual(ids(base));
  });

  it("mover para a própria posição, ou fora da faixa, não redesenha a lista", () => {
    // A MESMA referência: `onDragEnd` que não muda nada não deve re-renderizar
    // a lateral inteira por um índice que não existe.
    expect(moverModulo(base, 2, 2)).toBe(base);
    expect(moverModulo(base, -1, 3)).toBe(base);
    expect(moverModulo(base, 0, base.length)).toBe(base);
    expect(moverModulo(base, base.length, 0)).toBe(base);
  });

  it("a lista devolvida é nova: quem move não muta a preferência gravada", () => {
    const movida = moverModulo(base, 0, 1);
    expect(movida).not.toBe(base);
    expect(ids(base)).toEqual(LATERAL_DE_HOJE);
  });
});

describe("#3008 — cada módulo tem nome traduzível", () => {
  it("todo rótulo do catálogo tem espanhol no dicionário", () => {
    // O guardião de i18n não resolve `t(ROTULO_DO_MODULO[m.id])` (o índice é
    // variável de runtime), então esta é a rede que pega o módulo novo sem
    // tradução — a mesma régua do resto da tela.
    const semEspanhol = MODULOS_DA_LATERAL.filter((id) => !DICIONARIO[ROTULO_DO_MODULO[id]]?.es);
    expect(semEspanhol).toEqual([]);
  });

  it("o rótulo é o título que o bloco desenha — a escolha tem o nome da tela", () => {
    expect(ROTULO_DO_MODULO.acervo).toBe("Acervo");
    expect(ROTULO_DO_MODULO.demandas).toBe("Demandas abertas");
    // As duas fontes num bloco só (#5212, item 3): o nome do bloco é o que as
    // duas têm em comum, e os rótulos "Do contato"/"Desta conversa" moram
    // DENTRO dele.
    expect(ROTULO_DO_MODULO.tags).toBe("Tags");
  });
});

/**
 * A PREFERÊNCIA GRAVADA ANTES DO ITEM 3 (#5212) NÃO PODE SUMIR.
 *
 * Até a #5212 o painel tinha dois módulos de etiqueta, e o metadata de quem
 * usa o produto guarda `tags-do-contato` e `tags-da-conversa` — ids que deixam
 * de existir no catálogo quando os dois viram um. Sem a tradução, a leitura os
 * descarta como "id que não existe mais" e o bloco volta para o FIM da lateral
 * (a regra do módulo que faltou), desfazendo em silêncio a ordem que a pessoa
 * escolheu.
 *
 * Duas regras, medidas abaixo:
 *   - a POSIÇÃO é a da primeira das duas (a do contato, que vem antes no
 *     desenho de hoje) — agrupar não reordena;
 *   - a VISIBILIDADE é OU: quem escondeu um dos dois e manteve o outro
 *     visível continua vendo as etiquetas. Esconder por engano é o erro caro.
 */
describe("#5212 item 3 — os dois ids antigos de etiqueta viram um módulo", () => {
  it("a lateral gravada com os dois ids antigos vira UM módulo, na posição do primeiro", () => {
    const lido = normalizarModulos([
      { id: "contato", visivel: true },
      { id: "tags-do-contato", visivel: true },
      { id: "carteira", visivel: true },
      { id: "tags-da-conversa", visivel: true },
      { id: "demandas", visivel: true },
    ]);

    expect(ids(lido).slice(0, 4)).toEqual(["contato", "tags", "carteira", "demandas"]);
    // Nada duplicado e nada inventado: o catálogo inteiro, uma vez cada.
    expect(lido).toHaveLength(MODULOS_DA_LATERAL.length);
    expect(new Set(ids(lido))).toEqual(new Set(MODULOS_DA_LATERAL));
  });

  it("um dos dois escondido e o outro visível: o bloco único fica VISÍVEL", () => {
    const lido = normalizarModulos([
      { id: "tags-do-contato", visivel: false },
      { id: "tags-da-conversa", visivel: true },
    ]);

    expect(lido[0]).toEqual({ id: "tags", visivel: true });
  });

  it("os dois escondidos: o bloco continua escondido", () => {
    const lido = normalizarModulos([
      { id: "tags-do-contato", visivel: false },
      { id: "tags-da-conversa", visivel: false },
    ]);

    expect(lido[0]).toEqual({ id: "tags", visivel: false });
  });

  it("a leitura pelo metadata inteiro passa pela mesma tradução", () => {
    const lido = lerModulosDaLateral({
      modulos_da_lateral: [
        { id: "tags-da-conversa", visivel: true },
        { id: "contato", visivel: true },
      ],
    });

    expect(ids(lido).slice(0, 2)).toEqual(["tags", "contato"]);
    expect(lido).toHaveLength(MODULOS_DA_LATERAL.length);
  });
});

describe("Hotelaria T7 — bloco de módulo opcional na lateral", () => {
  it("`hospedagem` vem logo depois de `compras`", () => {
    const i = MODULOS_DA_LATERAL.indexOf("compras");
    expect(MODULOS_DA_LATERAL[i + 1]).toBe("hospedagem");
  });

  it("sem a capacidade `hotelaria`, o diálogo não oferece o bloco; com ela, oferece no lugar de sempre", () => {
    const padrao = modulosPadrao();
    expect(ids(modulosDisponiveis(padrao, []))).toEqual(MODULOS_DA_LATERAL.filter((id) => id !== "hospedagem"));
    expect(ids(modulosDisponiveis(padrao, ["telefonia"]))).not.toContain("hospedagem");
    expect(ids(modulosDisponiveis(padrao, ["hotelaria"]))).toEqual([...MODULOS_DA_LATERAL]);
  });

  it("mover entre os oferecidos não tira do lugar o bloco que não é oferecido", () => {
    const padrao = modulosPadrao();
    const oferecidos = ids(modulosDisponiveis(padrao, []));
    // "pedidos" sobe uma posição NA TELA: passa a ficar antes de "compras".
    const movido = moverModuloOferecido(padrao, [], oferecidos.indexOf("pedidos"), oferecidos.indexOf("compras"));
    const lista = ids(movido);
    expect(lista).toHaveLength(MODULOS_DA_LATERAL.length);
    expect(lista.indexOf("pedidos")).toBe(lista.indexOf("compras") - 1);
    expect(ids(modulosDisponiveis(movido, []))).toEqual(ids(moverModulo(modulosDisponiveis(padrao, []), 13, 12)));
    // Fora de faixa: a mesma lista.
    expect(moverModuloOferecido(padrao, [], 0, 99)).toBe(padrao);
  });
});
