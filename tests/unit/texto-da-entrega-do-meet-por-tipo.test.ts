// @vitest-environment node
/**
 * O TEXTO DA ENTREGA DO MEET SAI DO TIPO DE AGENDAMENTO, E O PADRÃO NÃO MUDA.
 *
 * A frase que chega ao cliente na entrega do link é fixa hoje. Quem atende
 * "diagnóstico rápido" recebe "Sua reunião está marcada para", e a mensagem
 * automática contradiz o vocabulário que o agente acabou de usar.
 *
 * Este arquivo mede as duas metades do contrato:
 *
 *   1. com texto próprio no tipo, é ELE que sai — com as variáveis trocadas
 *      pelos dados do compromisso;
 *   2. sem texto (vazio, nulo ou só espaço), sai a frase de hoje, palavra por
 *      palavra — instalação que nunca configurou nada não pode mudar de
 *      comportamento.
 *
 * A remarcação tem texto próprio porque a frase de primeiro envio, repetida
 * com outra data, faz o cliente achar que o sistema errou.
 */
import { describe, expect, it } from "vitest";

import { textoDoCompromisso } from "@/lib/agenda/texto-do-compromisso";
import { textoDoEnvioDoMeet } from "@/lib/agent-engine/agent/meet-delivery";

/** 23/11/2026, 19:30 em America/Sao_Paulo. */
const EM = "2026-11-23T22:30:00.000Z";
const LINK = "https://meet.google.com/abc-defg-hij";

const PADRAO_ENTREGA =
  "Sua reunião está marcada para 23/11/2026, 19:30 (America/Sao_Paulo). Link do Google Meet: https://meet.google.com/abc-defg-hij";

describe("texto da entrega do Meet por tipo de agendamento", () => {
  it("o texto do tipo vence a frase de fábrica, com as variáveis preenchidas", () => {
    const texto = textoDoCompromisso({
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: LINK,
      idioma: "pt-BR",
      molde:
        "Seu diagnóstico rápido é {{dia_da_semana}}, {{data}}, às {{hora}}. Entre por aqui: {{link}}",
    });

    expect(texto).toBe(
      "Seu diagnóstico rápido é segunda-feira, 23/11/2026, às 19:30. Entre por aqui: https://meet.google.com/abc-defg-hij",
    );
    expect(texto).not.toContain("Sua reunião está marcada para");
  });

  it("a remarcação usa o texto próprio dela, e não o de primeiro envio", () => {
    const texto = textoDoCompromisso({
      motivo: "remarcado",
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: LINK,
      idioma: "pt-BR",
      molde: "O horário do seu diagnóstico mudou. Agora é {{data}}, às {{hora}}. Link: {{link}}",
    });

    expect(texto).toBe(
      "O horário do seu diagnóstico mudou. Agora é 23/11/2026, às 19:30. Link: https://meet.google.com/abc-defg-hij",
    );
    expect(texto).not.toContain("está marcada para");
  });

  it("⛔ SEM texto no tipo, a frase de hoje sai palavra por palavra", () => {
    // O fallback é o contrato com quem já roda o sistema: qualquer instalação
    // existente tem os campos nulos, e nenhuma delas pode notar a mudança.
    const texto = textoDoCompromisso({
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: LINK,
      idioma: "pt-BR",
      molde: null,
    });

    expect(texto).toBe(PADRAO_ENTREGA);
  });

  it("⛔ texto só de espaço também cai na frase de hoje", () => {
    // Campo em branco no formulário é "quero o padrão", não uma mensagem vazia
    // no WhatsApp do cliente.
    const texto = textoDoCompromisso({
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: LINK,
      idioma: "pt-BR",
      molde: "   \n  ",
    });

    expect(texto).toBe(PADRAO_ENTREGA);
  });

  it("a remarcação sem texto próprio continua usando a frase de remarcação de hoje", () => {
    const texto = textoDoCompromisso({
      motivo: "remarcado",
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: LINK,
      idioma: "pt-BR",
      molde: undefined,
    });

    expect(texto).toBe(
      "O horário da sua reunião mudou. Agora é 23/11/2026, 19:30 (America/Sao_Paulo). Link do Google Meet: https://meet.google.com/abc-defg-hij",
    );
  });

  it("compromisso sem link não ganha link quando o texto do tipo cita {{link}}", () => {
    const texto = textoDoCompromisso({
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: null,
      idioma: "pt-BR",
      molde: "Seu horário é {{data}}, às {{hora}}.{{link}}",
    });

    expect(texto).toBe("Seu horário é 23/11/2026, às 19:30.");
    expect(texto).not.toMatch(/meet/i);
  });

  it("⛔ o ENVIO escolhe o texto do tipo pela razão da entrega", () => {
    // A escolha é do worker, não de quem escreve o texto: com `remarcado` vale
    // a frase de remarcação, mesmo que a de primeiro envio também esteja
    // preenchida. Sem esta regra, a remarcação mandaria "está marcada para".
    const comum = {
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: LINK,
      idioma: "pt-BR" as const,
      entregaDoTipo: "Primeiro envio: {{data}} às {{hora}}.",
      remarcacaoDoTipo: "Mudou para {{data}} às {{hora}}.",
    };

    expect(textoDoEnvioDoMeet({ ...comum, motivo: "primeiro_envio" })).toBe(
      `Primeiro envio: 23/11/2026 às 19:30.\nLink do Google Meet: ${LINK}`,
    );
    expect(textoDoEnvioDoMeet({ ...comum, motivo: "remarcado" })).toBe(
      `Mudou para 23/11/2026 às 19:30.\nLink do Google Meet: ${LINK}`,
    );
  });

  it("o ENVIO sem texto no tipo mantém a frase de hoje", () => {
    const texto = textoDoEnvioDoMeet({
      motivo: "primeiro_envio",
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: LINK,
      idioma: "pt-BR",
      entregaDoTipo: null,
      remarcacaoDoTipo: null,
    });

    expect(texto).toBe(PADRAO_ENTREGA);
  });

  it("variável desconhecida fica visível, para o erro aparecer em vez de sumir", () => {
    const texto = textoDoCompromisso({
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: LINK,
      idioma: "pt-BR",
      molde: "Olá, {{nome}}! Seu horário é {{data}}.",
    });

    expect(texto).toBe(
      `Olá, {{nome}}! Seu horário é 23/11/2026.\nLink do Google Meet: ${LINK}`,
    );
  });

  // O link pronto SEMPRE vai, como no lembrete (`agenda-reminder`): um texto
  // escrito sem `{{link}}` não pode deixar o cliente sem como entrar na sala.
  it("⛔ texto do tipo SEM {{link}}, com link pronto: o link vai na linha de baixo", () => {
    const texto = textoDoCompromisso({
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: LINK,
      idioma: "pt-BR",
      molde: "Seu diagnóstico rápido é {{quando}}.",
    });

    expect(texto).toBe(
      `Seu diagnóstico rápido é 23/11/2026, 19:30.\nLink do Google Meet: ${LINK}`,
    );
  });

  it("texto do tipo COM {{link}}: o link aparece uma vez só", () => {
    const texto = textoDoCompromisso({
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: LINK,
      idioma: "pt-BR",
      molde: "Entre por aqui: {{ LINK }}",
    });

    expect(texto).toBe(`Entre por aqui: ${LINK}`);
    expect(texto.split(LINK)).toHaveLength(2);
  });

  it("sem link, o texto do tipo sem {{link}} não ganha menção a link", () => {
    const texto = textoDoCompromisso({
      startsAt: EM,
      timeZone: "America/Sao_Paulo",
      url: null,
      idioma: "pt-BR",
      molde: "Sua visita é {{quando}}.",
    });

    expect(texto).toBe("Sua visita é 23/11/2026, 19:30.");
    expect(texto).not.toMatch(/link|meet/i);
  });
});
