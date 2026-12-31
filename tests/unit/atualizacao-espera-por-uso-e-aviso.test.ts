import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { montarMensagemDeJanelaPerdida, enviarAvisoDeJanelaPerdidaNoWhatsapp } from "@/lib/system/aviso-de-janela-perdida";
import {
  MOTIVO_ATENDIMENTO_EM_ANDAMENTO,
  MOTIVO_ATIVIDADE_INDISPONIVEL,
  MOTIVO_ATIVIDADE_RECENTE,
  MOTIVO_FORA_DA_JANELA,
  motivoDeEsperaPorUso,
  minutosSemUso,
  textoDoMotivoDeEspera,
} from "@/lib/system/espera-de-atualizacao";

const RAIZ = process.cwd();

describe("regra de espera da atualização (#5562)", () => {
  const agora = new Date("2026-12-16T03:00:00.000Z");

  it("lê minutos sem uso e recusa valor inválido/zero como regra desligada", () => {
    expect(minutosSemUso("30")).toBe(30);
    expect(minutosSemUso(" 5 ")).toBe(5);
    expect(minutosSemUso("")).toBeNull();
    expect(minutosSemUso("0")).toBeNull();
    expect(minutosSemUso("-10")).toBeNull();
    expect(minutosSemUso("abc")).toBeNull();
  });

  it("sem a regra configurada, nada bloqueia (comportamento de hoje)", () => {
    expect(
      motivoDeEsperaPorUso(agora, null, {
        ultimaAtividadeEm: agora.toISOString(),
        envioEmAndamento: true,
        iaEmAndamento: true,
      }),
    ).toBeNull();
  });

  it("atividade recente bloqueia; depois do tempo sem uso libera", () => {
    const recente = new Date(agora.getTime() - 10 * 60 * 1000).toISOString();
    expect(
      motivoDeEsperaPorUso(agora, 30, {
        ultimaAtividadeEm: recente,
        envioEmAndamento: false,
        iaEmAndamento: false,
      }),
    ).toBe(MOTIVO_ATIVIDADE_RECENTE);

    const antiga = new Date(agora.getTime() - 31 * 60 * 1000).toISOString();
    expect(
      motivoDeEsperaPorUso(agora, 30, {
        ultimaAtividadeEm: antiga,
        envioEmAndamento: false,
        iaEmAndamento: false,
      }),
    ).toBeNull();
  });

  it("envio ou turno de IA em andamento bloqueiam mesmo sem mensagem recente", () => {
    expect(
      motivoDeEsperaPorUso(agora, 30, {
        ultimaAtividadeEm: null,
        envioEmAndamento: true,
        iaEmAndamento: false,
      }),
    ).toBe(MOTIVO_ATENDIMENTO_EM_ANDAMENTO);
    expect(
      motivoDeEsperaPorUso(agora, 30, {
        ultimaAtividadeEm: null,
        envioEmAndamento: false,
        iaEmAndamento: true,
      }),
    ).toBe(MOTIVO_ATENDIMENTO_EM_ANDAMENTO);
  });

  it("indicadores indisponíveis adiam em vez de liberar no escuro", () => {
    expect(motivoDeEsperaPorUso(agora, 30, null)).toBe(MOTIVO_ATIVIDADE_INDISPONIVEL);
  });

  it("traduz o motivo e a janela perdida para o texto do WhatsApp", () => {
    expect(textoDoMotivoDeEspera(MOTIVO_FORA_DA_JANELA)).toContain("janela de manutenção");
    const mensagem = montarMensagemDeJanelaPerdida({
      marca: "Marca do Revendedor",
      versao: "v1.90.0",
      janela: "*/5 2-5 * * *",
      motivo: MOTIVO_ATIVIDADE_RECENTE,
      proxima: "17/12 às 02h00",
    });
    // A marca vem da instalação: o aviso nunca fixa o nome do produto.
    expect(mensagem.split("\n")[0]).toBe(
      "Marca do Revendedor — atualização não executada na janela de manutenção",
    );
    expect(mensagem).toContain("v1.90.0");
    expect(mensagem).toContain("atividade recente");
    expect(mensagem).toContain("Configurações → Atualização");
  });

  it("o envio do WhatsApp recusa sem configuração ou com destino fora do E.164", async () => {
    const semConfig = await enviarAvisoDeJanelaPerdidaNoWhatsapp({} as never, {
      canalId: "",
      destino: "",
      mensagem: "teste",
    });
    expect(semConfig.status).toBe("nao_configurado");
    const destinoRuim = await enviarAvisoDeJanelaPerdidaNoWhatsapp({} as never, {
      canalId: "canal-1",
      destino: "11999999999",
      mensagem: "teste",
    });
    expect(destinoRuim.status).toBe("recusado");
    expect(destinoRuim.motivo).toBe("destino_fora_do_padrao_e164");
  });
});

describe("shell da atualização: espera por uso e aviso da janela perdida", () => {
  it("a regra pura e o agente real passam no teste de shell novo", () => {
    const saida = execFileSync(
      "bash",
      [`${RAIZ}/tests/shell/atualizacao-espera-e-aviso.test.sh`],
      { cwd: RAIZ, encoding: "utf8", env: process.env },
    );
    expect(saida).toContain("Regra pura (motivo_de_espera_atualizacao)");
    expect(saida).toContain("Agente real — espera e aviso");
    expect(saida).toContain("tudo verde");
  });
});
