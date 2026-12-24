/**
 * Quem decide se a anotação do agente espera aprovação é o administrador, pela
 * tela. A chave só aparece no esquema que a lê e na ação que a grava: rota de API,
 * ferramenta MCP, worker ou função do banco que a cite reprova aqui.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { arquivosDeCodigo, caminhoRelativo, RAIZ_DO_REPO } from "./helpers/varrer-codigo";

const LEITURA = "lib/schemas/settings.ts";
const PORTA = "app/actions/settings/definirAprovacaoDasAnotacoes.ts";
const PORTA_DO_LIMITE = "app/actions/settings/definirLimiteDoPesoDaMemoria.ts";

const arquivos = arquivosDeCodigo(["app", "lib", "workers", "components", "hooks"]).map((a) => ({
  nome: caminhoRelativo(a),
  texto: readFileSync(a, "utf8"),
}));
const comTexto = (padrao: RegExp) =>
  arquivos.filter((a) => padrao.test(a.texto)).map((a) => a.nome).sort();

describe("a opção de aprovar as anotações do agente tem uma porta só", () => {
  it("a chave só está no esquema e na ação do administrador", () => {
    expect(comTexto(/aprovar_anotacoes_do_agente/)).toEqual([PORTA, LEITURA].sort());
  });

  it("só as duas ações da tela Memória gravam o bloco `memoria_da_ia`", () => {
    expect(comTexto(/memoria_da_ia["'\]]*\s*:/)).toEqual([PORTA, PORTA_DO_LIMITE].sort());
  });

  it("nenhuma função do banco cita o bloco", () => {
    const baseline = readFileSync(path.join(RAIZ_DO_REPO, "supabase/baseline.sql"), "utf8");
    expect(baseline).toContain("cliente_pela_agenda");
    expect(baseline).not.toContain("memoria_da_ia");
  });
});
