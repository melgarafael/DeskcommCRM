import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { efeitoDaAcao, efeitosDepois } from "./negocios-efeitos";

const PASTA = path.join(process.cwd(), "lib/automation/actions");

/** Os tipos que o motor registra, lidos da fonte: é a lista que cresce sem avisar a prévia. */
function tiposRegistrados(): string[] {
  const tipos: string[] = [];
  for (const arquivo of readdirSync(PASTA)) {
    if (!arquivo.endsWith(".ts") || arquivo.endsWith(".test.ts") || arquivo === "index.ts") continue;
    const fonte = readFileSync(path.join(PASTA, arquivo), "utf8");
    if (!/^registerAction\(/m.test(fonte)) continue;
    const tipo = /^(?:export )?const (?:TIPO|TYPE|tipo)\b[^=]*= "([a-z_]+)"/m.exec(fonte) ?? /^registerAction\(\{\s*type: "([a-z_]+)"/m.exec(fonte);
    if (!tipo?.[1]) throw new Error(`não achei o tipo de ${arquivo}`);
    tipos.push(tipo[1]);
  }
  return tipos;
}

describe("efeito de cada ação de automação", () => {
  it("só as duas que decidem na hora ficam sem previsão", () => {
    const tipos = tiposRegistrados();
    expect(tipos.length).toBeGreaterThan(14);
    expect(tipos.filter((t) => efeitoDaAcao(t) === "desconhecido").sort()).toEqual(["ai_decide", "create_or_move_lead"]);
  });

  it("ação que ninguém classificou barra a proposta", () => {
    expect(efeitoDaAcao("acao_que_ainda_nao_existe")).toBe("desconhecido");
  });

  it("quem escreve para o cliente nunca aparece como ação interna", () => {
    for (const t of ["send_whatsapp_message", "send_email", "send_ai_message", "start_message_flow", "request_satisfaction", "reply_private_comment"]) {
      expect(efeitoDaAcao(t)).toBe("fala_com_cliente");
    }
  });
});

describe("efeito de uma regra que só dispara depois", () => {
  it.each([
    ["ação desconhecida", ["acao_que_ainda_nao_existe"], ["desconhecido"]],
    ["ação desconhecida ao lado de uma que fala", ["send_whatsapp_message", "ai_decide"], ["saida_futura", "desconhecido"]],
    ["outro sistema", ["call_webhook"], ["sistema_externo"]],
    ["outro sistema ao lado de uma interna", ["add_tag", "call_webhook"], ["sistema_externo"]],
    ["mensagem ao cliente", ["send_email", "send_whatsapp_message"], ["saida_futura"]],
    ["só dentro do CRM", ["add_tag", "notify_team"], ["dispara_automacao"]],
    ["só aviso", ["notify_team"], ["dispara_automacao"]],
  ])("%s", (_nome, acoes, esperado) => {
    expect(efeitosDepois({ actions: acoes.map((type) => ({ type })) })).toEqual(esperado);
  });
});
