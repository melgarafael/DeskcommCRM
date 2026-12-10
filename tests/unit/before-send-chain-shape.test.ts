import { describe, expect, it } from "vitest";

import {
  BEFORE_SEND_CHAIN_VERSION,
  BEFORE_SEND_GATES,
} from "@/lib/agent-engine/guardrails/before-send";

/**
 * A trava de forma da cadeia `before_send` — o guarda que o cabeçalho do próprio
 * módulo já descrevia como existente.
 *
 * Ele afirma: *"mudar a ordem sem bumpar a versão quebra o CI — deixá-la mutável
 * em disco seria um footgun"*. **Não quebrava.** Medido em 2026-07-28:
 * `grep -rl "BEFORE_SEND_CHAIN_VERSION" --include="*.ts" .` devolvia apenas o
 * arquivo de definição. Nem a constante nem `BEFORE_SEND_GATES` eram referenciadas
 * por teste nenhum — a ordem que o cabeçalho chama de "invariante de segurança
 * (regra dura nº 2)" não era verificada por nada.
 *
 * Comentário é afirmação de terceiro, não evidência. Este arquivo é a frase virando
 * mecanismo.
 *
 * ⚠️ Ao MUDAR a cadeia de propósito (acrescentar gate, reordenar), este teste deve
 * vermelhar primeiro — é o sinal de que a mudança foi vista, não presumida. Atualize
 * `ORDEM_ESPERADA` e a versão **no mesmo commit** da mudança, nunca antes.
 */
const ORDEM_ESPERADA = [
  "stop",
  "lgpd",
  "pacing",
  "messaging_window",
  "teto_de_respostas",
  "limite_da_rede",
  "interlocutor_automatico",
  "spinning",
  "promise",
  "concessao_sem_lastro",
  "semantic_promise",
  "factual_claim",
  "case_promise",
  "internal_vocabulary",
  "clinical_claim",
  "commercial_restriction",
  "agenda_stall",
  "horario_da_agenda",
  "registro_sem_efeito",
  "disclosure",
] as const;

describe("forma da cadeia before_send", () => {
  it("a ordem é exatamente esta — mudá-la é mudar comportamento de segurança", () => {
    expect(BEFORE_SEND_GATES.map((g) => g.name)).toEqual([...ORDEM_ESPERADA]);
  });

  it("stop é SEMPRE o primeiro — opt-out não se avalia depois de gastar janela", () => {
    // Regra dura nº 2 do módulo. Um stop avaliado em terceiro lugar deixaria
    // gates anteriores consumirem cap/janela de um contato que pediu para sair.
    expect(BEFORE_SEND_GATES[0]!.name).toBe("stop");
  });

  it("os dois gates de 'posso falar agora?' ficam lado a lado", () => {
    // pacing (auto-restrição: o canal me BANE) e messaging_window
    // (hetero-restrição: a plataforma me PROÍBE) são irmãos com física
    // invertida. Separá-los na cadeia esconderia o parentesco de quem lê.
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(nomes.indexOf("messaging_window")).toBe(nomes.indexOf("pacing") + 1);
  });

  it("o teto de respostas por conversa roda depois da janela e antes do spinning (#4590)", () => {
    // A janela da plataforma decide se o envio é permitido; o teto por conversa
    // conta quantas respostas ESTE atendimento já teve; o spinning julga a cópia
    // contra o histórico do NÚMERO. Nesta ordem, o gate mais barato (um count por
    // conversa, já lido sob o lock) barra antes do que carrega a janela de cópias.
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(nomes.indexOf("teto_de_respostas")).toBe(nomes.indexOf("messaging_window") + 1);
    expect(nomes.indexOf("teto_de_respostas")).toBeLessThan(nomes.indexOf("spinning"));
  });

  it("o limite que a rede impõe roda logo depois do teto de respostas e antes do spinning (A21)", () => {
    // Hetero-restrição da plataforma (TikTok: 48 h, 10 mensagens, 2 para a equipe): é
    // uma contagem barata, lida sob o lock, e barra antes do gate que carrega a
    // janela de cópias do número.
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(nomes.indexOf("limite_da_rede")).toBe(nomes.indexOf("teto_de_respostas") + 1);
    expect(nomes.indexOf("limite_da_rede")).toBeLessThan(nomes.indexOf("spinning"));
  });

  it("o interlocutor automático roda depois do limite da rede e antes do spinning (#4590 item 2)", () => {
    // O limite da rede é uma contagem barata sob o lock; este gate lê o CONTEÚDO
    // recebido — amostra mais cara. Nesta ordem o barato barra primeiro, e o
    // spinning, que é do NÚMERO, não se confunde com nenhum dos dois.
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(nomes.indexOf("interlocutor_automatico")).toBe(nomes.indexOf("limite_da_rede") + 1);
    expect(nomes.indexOf("interlocutor_automatico")).toBeLessThan(nomes.indexOf("spinning"));
  });

  it("lgpd vem antes de qualquer gate que gaste recurso", () => {
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(nomes.indexOf("lgpd")).toBeLessThan(nomes.indexOf("pacing"));
  });

  it("a versão acompanha a lista: mudou a cadeia, bumpa a versão", () => {
    // O par (tamanho, versão) é o que amarra os dois. Acrescentar um gate sem
    // bumpar deixa o trace de auditoria mentindo sobre qual cadeia rodou — e o
    // trace é justamente a prova que as Fases 0–2 usam para dizer "não regrediu".
    expect(BEFORE_SEND_GATES).toHaveLength(20);
    expect(BEFORE_SEND_CHAIN_VERSION).toBe(16);
  });

  it("internal_vocabulary roda ANTES do disclosure — inspeciona o texto do modelo, não o emendado", () => {
    // O disclosureGate pode EMENDAR o corpo (`amendBody`, modo inject). Se o gate de
    // vocabulário rodasse depois, ele julgaria um texto que o runtime costurou com o
    // template do tenant — e devolveria ao modelo a culpa por uma frase que não é dele.
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(nomes.indexOf("internal_vocabulary")).toBeLessThan(nomes.indexOf("disclosure"));
    expect(nomes.indexOf("internal_vocabulary")).toBe(nomes.indexOf("case_promise") + 1);
  });

  it("agenda_stall roda ANTES do disclosure e DEPOIS do internal_vocabulary — mesma razão: texto do modelo, não o emendado", () => {
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(nomes.indexOf("agenda_stall")).toBeLessThan(nomes.indexOf("disclosure"));
    expect(nomes.indexOf("agenda_stall")).toBeGreaterThan(nomes.indexOf("internal_vocabulary"));
  });

  it("clinical_claim fica entre internal_vocabulary e agenda_stall — texto do modelo, antes de qualquer emenda", () => {
    // Mesma razão dos dois vizinhos: o disclosure pode emendar o corpo, e a afirmação
    // clínica que se quer barrar é a que o MODELO escreveu.
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(nomes.indexOf("clinical_claim")).toBe(nomes.indexOf("internal_vocabulary") + 1);
    expect(nomes.indexOf("commercial_restriction")).toBe(nomes.indexOf("clinical_claim") + 1);
    expect(nomes.indexOf("agenda_stall")).toBe(nomes.indexOf("commercial_restriction") + 1);
  });

  it("nenhum gate repetido — nome duplicado quebraria a leitura do trace", () => {
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(new Set(nomes).size).toBe(nomes.length);
  });

  it("registro_sem_efeito fica entre agenda_stall e o disclosure — texto do modelo, nunca o emendado", () => {
    // #3333. A mesma razão da agenda: o disclosure pode EMENDAR o corpo, e a afirmação que
    // este gate julga ("já registrei seu interesse") é a que o MODELO escreveu.
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(nomes.indexOf("registro_sem_efeito")).toBeGreaterThan(nomes.indexOf("agenda_stall"));
    expect(nomes.indexOf("registro_sem_efeito")).toBeLessThan(nomes.indexOf("disclosure"));
  });

  it("concessao_sem_lastro fica logo depois de promise e antes de semantic_promise", () => {
    // O primeiro erro de ensino sobre um valor que só o cliente trouxe tem de ser este:
    // o do semântico ensina só a mudar a forma da frase, e o valor continuaria nela.
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(nomes.indexOf("concessao_sem_lastro")).toBe(nomes.indexOf("promise") + 1);
    expect(nomes.indexOf("semantic_promise")).toBe(nomes.indexOf("concessao_sem_lastro") + 1);
  });

  it("horario_da_agenda fica logo depois de agenda_stall — a família da agenda junta, antes do disclosure", () => {
    // #3596. Confere o dia+horário que o MODELO escreveu contra o que a agenda devolveu;
    // depois de o disclosure emendar o corpo, o texto julgado já não seria só dele.
    const nomes = BEFORE_SEND_GATES.map((g) => g.name);
    expect(nomes.indexOf("horario_da_agenda")).toBe(nomes.indexOf("agenda_stall") + 1);
    expect(nomes.indexOf("horario_da_agenda")).toBeLessThan(nomes.indexOf("disclosure"));
  });
});
