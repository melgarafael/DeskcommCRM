import { describe, expect, it } from "vitest";

import { agruparEventos } from "@/components/trabalhadores/DetalheDaTarefa";
import {
  acoesDaSituacao,
  contagemDoEvento,
  custo,
  dia,
  diaCivil,
  duracao,
  instanteNoFuso,
  numero,
  proximoPasso,
  semNovidade,
  valorDaMetrica,
} from "@/components/trabalhadores/formatos";
import { juntarEventos } from "@/hooks/trabalhadores/consultas";
import { SITUACOES_DA_TAREFA, TAREFA_ENCERRADA } from "@/lib/trabalhadores/contratos";
import { FALTAS_PARA_COMECAR, type EventoDaTarefa } from "@/lib/trabalhadores/respostas";

import { eventos, tarefa } from "./helpers/tela-de-trabalhadores";

const t = (s: string) => s;
const tag = "pt-BR";
const semEspaco = (s: string) => s.replace(/\s/g, " ");

describe("data escolhida num campo", () => {
  it.each([
    ["2026-12-31T23:30", "America/Sao_Paulo", "2027-01-01T02:30:00.000Z"],
    ["2027-01-01T08:00", "Pacific/Auckland", "2026-12-31T19:00:00.000Z"],
    ["2026-07-01T23:59:59", "Europe/Lisbon", "2026-07-01T22:59:59.000Z"],
  ])("%s em %s", (escolhido, fuso, esperado) => {
    expect(instanteNoFuso(escolhido, fuso)).toBe(esperado);
  });
  it("campo vazio ou data que não existe não vira instante", () => {
    for (const torto of ["", "T23:59:59", "2026-02-30T10:00"]) expect(instanteNoFuso(torto, "America/Sao_Paulo")).toBe("");
  });
});

describe("número que ninguém mediu", () => {
  const vazia = { metrica: "taxa_de_fechamento" as const, numerador: null, denominador: null };
  it("aparece como não medido, nunca como zero", () => {
    expect(numero(null, t, tag)).toBe("não medido");
    expect(custo(null, t, tag)).toBe("não medido");
    expect(duracao(null, t)).toBe("não medido");
    for (const unidade of ["contagem", "proporcao", "segundos"] as const) {
      expect(valorDaMetrica({ ...vazia, valor: null, denominador: 10, unidade }, t, tag)).toBe("não medido");
    }
  });
  it("zero medido continua zero", () => {
    expect(numero(0, t, tag)).toBe("0");
    expect(valorDaMetrica({ ...vazia, valor: 0, unidade: "proporcao" }, t, tag)).toBe("0%");
    expect(semEspaco(custo(0, t, tag))).toBe("US$ 0,00");
  });
  it.each([
    ["passados_para_pessoa", "contagem", 20, 20, 100, "20 em 100 atendimentos"],
    ["faltas_na_agenda", "contagem", 5, 5, 20, "5 de 20 horários"],
    ["negocios_sem_proximo_passo", "contagem", 0, 0, 1500, "0 de 1.500 negócios abertos"],
    ["conversao_dos_criados", "proporcao", 0.25, 5, 20, "25% (5 de 20 negócios criados)"],
    ["taxa_de_fechamento", "proporcao", 0.5, 4, 8, "50% (4 de 8 negócios fechados)"],
    ["descadastros_no_grupo", "proporcao", 0.25, 7, 28, "25% (7 de 28 pessoas)"],
    ["espera_por_resposta_p90", "segundos", 1800, null, 80, "30 min (em 80 mensagens respondidas)"],
    ["negocios_criados", "contagem", 12, 12, null, "12"],
  ] as const)("com o total que o explica: %s", (metrica, unidade, valor, numerador, denominador, frase) => {
    expect(valorDaMetrica({ metrica, unidade, valor, numerador, denominador }, t, tag)).toBe(frase);
  });
  it("gasto menor que um centavo não vira zero", () => {
    expect(semEspaco(custo(4_200, t, tag))).toBe("US$ 0,0042");
    expect(semEspaco(custo(1_250_000, t, tag))).toBe("US$ 1,25");
  });
});

describe("datas", () => {
  it("o dia civil não anda para trás por causa do fuso", () => {
    expect(dia("2026-12-21", tag)).toBe("21/12/2026");
  });
  it("o dia de hoje é o do fuso da empresa", () => {
    const agora = new Date("2026-12-22T01:30:00Z");
    expect(diaCivil("America/Sao_Paulo", 0, agora)).toBe("2026-12-21");
    expect(diaCivil("UTC", 0, agora)).toBe("2026-12-22");
    expect(diaCivil("America/Sao_Paulo", 6, agora)).toBe("2026-12-15");
  });
});

describe("comandos da lista", () => {
  it("tarefa encerrada de vez não oferece comando, e a que falhou pode tentar de novo", () => {
    expect(acoesDaSituacao("concluida")).toEqual([]);
    expect(acoesDaSituacao("cancelada")).toEqual([]);
    expect(acoesDaSituacao("falhou")).toEqual(["retomar"]);
  });
  it("tudo o que ainda não encerrou pode ser cancelado", () => {
    for (const s of SITUACOES_DA_TAREFA.filter((x) => !["concluida", "cancelada", "falhou"].includes(x))) {
      expect(acoesDaSituacao(s), s).toContain("cancelar");
    }
  });
});

const evento = (seq: number, campos: Partial<EventoDaTarefa> = {}): EventoDaTarefa => ({
  seq,
  tipo: "ferramenta_chamada",
  ator: "trabalhador",
  ator_nome: "Analista",
  execucao_id: "e1",
  dados: {},
  em: `2026-12-21T12:00:${String(seq).padStart(2, "0")}Z`,
  ...campos,
});

describe("eventos ao vivo", () => {
  it("junta a leva nova sem repetir, em ordem e sem recuar", () => {
    const antes = eventos({ eventos: [evento(1), evento(2)], ultimo_seq: 2 });
    const depois = juntarEventos(antes, eventos({ eventos: [evento(3), evento(2)], ultimo_seq: 3, situacao: "concluida" }));
    expect(depois.eventos.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(depois.situacao).toBe("concluida");
    expect(juntarEventos(antes, eventos({ ultimo_seq: 0 })).ultimo_seq).toBe(2);
  });
  it("passos iguais em sequência viram uma linha com a contagem", () => {
    const linhas = agruparEventos([evento(1), evento(2), evento(3, { tipo: "aviso" }), evento(4)]);
    expect(linhas.map((l) => [l.tipo, l.vezes])).toEqual([
      ["ferramenta_chamada", 2],
      ["aviso", 1],
      ["ferramenta_chamada", 1],
    ]);
  });
  it("conversas recebidas somam, o total de lidas é o último, e o que traz números próprios não se junta", () => {
    const linhas = agruparEventos([
      evento(1, { tipo: "lote_entregue", dados: { conversas: 20 } }),
      evento(2, { tipo: "lote_entregue", dados: { conversas: 5 } }),
      evento(3, { tipo: "lote_lido", dados: { lidas: 20 } }),
      evento(4, { tipo: "lote_lido", dados: { lidas: 25 } }),
      evento(5, { tipo: "proposta_criada", dados: { itens: 3 } }),
      evento(6, { tipo: "proposta_criada", dados: { itens: 1 } }),
    ]);
    expect(linhas.map((l) => [l.vezes, contagemDoEvento(l, t, tag)])).toEqual([
      [2, "25 conversas"],
      [2, "25 conversas lidas inteiras até aqui"],
      [1, "3 itens"],
      [1, "1 item"],
    ]);
  });
  it("número que o acontecimento não traz não aparece", () => {
    expect(contagemDoEvento(evento(1, { tipo: "entrega_criada", dados: { tipo: "texto" } }), t, tag)).toBeNull();
    expect(contagemDoEvento(evento(1, { tipo: "entrega_criada", dados: { achados: 0 } }), t, tag)).toBe("0 achados");
    expect(contagemDoEvento(evento(1, { tipo: "proposta_decidida", dados: { excluidos: 0 } }), t, tag)).toBeNull();
    expect(contagemDoEvento(evento(1, { tipo: "ensaio_concluido", dados: { casos: 6, melhor: 3, igual: 2, pior: 1, sem_veredito: 0 } }), t, tag))
      .toBe("3 melhores · 2 iguais · 1 pior");
    expect(contagemDoEvento(evento(1, { tipo: "ensaio_concluido", dados: { situacao: "falhou" } }), t, tag)).toBeNull();
  });
});

describe("o que falta para a tarefa andar", () => {
  const em = (campos: Parameters<typeof tarefa>[0]) => tarefa({ atualizada_em: "2026-12-21T12:00:00Z", ...campos });
  it("toda situação aberta diz o próximo passo; encerrada não tem", () => {
    const sem = SITUACOES_DA_TAREFA.filter((situacao) => proximoPasso(em({ situacao, decisoes_pendentes: 1 }), t) === null);
    expect(sem).toEqual(["concluida", "cancelada"]);
  });
  it("proposta já decidida não pede decisão, e quem espera por um motivo já o mostra", () => {
    expect(proximoPasso(em({ situacao: "em_revisao", decisoes_pendentes: 1 }), t)).toBe("Decidir a proposta");
    expect(proximoPasso(em({ situacao: "em_revisao", aplicando: true }), t)).toBe("O sistema está aplicando o que foi aprovado, nada depende de você agora");
    expect(proximoPasso(em({ situacao: "na_fila", motivo: "limite_do_dia" }), t)).toBeNull();
    expect(proximoPasso(em({ situacao: "na_fila", tipo: "contribuir" }), t)).toBe("Abrir a tarefa e preparar a contribuição");
  });
  it("com decisão pendente, é ela que aparece, em qualquer situação aberta", () => {
    const passos = SITUACOES_DA_TAREFA.map((situacao) => [situacao, proximoPasso(em({ situacao, decisoes_pendentes: 1, falta: "sem_conta", motivo: "limite_do_dia" }), t)]);
    const decidir = passos.filter(([, passo]) => passo === "Abrir a tarefa: há uma decisão pendente").map(([s]) => s);
    expect(decidir).toEqual(["na_fila", "em_execucao", "bloqueada", "pausada", "acompanhando"]);
    expect(Object.fromEntries(passos)).toMatchObject({ aguardando_resposta: "Responder à pergunta do trabalhador", em_revisao: "Decidir a proposta" });
  });
  it("mudança sem confirmação pede para conferir em toda situação aberta, menos quando há decisão", () => {
    const passos = (decisoes_pendentes: number) => SITUACOES_DA_TAREFA.filter((situacao) => /conferir a mudança/.test(proximoPasso(em({ situacao, sem_confirmacao: 1, decisoes_pendentes }), t) ?? ""));
    expect(passos(0)).toEqual(SITUACOES_DA_TAREFA.filter((s) => !TAREFA_ENCERRADA.includes(s)));
    expect(passos(1)).toEqual([]);
  });
  it("só diz que começa sozinha quando nada falta; senão, diz o que a pessoa faz", () => {
    const sozinha = "Começa sozinha quando chegar a vez";
    expect(proximoPasso(em({ situacao: "na_fila", falta: null }), t)).toBe(sozinha);
    const passos = FALTAS_PARA_COMECAR.map((falta) => proximoPasso(em({ situacao: "na_fila", falta }), t));
    expect(new Set(passos).size).toBe(FALTAS_PARA_COMECAR.length);
    expect(passos).not.toContain(sozinha);
    // Um limite marcado antes não esconde o que falta agora.
    expect(proximoPasso(em({ situacao: "na_fila", motivo: "limite_do_dia", falta: "sem_conta" }), t)).toMatch(/^Conectar a conta/);
  });
  it("conta o tempo sem novidade só em tarefa aberta, a partir de uma hora", () => {
    const depois = (horas: number) => Date.parse("2026-12-21T12:00:00Z") + horas * 3_600_000;
    const dizer = (horas: number, situacao: "em_execucao" | "concluida" = "em_execucao") => semNovidade(em({ situacao }), t, tag, depois(horas));
    expect([0.9, 1, 5, 24, 71].map((h) => dizer(h))).toEqual([
      null, "Sem novidade há 1 hora", "Sem novidade há 5 horas", "Sem novidade há 1 dia", "Sem novidade há 2 dias",
    ]);
    expect(dizer(100, "concluida")).toBeNull();
  });
});
