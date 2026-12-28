/**
 * O PEDIDO LGPD RECUSADO NÃO CONTA COMO ABERTO NA ADMINISTRAÇÃO (#6740).
 *
 * O #6738 criou `STATUS_ENCERRADOS` em `lib/lgpd/types.ts` e o `refused` como
 * estado terminal. As telas e rotas da administração ainda repetiam
 * `(completed,failed)` / `new Set(["completed", "failed"])`, então um pedido
 * recusado continuava contando como aberto e em risco de prazo aqui.
 *
 * Este arquivo segura:
 *  1. as listas derivam da fonte única (`STATUS_ENCERRADOS`), e o `in` do
 *     PostgREST é montado a partir dela — sem literal antigo em lugar nenhum;
 *  2. o vocabulário do admin aceita todo estado encerrado (o `tsgo` reprova se
 *     `AdminLgpdStatus` voltar a ser uma união paralela);
 *  3. a contagem do prazo não mostra número para `refused`.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { AdminLgpdStatus } from "@/hooks/useAdminLGPDRequests";
import { contagemDoPrazo, TERMINAIS } from "@/lib/lgpd/contagem-do-prazo";
import { statusEncerradosIn } from "@/lib/lgpd/status-encerrados";
import { STATUS_ENCERRADOS } from "@/lib/lgpd/types";

import { arquivosDeCodigo, caminhoRelativo } from "./helpers/varrer-codigo";

const PRAZO = "2026-10-05T00:00:00.000Z";
const AGORA = new Date("2026-10-05T12:00:00.000Z");
const semTraduzir = (texto: string) => texto;

describe("estados encerrados no admin: fonte única", () => {
  it("TERMINAIS deriva de STATUS_ENCERRADOS e não fica para trás", () => {
    expect([...TERMINAIS].sort()).toEqual([...STATUS_ENCERRADOS].sort());
    for (const status of STATUS_ENCERRADOS) {
      expect(TERMINAIS.has(status)).toBe(true);
    }
  });

  it("statusEncerradosIn monta o operador in a partir de STATUS_ENCERRADOS", () => {
    expect(statusEncerradosIn()).toBe(`(${STATUS_ENCERRADOS.join(",")})`);
  });

  it("o vocabulário do admin aceita todo estado encerrado", () => {
    // O tipo `AdminLgpdStatus` é alias de `LgpdRequestStatus`; se alguém voltar
    // a declarar uma união própria sem um estado encerrado, o tsgo reprova aqui.
    const aceita = (status: AdminLgpdStatus) => status;
    for (const status of STATUS_ENCERRADOS) {
      expect(aceita(status)).toBe(status);
    }
  });

  it("nenhuma rota ou tela guarda o literal antigo (completed,failed)", () => {
    const arquivos = arquivosDeCodigo(["app", "components", "lib", "hooks"]);
    const relativos = arquivos.map(caminhoRelativo);
    // Controle positivo: a varredura alcançou as rotas que tinham o literal.
    expect(relativos).toContain("app/api/v1/admin/dashboard/kpis/route.ts");
    expect(relativos).toContain("app/api/v1/admin/tenants/[id]/route.ts");

    const comLiteral = arquivos
      .filter((arquivo) => readFileSync(arquivo, "utf8").includes("(completed,failed)"))
      .map(caminhoRelativo);
    expect(comLiteral).toEqual([]);
  });
});

describe("contagem do prazo no admin: pedido recusado não tem número", () => {
  it("refused (e todo encerrado) devolve travessão, nunca atraso ou horas restantes", () => {
    expect(contagemDoPrazo(PRAZO, "refused", semTraduzir, AGORA)).toBe("—");
    for (const status of STATUS_ENCERRADOS) {
      expect(contagemDoPrazo(PRAZO, status, semTraduzir, AGORA)).toBe("—");
    }
  });
});
