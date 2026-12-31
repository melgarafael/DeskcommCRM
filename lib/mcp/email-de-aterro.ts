/**
 * O E-MAIL QUE O MODELO INVENTA PARA "NÃO SEI" — irmão do `uuid-de-aterro.ts`.
 *
 * ─── O defeito, medido em produção (#6253) ──────────────────────────────────
 *
 * O agente consultou os horários, o cliente escolheu um, e a marcação nunca
 * aconteceu: `crm_book_appointment` foi chamado 10 vezes seguidas, cada uma com
 * `success: true` no audit, e `calendar_appointments` não ganhou linha. O
 * argumento gravado numa prévia:
 *
 *     crm_book_appointment { event_type_slug: "aula-experimental-…",
 *                            guest_email: "paulo@example.com", … }
 *
 * O campo é OPCIONAL. O modelo, em vez de omiti-lo, preencheu com um endereço
 * `@example.com` — o e-mail dele para "não tenho esse dado". A ferramenta
 * recusa `convidado_fora_da_equipe` ANTES de tentar reservar e manda "marque
 * de novo SEM `guest_email`", mas preencher tudo é o comportamento do modelo,
 * não uma escolha: ele volta a preencher, e o laço só termina no fim do turno.
 * A recusa volta como resultado de negócio (`marcado: false`), não como falha —
 * não havia erro em lugar nenhum para investigar.
 *
 * ─── Por que o Zod não pega, e por que isso é bom ───────────────────────────
 *
 * `z.string().email()` valida FORMA, não existência: os domínios que a RFC 2606
 * reserva para documentação e exemplo — `example.com`, `example.org`,
 * `example.net` e os TLDs `.test`, `.example`, `.invalid` — passam como
 * qualquer outro. A consequência é boa para nós: o conjunto do que conta como
 * aterro é FECHADO e barato de reconhecer, e TODO o resto do lixo (`""`,
 * `"sem-arroba"`) já é recusado pelo `safeParse`.
 *
 * `@example.com.br` fica de FORA de propósito: `.br` é um registro real, e um
 * domínio de exemplo sob ele pode ter dono. E um e-mail ALUCINADO com domínio
 * verdadeiro não entra e não deve entrar: nesta fronteira ele é indistinguível
 * de um convite legítimo, e quem o responde é a recusa nomeada lá embaixo
 * (`convidado_fora_da_equipe`), que ensina o modelo. Guarda de borda não
 * decide negócio.
 */

/** Os três domínios de segundo nível e os três TLDs que a RFC 2606 reserva. */
const DOMINIOS_DE_EXEMPLO: readonly string[] = ["example.com", "example.org", "example.net"];
const SUFIXOS_RESERVADOS: readonly string[] = [".test", ".example", ".invalid"];

/**
 * Este e-mail é a forma que um modelo usa para dizer "não sei"?
 *
 * Vazio ou só com espaços também é aterro — o modelo não tinha o dado. Só
 * isso: não responde se o ENDEREÇO existe. Um endereço legítimo de domínio
 * verdadeiro segue caminho normal e recebe a recusa nomeada de quem sabe
 * respondê-la.
 */
export function ehEmailDeAterro(valor: unknown): boolean {
  if (typeof valor !== "string") return false;
  const email = valor.trim().toLowerCase();
  if (email === "") return true;
  const arroba = email.lastIndexOf("@");
  if (arroba === -1) return false;
  const dominio = email.slice(arroba + 1);
  if (dominio === "") return false;
  for (const exemplo of DOMINIOS_DE_EXEMPLO) {
    if (dominio === exemplo || dominio.endsWith(`.${exemplo}`)) return true;
  }
  return SUFIXOS_RESERVADOS.some((sufixo) => dominio.endsWith(sufixo));
}

/** O campo é de e-mail? Perguntado ao schema: aceita um endereço, recusa texto sem arroba. */
function campoEhDeEmail(schema: { safeParse: (v: unknown) => { success: boolean } }): boolean {
  return schema.safeParse("pessoa@dominio.com.br").success && !schema.safeParse("sem-arroba").success;
}

/**
 * Apaga do payload as chaves em que o modelo pôs um e-mail de aterro — e SÓ as
 * que o schema permite estarem ausentes, com a mesma pergunta do irmão do uuid
 * feita ao PRÓPRIO schema. Apaga a CHAVE, não escreve `null`: ausência é o
 * único valor que significa "o modelo não disse", e é o que faz o
 * `input.guest_email !== undefined` da ferramenta cair no caminho certo — o
 * compromisso segue sem convite, em vez de recusar.
 */
export function higienizarEmailsDeAterro(
  shape: Record<string, { safeParse: (v: unknown) => { success: boolean } }>,
  args: Record<string, unknown>,
): { limpos: Record<string, unknown>; descartados: string[] } {
  const limpos: Record<string, unknown> = { ...args };
  const descartados: string[] = [];

  for (const [campo, valor] of Object.entries(args)) {
    if (!ehEmailDeAterro(valor)) continue;
    const schemaDoCampo = shape[campo];
    // Campo que o schema não conhece: o Zod vai recusá-lo de qualquer forma.
    if (schemaDoCampo === undefined) continue;
    // Só campo de E-MAIL. O predicado também diz sim para `""` e para texto
    // livre que cita um `@example.com`; sem esta pergunta, `location_details: ""`
    // ("vazio apaga o que o tipo sugeriu") e `description: ""` do
    // `crm_update_stage` ("vazio limpa") sumiam do payload.
    if (!campoEhDeEmail(schemaDoCampo)) continue;
    // A pergunta que decide, e ela é feita ao SCHEMA: este campo pode faltar?
    if (!schemaDoCampo.safeParse(undefined).success) continue;
    delete limpos[campo];
    descartados.push(campo);
  }

  return { limpos, descartados };
}
