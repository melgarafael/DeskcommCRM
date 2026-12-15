import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";
import { ActivityTab, runFoiIgnorado } from "@/app/app/webhooks/_components/ActivityTab";
import type { AutomationRuleRunRow } from "@/hooks/webhooks/useAutomationRules";

/**
 * A ABA ATIVIDADE diz "Ignorado" quando a resposta privada só pulou por um
 * motivo esperado (#5932), e continua dizendo "Falhou" quando o envio é
 * incerto ou a ação diz que não conseguiu.
 *
 * O status GRAVADO do run continua `failed` — é a doutrina do agregador, que
 * trata `skipped` como "não saiu". Quem troca o selo é a tela, com o motivo de
 * CADA ação; o teste prova os três casos que importam: só pulo esperado,
 * resultado incerto e run misto.
 */
const estado = vi.hoisted(() => ({ runs: [] as AutomationRuleRunRow[], espanhol: false }));

vi.mock("@/hooks/webhooks/useAutomationRules", () => ({
  useAutomationRuns: () => ({ data: { data: estado.runs }, isLoading: false, refetch: vi.fn() }),
  useResendAutomationRun: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => (estado.espanhol ? traduzir(texto, "es") : texto),
}));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({
  useLocaleDeData: () => undefined,
  useTagDeIdioma: () => "pt-BR",
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

type Acao = AutomationRuleRunRow["actions_result"][number];

function run(acoes: Acao[], status: AutomationRuleRunRow["status"]): AutomationRuleRunRow {
  return {
    id: "run-1",
    organization_id: "org-1",
    rule_id: "regra-1",
    event_id: "evt-1",
    status,
    actions_result: acoes,
    error: null,
    created_at: "2026-12-13T10:00:00Z",
    automation_rules: { name: "Responde quem comentou" },
  };
}

const pulou = (reason: string): Acao => ({
  type: "reply_private_comment",
  status: "skipped",
  detail: { reason },
});

function textoDe(linha: AutomationRuleRunRow): string {
  estado.runs = [linha];
  return render(<ActivityTab />).container.textContent ?? "";
}

describe("resposta privada na atividade", () => {
  it("só pulo esperado (comentário já respondido): mostra Ignorado e o motivo, não Falhou", () => {
    const texto = textoDe(run([pulou("comentario_ja_respondido")], "failed"));
    expect(texto).toContain("Ignorado");
    expect(texto).toContain("Este comentário já recebeu a resposta privada");
    expect(texto).not.toContain("Falhou");
  });

  it("janela de 7 dias também é ignorado, com a frase da janela", () => {
    const texto = textoDe(run([pulou("janela_de_7_dias_expirada")], "failed"));
    expect(texto).toContain("Ignorado");
    expect(texto).toContain("prazo de 7 dias");
  });

  it("resultado incerto NÃO é ignorado: continua Falhou, com a frase de conferir a conversa", () => {
    const texto = textoDe(
      run(
        [
          {
            type: "reply_private_comment",
            status: "failed",
            error: "resultado_incerto",
            detail: { reason: "resultado_incerto", upstream_status: 502 },
          },
        ],
        "failed",
      ),
    );
    expect(texto).toContain("Falhou");
    expect(texto).toContain("Não houve confirmação");
    expect(texto).toContain("Confira a conversa");
    expect(texto).not.toContain("recebeu o pedido");
    expect(texto).not.toContain("Ignorado");
  });

  it("run misto (a resposta privada pulou e outra ação rodou) não vira Ignorado", () => {
    const texto = textoDe(
      run([pulou("comentario_ja_respondido"), { type: "add_tag", status: "success" }], "partial"),
    );
    expect(texto).toContain("Parcial");
    expect(texto).not.toContain("Ignorado");
  });

  it("canal indisponível NÃO promete nova tentativa automática", () => {
    const texto = textoDe(
      run(
        [
          {
            type: "reply_private_comment",
            status: "failed",
            error: "canal_indisponivel",
            detail: { reason: "canal_indisponivel" },
          },
        ],
        "failed",
      ),
    );
    expect(texto).toContain("Confira a conexão");
    expect(texto).not.toContain("próxima execução tenta de novo");
  });

  it("429 com espera válida explica o alcance da tentativa", () => {
    const texto = textoDe(
      run(
        [
          {
            type: "reply_private_comment",
            status: "skipped",
            detail: { reason: "limite_do_provedor", upstream_status: 429, retry_after_seconds: 120 },
          },
        ],
        "failed",
      ),
    );
    expect(texto).toContain("120 segundos");
    expect(texto).toContain("Esta chamada não tenta de novo");
    expect(texto).toContain("outras ações, regras ou execuções retomadas");
  });

  it("não inventa prazo quando falta a espera ou a confirmação", () => {
    for (const detail of [
      { reason: "limite_do_provedor", upstream_status: 429 },
      { reason: "limite_do_provedor", upstream_status: 429, retry_after_seconds: -1 },
      { reason: "resultado_incerto", upstream_status: 429, retry_after_seconds: 120 },
    ]) {
      const texto = textoDe(run([{ ...pulou(detail.reason), detail }], "failed"));
      expect(texto).not.toContain("segundos");
    }
  });

  it("contato anonimizado e autor removido entram como Ignorado, com motivo", () => {
    const anonimizado = textoDe(run([pulou("contato_anonimizado")], "failed"));
    expect(anonimizado).toContain("Ignorado");
    expect(anonimizado).toContain("anonimizado");
    const removido = textoDe(run([pulou("comentario_autor_removido")], "failed"));
    expect(removido).toContain("Ignorado");
    expect(removido).toContain("autor do comentário");
  });

  it("tag com sucesso + pulo esperado: Parcial, sem inventar falha", () => {
    const texto = textoDe(
      run(
        [
          { type: "add_tag", status: "success" },
          {
            type: "reply_private_comment",
            status: "skipped",
            detail: { reason: "comentario_ja_respondido" },
          },
        ],
        "partial",
      ),
    );
    expect(texto).toContain("Parcial");
    expect(texto).toContain("já recebeu a resposta privada");
    expect(texto).not.toContain("Falhou");
  });

  it("a função pura concorda com a tela", () => {
    expect(runFoiIgnorado(run([pulou("oportunidade_de_resposta_esgotada")], "failed"))).toBe(true);
    expect(runFoiIgnorado(run([pulou("comentario_nao_encontrado")], "failed"))).toBe(false);
    expect(
      runFoiIgnorado(
        run([{ type: "reply_private_comment", status: "failed", error: "falha_do_provedor" }], "failed"),
      ),
    ).toBe(false);
    expect(runFoiIgnorado(run([], "success"))).toBe(false);
  });
});

describe("conferência final na atividade", () => {
  it.each([
    ["followup_indisponivel", "verificar o follow-up", "verificar el seguimiento"],
    ["agenda_do_contato_indisponivel", "consultar a agenda", "consultar la agenda"],
    ["historico_da_regra_indisponivel", "verificar o histórico", "verificar el historial"],
  ])("%s aparece como falha e tem explicação em espanhol", (reason, pt, es) => {
    const linha = run(
      [{ type: "reply_private_comment", status: "failed", error: reason, detail: { reason } }],
      "failed",
    );
    const texto = textoDe(linha);
    expect(texto).toContain("Falhou");
    expect(texto).not.toContain("Ignorado");
    expect(texto).toContain(pt);
    estado.espanhol = true;
    try {
      expect(textoDe(linha)).toContain(es);
    } finally {
      estado.espanhol = false;
    }
  });
});
