/**
 * AS TRÊS CERCAS QUE COMPLETAM A RÉGUA DE SESSÃO: QR, AGENTES E O PASSO DE LEITURA.
 *
 * ─── Por que um censo, e não só caso de comportamento ─────────────────────
 * Aqui o defeito é de PRESENÇA: uma guarda que existe numa rota irmã e falta na
 * outra. Teste de comportamento cobre a que existe; o que some sem ninguém ver
 * é a linha que não foi escrita. Então este arquivo lê o FONTE e cobra a
 * simetria — do mesmo jeito que `varredura-anon-e-o-ultimo-bloco` faz com o
 * baseline.
 *
 * As três regras:
 * 1. QR de pareamento é SEGREDO: quem lê a imagem pode amarrar um telefone ao
 *    canal. As duas rotas têm de exigir `admin` e segundo fator (a de
 *    onboarding também o acompanhamento com escrita).
 * 2. Publicar agente e registrar servidor MCP externo é escrita de dono: os
 *    três guardas têm de cobrar o segundo fator.
 * 3. `dadosDoPasso` recebe `orgId` e usa service-role: NÃO pode morar num
 *    módulo `"use server"` — lá todo export vira Server Action pública.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const raiz = join(__dirname, "..", "..");
const ler = (rel: string) => readFileSync(join(raiz, rel), "utf8");

describe("QR do WhatsApp — a imagem é o segredo do pareamento", () => {
  const qrOnboarding = "app/api/v1/onboarding/whatsapp/qr/route.ts";
  const qrCanal = "app/api/v1/channel-sessions/[id]/qr/route.ts";

  it("⭐ a rota do onboarding exige acompanhamento com escrita, admin e segundo fator", () => {
    const fonte = ler(qrOnboarding);
    expect(fonte).toContain("requireSupportWrite()");
    expect(fonte).toContain('requireRole("admin"');
    expect(fonte).toContain("mfaEmDivida()");
  });

  it("⭐ a rota do canal exige admin e segundo fator (o acompanhamento já exigia)", () => {
    const fonte = ler(qrCanal);
    expect(fonte).toContain("requireSupportWrite()");
    expect(fonte).toContain('requireRole("admin"');
    expect(fonte).toContain("mfaEmDivida()");
  });
});

describe("agentes de IA — publicar e registrar MCP são escritas de dono", () => {
  const guardas = [
    "app/app/ai/agents/_actions.ts",
    "app/app/ai/agents/[id]/_actions.ts",
    "app/actions/agents/servidoresMcpDoAgente.ts",
  ];

  it("⭐ os três guardas cobram o segundo fator", () => {
    for (const arquivo of guardas) {
      expect(ler(arquivo), `${arquivo} sem mfaEmDivida()`).toContain("mfaEmDivida()");
    }
  });

  it("as duas actions de agente recusam sessão de acompanhamento somente leitura", () => {
    for (const arquivo of guardas) {
      expect(ler(arquivo), `${arquivo} sem supportWriteError`).toContain("supportWriteError");
    }
  });
});

describe("o passo de leitura do quadro não é Server Action", () => {
  const acoes = "app/actions/onboarding/montarQuadro.ts";
  const leitura = "lib/onboarding/quadro-do-passo.ts";

  it("⭐ `dadosDoPasso` não é exportado do módulo `use server`", () => {
    const fonte = ler(acoes);
    expect(fonte.split("\n")[0] ?? "").toBe('"use server";');
    // Comparação no fim da declaração: o nome só aparece em comentário.
    expect(fonte).not.toMatch(/export\s+async\s+function\s+dadosDoPasso\b/);
    expect(fonte).not.toMatch(/export\s+async\s+function\s+cerebroDoFuncionario\b/);
  });

  it("⭐ e vive num módulo comum, sem diretiva que o torne endpoint", () => {
    const fonte = ler(leitura);
    // A diretiva só vale como DIRETIVA na primeira linha do módulo; citá-la em
    // comentário (é o que este arquivo faz, para explicar o motivo) não conta.
    expect((fonte.split("\n")[0] ?? "").trim()).not.toBe('"use server";');
    expect(fonte).toMatch(/export\s+async\s+function\s+dadosDoPasso\b/);
  });

  it("a página do passo chama a leitura do módulo comum", () => {
    const pagina = ler("app/onboarding/funil/page.tsx");
    expect(pagina).toContain('from "@/lib/onboarding/quadro-do-passo"');
    expect(pagina).not.toContain('from "@/app/actions/onboarding/montarQuadro"');
  });
});
