/**
 * A janela de recusa de pedido LGPD (#6739) fala a verdade sobre o aviso ao titular.
 *
 * 1. O texto do diálogo bate com o código que decide o envio: a rota só avisa
 *    quando o perfil do país da organização NÃO é o padrão (Brasil), e o país
 *    vazio ou sem perfil degrada para o padrão (`perfilDoPais`). Para cada país
 *    que o seletor de Configurações › Organização oferece, o nome dele tem de
 *    estar do lado certo da frase.
 * 2. Depois de recusar, a tela diz o que aconteceu com o aviso — cada causa que
 *    a rota devolve tem frase própria, e no `ja_avisado` fica dito que o motivo
 *    digitado agora não chegou ao titular.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { desfechoDoAviso } from "@/app/app/lgpd/requests/[id]/RefuseButton";
import { PAIS_PADRAO, paisesOferecidos, perfilDoPais } from "@/lib/legal/perfil-do-pais";

const fonte = readFileSync("app/app/lgpd/requests/[id]/RefuseButton.tsx", "utf8");
const dialogo = /"(Recuse quando a solicitação[^"]+)"/.exec(fonte)?.[1] ?? "";
const identidade = (texto: string) => texto;

describe("o diálogo de recusa diz para quem o motivo vai", () => {
  it("cita o lugar onde o país é cadastrado", () => {
    expect(dialogo).toContain("Configurações › Organização");
  });

  it("cada país oferecido está do lado certo: quem recebe o e-mail e quem não recebe nada", () => {
    // "…: com <quem recebe>, o titular recebe…; com <quem não recebe>, nada é enviado ao titular…"
    const corte = dialogo.lastIndexOf(";");
    const ladoQueRecebe = dialogo.slice(0, corte);
    const ladoSemEnvio = dialogo.slice(corte);
    expect(ladoQueRecebe).toContain("o titular recebe por e-mail");
    expect(ladoSemEnvio).toContain("nada é enviado ao titular");
    const oferecidos = paisesOferecidos();
    expect(oferecidos.length).toBeGreaterThan(1);
    for (const perfil of oferecidos) {
      const avisa = perfil.codigo !== PAIS_PADRAO;
      const certo = avisa ? ladoQueRecebe : ladoSemEnvio;
      const errado = avisa ? ladoSemEnvio : ladoQueRecebe.slice(ladoQueRecebe.indexOf(":"));
      expect(certo, `${perfil.nome} (${perfil.codigo}) ${avisa ? "recebe" : "não recebe"} o aviso`).toContain(perfil.nome);
      expect(errado, `${perfil.nome} não pode estar do outro lado`).not.toContain(perfil.nome);
    }
  });

  it("país em branco cai no padrão, e o diálogo diz isso", () => {
    expect(perfilDoPais("").codigo).toBe(PAIS_PADRAO);
    expect(dialogo).toMatch(/país em branco, nada é enviado ao titular/);
  });
});

describe("depois de recusar, a tela diz o que aconteceu com o aviso", () => {
  const causas = ["email_nao_configurado", "falha_envio", "sem_email", "ja_avisado", "so_fora_do_brasil"];

  it("enviado, e cada causa de não envio, têm frase própria", () => {
    const frases = [
      desfechoDoAviso({ enviado: true }, identidade).texto,
      ...causas.map((causa) => desfechoDoAviso({ enviado: false, causa }, identidade).texto),
    ];
    expect(new Set(frases).size).toBe(frases.length);
    expect(frases).not.toContain("Solicitação recusada.");
    expect(frases[0]).toMatch(/foi enviado por e-mail ao titular/);
  });

  it("sem e-mail configurado diz que o aviso não saiu, como alerta", () => {
    const d = desfechoDoAviso({ enviado: false, causa: "email_nao_configurado" }, identidade);
    expect(d.tom).toBe("warning");
    expect(d.texto).toMatch(/não foi enviado porque o envio de e-mail não está configurado/);
  });

  it("já avisado diz que o motivo digitado agora não chegou ao titular", () => {
    const d = desfechoDoAviso({ enviado: false, causa: "ja_avisado" }, identidade);
    expect(d.tom).toBe("warning");
    expect(d.texto).toMatch(/o motivo digitado aqui não chegou/);
  });

  it("resposta sem `aviso` (rota antiga) não inventa nada", () => {
    expect(desfechoDoAviso(undefined, identidade)).toEqual({ tom: "success", texto: "Solicitação recusada." });
  });
});
