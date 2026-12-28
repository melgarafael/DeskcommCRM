import { describe, expect, it } from "vitest";

import {
  botoesDeRespostaRapidaDoModelo,
  botoesDoLembrete,
  componentesDeBotoesDoLembrete,
  estadoAposEnviarLembreteComBotoes,
  lerPayloadDaPresenca,
  normalizarEstadoDePresenca,
  payloadDaPresenca,
  registrarRespostaDePresenca,
  ROTULO_CONFIRMO,
  ROTULO_NAO_VOU,
  type CompromissoDePresenca,
  type EstadoDePresenca,
  type RepositorioDePresenca,
} from "@/lib/agenda/confirmacao-de-presenca";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const CONTATO = "33333333-3333-4333-8333-333333333333";
const OUTRO_CONTATO = "44444444-4444-4444-8444-444444444444";
const COMPROMISSO_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COMPROMISSO_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AGORA = new Date("2026-12-16T15:00:00.000Z");
const DAQUI_A_POUCO = "2026-12-17T15:00:00.000Z";

/**
 * Banco de mentira do fluxo: guarda os compromissos por id e imita o CAS do
 * UPDATE (`where presence_confirmation = de`). O que o teste precisa provar é
 * que a resposta cai no compromisso CERTO e que a segunda resposta não grava.
 */
function bancoDeMentira(iniciais: CompromissoDePresenca[]) {
  const linhas = new Map(iniciais.map((c) => [c.id, { ...c }]));
  const gravacoes: Array<{ appointmentId: string; para: EstadoDePresenca; respondidoEm: Date }> = [];

  const repo: RepositorioDePresenca = {
    async lerCompromisso(organizationId, appointmentId) {
      const linha = linhas.get(appointmentId);
      if (!linha || linha.organizationId !== organizationId) return null;
      return { ...linha };
    },
    async gravarResposta({ organizationId, appointmentId, contactId, de, para, respondidoEm }) {
      const linha = linhas.get(appointmentId);
      if (!linha) return false;
      if (linha.organizationId !== organizationId) return false;
      if (linha.contactId !== contactId) return false;
      if (linha.presenceConfirmation !== de) return false;
      linha.presenceConfirmation = para;
      gravacoes.push({ appointmentId, para, respondidoEm });
      return true;
    },
  };

  return {
    repo,
    gravacoes,
    estado: (id: string) => linhas.get(id)?.presenceConfirmation,
  };
}

function compromisso(
  id: string,
  extra: Partial<CompromissoDePresenca> = {},
): CompromissoDePresenca {
  return {
    id,
    organizationId: ORG,
    contactId: CONTATO,
    status: "confirmed",
    startsAt: DAQUI_A_POUCO,
    presenceConfirmation: "aguardando",
    ...extra,
  };
}

describe("lembrete de agendamento com botões de presença (#5147)", () => {
  it("monta os dois botões com os rótulos pedidos e o ID do compromisso no payload", () => {
    const botoes = botoesDoLembrete(COMPROMISSO_A);

    expect(botoes).toEqual([
      { id: `agenda:presenca:${COMPROMISSO_A}:sim`, title: ROTULO_CONFIRMO },
      { id: `agenda:presenca:${COMPROMISSO_A}:nao`, title: ROTULO_NAO_VOU },
    ]);
    expect(botoes[0]?.title).toBe("Confirmo");
    expect(botoes[1]?.title).toBe("Não vou poder ir");
  });

  it("o payload do botão faz ida e volta e só é lido no formato do lembrete", () => {
    expect(lerPayloadDaPresenca(payloadDaPresenca(COMPROMISSO_A, "sim"))).toEqual({
      appointmentId: COMPROMISSO_A,
      resposta: "sim",
    });
    expect(lerPayloadDaPresenca(payloadDaPresenca(COMPROMISSO_A, "nao"))).toEqual({
      appointmentId: COMPROMISSO_A,
      resposta: "nao",
    });

    // Payload de outro fluxo não é sequestrado pela confirmação de presença.
    expect(lerPayloadDaPresenca("confirmar_pedido_123")).toBeNull();
    expect(lerPayloadDaPresenca("agenda:presenca:nao-e-uuid:sim")).toBeNull();
    expect(lerPayloadDaPresenca(`agenda:presenca:${COMPROMISSO_A}:talvez`)).toBeNull();
    expect(lerPayloadDaPresenca(null)).toBeNull();
    expect(lerPayloadDaPresenca("")).toBeNull();
  });

  it("monta os componentes de resposta rápida do modelo com o payload deste envio", () => {
    expect(componentesDeBotoesDoLembrete(COMPROMISSO_A)).toEqual([
      {
        type: "button",
        sub_type: "quick_reply",
        index: "0",
        parameters: [{ type: "payload", payload: `agenda:presenca:${COMPROMISSO_A}:sim` }],
      },
      {
        type: "button",
        sub_type: "quick_reply",
        index: "1",
        parameters: [{ type: "payload", payload: `agenda:presenca:${COMPROMISSO_A}:nao` }],
      },
    ]);
  });

  it("conta só os botões de resposta rápida do modelo (URL não serve)", () => {
    const modeloComUm = [
      { type: "BODY", text: "Seu horário é amanhã." },
      {
        type: "BUTTONS",
        buttons: [
          { type: "URL", text: "Ver local", url: "https://exemplo.test" },
          { type: "QUICK_REPLY", text: "Confirmo" },
        ],
      },
    ];
    const modeloComDois = [
      {
        type: "BUTTONS",
        buttons: [
          { type: "QUICK_REPLY", text: "Confirmo" },
          { type: "QUICK_REPLY", text: "Não vou poder ir" },
        ],
      },
    ];

    expect(botoesDeRespostaRapidaDoModelo(modeloComUm)).toBe(1);
    expect(botoesDeRespostaRapidaDoModelo(modeloComDois)).toBe(2);
    expect(botoesDeRespostaRapidaDoModelo(null)).toBe(0);
    expect(botoesDeRespostaRapidaDoModelo("lixo")).toBe(0);
  });

  it("o botão Confirmo grava `confirmada` no compromisso certo e não toca no outro", async () => {
    const banco = bancoDeMentira([
      compromisso(COMPROMISSO_A),
      compromisso(COMPROMISSO_B, { presenceConfirmation: "sem_resposta" }),
    ]);

    const desfecho = await registrarRespostaDePresenca(banco.repo, {
      organizationId: ORG,
      contactId: CONTATO,
      payload: botoesDoLembrete(COMPROMISSO_A)[0]!.id,
      respondidoEm: AGORA,
    });

    expect(desfecho).toEqual({
      capturada: true,
      compromissoId: COMPROMISSO_A,
      estado: "confirmada",
    });
    expect(banco.estado(COMPROMISSO_A)).toBe("confirmada");
    expect(banco.estado(COMPROMISSO_B)).toBe("sem_resposta");
    expect(banco.gravacoes).toEqual([
      { appointmentId: COMPROMISSO_A, para: "confirmada", respondidoEm: AGORA },
    ]);
  });

  it("o botão Não vou poder ir grava `recusada` no compromisso certo", async () => {
    const banco = bancoDeMentira([
      compromisso(COMPROMISSO_A),
      compromisso(COMPROMISSO_B),
    ]);

    const desfecho = await registrarRespostaDePresenca(banco.repo, {
      organizationId: ORG,
      contactId: CONTATO,
      payload: botoesDoLembrete(COMPROMISSO_B)[1]!.id,
      respondidoEm: AGORA,
    });

    expect(desfecho).toEqual({
      capturada: true,
      compromissoId: COMPROMISSO_B,
      estado: "recusada",
    });
    expect(banco.estado(COMPROMISSO_B)).toBe("recusada");
    expect(banco.estado(COMPROMISSO_A)).toBe("aguardando");
  });

  it("resposta repetida não sobrescreve nem grava de novo; a resposta contrária vale (mudou de ideia)", async () => {
    const banco = bancoDeMentira([compromisso(COMPROMISSO_A)]);

    const primeira = await registrarRespostaDePresenca(banco.repo, {
      organizationId: ORG,
      contactId: CONTATO,
      payload: botoesDoLembrete(COMPROMISSO_A)[0]!.id,
      respondidoEm: AGORA,
    });
    const repetida = await registrarRespostaDePresenca(banco.repo, {
      organizationId: ORG,
      contactId: CONTATO,
      // mesma resposta, quinze minutos depois (reentrega ou toque duplo)
      payload: botoesDoLembrete(COMPROMISSO_A)[0]!.id,
      respondidoEm: new Date(AGORA.getTime() + 15 * 60_000),
    });
    const contraria = await registrarRespostaDePresenca(banco.repo, {
      organizationId: ORG,
      contactId: CONTATO,
      payload: botoesDoLembrete(COMPROMISSO_A)[1]!.id,
      respondidoEm: new Date(AGORA.getTime() + 20 * 60_000),
    });

    expect(primeira).toEqual({
      capturada: true,
      compromissoId: COMPROMISSO_A,
      estado: "confirmada",
    });
    expect(repetida).toEqual({
      capturada: false,
      motivo: "resposta_repetida",
      estado: "confirmada",
    });
    expect(contraria).toEqual({
      capturada: true,
      compromissoId: COMPROMISSO_A,
      estado: "recusada",
      mudouDeIdeia: true,
    });
    expect(banco.estado(COMPROMISSO_A)).toBe("recusada");
    expect(banco.gravacoes).toHaveLength(2);
  });

  it("tipo com mais de um degrau: o lembrete seguinte preserva a resposta, e mudar de ideia vale nos dois sentidos", async () => {
    const banco = bancoDeMentira([compromisso(COMPROMISSO_A, { presenceConfirmation: "sem_resposta" })]);

    // 1º degrau: sai o lembrete com botões; o estado vira aguardando.
    const aposPrimeiro = estadoAposEnviarLembreteComBotoes("sem_resposta");
    expect(aposPrimeiro).toBe("aguardando");
    // Cliente confirma.
    expect(
      await registrarRespostaDePresenca(banco.repo, {
        organizationId: ORG,
        contactId: CONTATO,
        payload: botoesDoLembrete(COMPROMISSO_A)[0]!.id,
        respondidoEm: AGORA,
      }),
    ).toEqual({ capturada: true, compromissoId: COMPROMISSO_A, estado: "confirmada" });
    // 2º degrau: o lembrete sai de novo, mas não apaga a resposta já dada.
    expect(estadoAposEnviarLembreteComBotoes("confirmada")).toBe("confirmada");
    // No 2º lembrete o cliente muda de ideia: "Não vou poder ir" vale.
    expect(
      await registrarRespostaDePresenca(banco.repo, {
        organizationId: ORG,
        contactId: CONTATO,
        payload: botoesDoLembrete(COMPROMISSO_A)[1]!.id,
        respondidoEm: new Date(AGORA.getTime() + 20 * 60_000),
      }),
    ).toEqual({
      capturada: true,
      compromissoId: COMPROMISSO_A,
      estado: "recusada",
      mudouDeIdeia: true,
    });
    // E volta atrás de novo, no sentido contrário.
    expect(
      await registrarRespostaDePresenca(banco.repo, {
        organizationId: ORG,
        contactId: CONTATO,
        payload: botoesDoLembrete(COMPROMISSO_A)[0]!.id,
        respondidoEm: new Date(AGORA.getTime() + 25 * 60_000),
      }),
    ).toEqual({
      capturada: true,
      compromissoId: COMPROMISSO_A,
      estado: "confirmada",
      mudouDeIdeia: true,
    });
    expect(banco.estado(COMPROMISSO_A)).toBe("confirmada");
    expect(banco.gravacoes).toHaveLength(3);
  });

  it("não grava se o compromisso é de outro contato, de outra org, já encerrou ou já começou", async () => {
    const deOutroContato = bancoDeMentira([
      compromisso(COMPROMISSO_A, { contactId: OUTRO_CONTATO }),
    ]);
    expect(
      await registrarRespostaDePresenca(deOutroContato.repo, {
        organizationId: ORG,
        contactId: CONTATO,
        payload: botoesDoLembrete(COMPROMISSO_A)[0]!.id,
        respondidoEm: AGORA,
      }),
    ).toEqual({ capturada: false, motivo: "compromisso_de_outro_contato" });
    expect(deOutroContato.gravacoes).toHaveLength(0);

    const deOutraOrg = bancoDeMentira([
      compromisso(COMPROMISSO_A, { organizationId: OUTRA_ORG, contactId: OUTRO_CONTATO }),
    ]);
    expect(
      await registrarRespostaDePresenca(deOutraOrg.repo, {
        organizationId: ORG,
        contactId: CONTATO,
        payload: botoesDoLembrete(COMPROMISSO_A)[0]!.id,
        respondidoEm: AGORA,
      }),
    ).toEqual({ capturada: false, motivo: "compromisso_nao_encontrado" });

    const cancelado = bancoDeMentira([compromisso(COMPROMISSO_A, { status: "cancelled" })]);
    expect(
      await registrarRespostaDePresenca(cancelado.repo, {
        organizationId: ORG,
        contactId: CONTATO,
        payload: botoesDoLembrete(COMPROMISSO_A)[0]!.id,
        respondidoEm: AGORA,
      }),
    ).toEqual({ capturada: false, motivo: "compromisso_encerrado" });

    const jaComecou = bancoDeMentira([
      compromisso(COMPROMISSO_A, { startsAt: "2026-12-16T14:59:59.000Z" }),
    ]);
    expect(
      await registrarRespostaDePresenca(jaComecou.repo, {
        organizationId: ORG,
        contactId: CONTATO,
        payload: botoesDoLembrete(COMPROMISSO_A)[1]!.id,
        respondidoEm: AGORA,
      }),
    ).toEqual({ capturada: false, motivo: "lembrete_vencido" });

    // Nenhum desses casos gravou nada.
    expect(deOutraOrg.gravacoes).toHaveLength(0);
    expect(cancelado.gravacoes).toHaveLength(0);
    expect(jaComecou.gravacoes).toHaveLength(0);
  });

  it("payload de outro fluxo não vira resposta de presença", async () => {
    const banco = bancoDeMentira([compromisso(COMPROMISSO_A)]);
    const desfecho = await registrarRespostaDePresenca(banco.repo, {
      organizationId: ORG,
      contactId: CONTATO,
      payload: "confirmar_pedido_123",
      respondidoEm: AGORA,
    });
    expect(desfecho).toEqual({ capturada: false, motivo: "payload_invalido" });
    expect(banco.gravacoes).toHaveLength(0);
  });

  it("o estado só vira `aguardando` quando ainda não houve resposta", () => {
    expect(estadoAposEnviarLembreteComBotoes("sem_resposta")).toBe("aguardando");
    expect(estadoAposEnviarLembreteComBotoes("aguardando")).toBe("aguardando");
    expect(estadoAposEnviarLembreteComBotoes("confirmada")).toBe("confirmada");
    expect(estadoAposEnviarLembreteComBotoes("recusada")).toBe("recusada");
    expect(normalizarEstadoDePresenca("confirmada")).toBe("confirmada");
    expect(normalizarEstadoDePresenca("valor_estranho")).toBe("sem_resposta");
    expect(normalizarEstadoDePresenca(null)).toBe("sem_resposta");
  });
});
