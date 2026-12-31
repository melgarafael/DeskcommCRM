/**
 * A janela de recusa de pedido LGPD (#6739) fala a verdade sobre o aviso ao titular.
 *
 * 1. O texto do diálogo bate com o código que decide o envio: desde o doc 569
 *    (B) a rota avisa o titular em todo país — no Brasil pela LGPD (art. 18,
 *    § 4º), fora dele pelo art. 12.º —, então o diálogo diz que o motivo vai
 *    ao titular e não promete a ninguém que "nada é enviado".
 * 2. Depois de recusar, a tela diz o que aconteceu com o aviso — cada causa que
 *    a rota devolve tem frase própria, e no `ja_avisado` fica dito que o motivo
 *    digitado agora não chegou ao titular.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { desfechoDoAviso } from "@/app/app/lgpd/requests/[id]/RefuseButton";

const fonte = readFileSync("app/app/lgpd/requests/[id]/RefuseButton.tsx", "utf8");
const dialogo = /"(Recuse quando a solicitação[^"]+)"/.exec(fonte)?.[1] ?? "";
const identidade = (texto: string) => texto;

describe("o diálogo de recusa diz para quem o motivo vai", () => {
  it("diz que o titular recebe o motivo por e-mail, e as duas condições do envio", () => {
    expect(dialogo).toContain("O titular recebe por e-mail o aviso da recusa com o motivo escrito aqui");
    expect(dialogo).toContain("se houver e-mail dele e o envio de e-mail estiver configurado");
  });

  it("não promete a país nenhum que o motivo fica só na auditoria", () => {
    expect(dialogo).not.toMatch(/nada é enviado ao titular|fica só na auditoria|Brasil/);
  });
});

describe("depois de recusar, a tela diz o que aconteceu com o aviso", () => {
  const causas = ["email_nao_configurado", "falha_envio", "sem_email", "ja_avisado"];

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
