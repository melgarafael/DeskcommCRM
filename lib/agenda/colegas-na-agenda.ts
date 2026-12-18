/**
 * QUEM MEXE NA AGENDA DOS COLEGAS — a régua da opção (#978), com a terceira
 * posição da #5304: liberada só para os SETORES escolhidos.
 *
 * ─── As três posições, e o que cada uma quer dizer ─────────────────────────
 *
 *   todos    — o padrão e o comportamento de sempre. Qualquer Atendente vê,
 *              marca, remarca e cancela o compromisso de qualquer colega.
 *   ninguem  — cada Atendente mexe só no compromisso de que é dono; Gerente e
 *              Administrador seguem mexendo em tudo.
 *   setores  — quem está num dos setores escolhidos (Equipe → Atendimento) mexe
 *              na agenda de todos; quem está fora fica como em `ninguem`.
 *
 * As duas primeiras são as posições de sempre, gravadas como BOOLEANO em
 * `organizations.settings.colegas_podem_mexer_na_agenda` (ausente = `todos`,
 * `false` = `ninguem`). A terceira é um objeto:
 * `{"modo":"setores","setores":["<uuid>", ...]}`. A leitura aceita as duas
 * formas, e é por isso que quem já instalou não vê mudança nenhuma: o booleano
 * continua valendo, byte a byte.
 *
 * ⚠️ A RÉGUA DO BANCO É A MESMA, E É ELA QUE MANDA. Aqui não há I/O: quem lê o
 * jsonb é `fn_regra_dos_colegas_na_agenda`, e quem decide, no servidor, é
 * `fn_colegas_podem_mexer_na_agenda` — a função que as policies de
 * `calendar_appointments` e `crm_tasks` e os núcleos já consultam (migration
 * 9650). Esta cópia existe para a ROTA responder a mesma coisa ANTES de tentar
 * gravar (a frase em português é dela) e para a tela mostrar o modo escolhido.
 * Se as duas divergirem, quem manda é o banco: a rota recusa a mais, nunca a
 * menos.
 *
 * ⚠️ CADA PESSOA TEM UM SETOR SÓ. A PK de `attendant_sector_members` é
 * `(organization_id, user_id)` — não existe "estar em dois setores". Por isso a
 * comparação é de UM id, e quem não tem setor nenhum fica de fora.
 *
 * ⚠️ A OPÇÃO GOVERNA AGENDA **E TAREFAS**, como sempre governou (as policies das
 * duas tabelas leem a mesma função). O modo por setor vale para as duas, e
 * separá-las é decisão de produto maior — declarada em aberto no fio da #5304.
 */

/** As três posições da opção. */
export type ModoDosColegasNaAgenda = "todos" | "ninguem" | "setores";

/** A regra já normalizada — o que a tela e a rota consomem. */
export type RegraDosColegasNaAgenda = {
  modo: ModoDosColegasNaAgenda;
  /** Vazio fora do modo `setores`. Ordenado e sem repetidos. */
  setores: readonly string[];
};

/** A posição de sempre, e o que qualquer coisa que não se entenda vale. */
const TODOS: RegraDosColegasNaAgenda = { modo: "todos", setores: [] };

function objeto(valor: unknown): Record<string, unknown> | undefined {
  return valor && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : undefined;
}

/** Os ids de setor de um jsonb, sem repetidos e sem lixo. */
function setoresDoJson(valor: unknown): string[] {
  if (!Array.isArray(valor)) return [];
  const ids = valor.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  return [...new Set(ids.map((x) => x.trim()))].sort();
}

/**
 * A regra a partir do VALOR da chave `colegas_podem_mexer_na_agenda` (ou da
 * resposta de `fn_regra_dos_colegas_na_agenda`, que tem a mesma forma).
 *
 * Nunca lança: jsonb torto não pode derrubar Configurações nem a rota. O que não
 * se entende vale `todos` — o padrão, e a mesma escolha do banco ("só o `false`
 * explícito desliga"), para que uma instalação antiga continue se comportando
 * como sempre se comportou.
 */
export function regraDosColegasNaAgenda(valor: unknown): RegraDosColegasNaAgenda {
  if (valor === false) return { modo: "ninguem", setores: [] };
  if (typeof valor === "boolean") return TODOS;
  const o = objeto(valor);
  if (!o) return TODOS;
  const modo = o.modo;
  if (modo === "ninguem") return { modo: "ninguem", setores: [] };
  if (modo === "setores") return { modo: "setores", setores: setoresDoJson(o.setores) };
  if (modo === "todos") return TODOS;
  return TODOS;
}

/**
 * A mesma leitura, a partir do `settings` inteiro da organização.
 *
 * Ausente = `todos`: é a régua de `colegasPodemMexerNaAgendaLigado`
 * (`lib/schemas/settings.ts`), e a tela precisa das duas concordando.
 */
export function regraDaOrganizacao(settings: unknown): RegraDosColegasNaAgenda {
  const raiz = objeto(settings);
  return regraDosColegasNaAgenda(raiz?.colegas_podem_mexer_na_agenda);
}

/**
 * O setor de quem pede, quando a resposta vem do banco
 * (`fn_regra_dos_colegas_na_agenda` devolve `setor`). `null` = sem setor, e sem
 * setor ninguém entra no modo `setores`.
 */
export function setorDoAtorNaRegra(valor: unknown): string | null {
  const setor = objeto(valor)?.setor;
  return typeof setor === "string" && setor.trim().length > 0 ? setor.trim() : null;
}

/**
 * A DECISÃO, sem I/O: esta pessoa, com este setor, mexe na agenda dos colegas?
 *
 * `setorDoAtor` só importa no modo `setores`; nos outros dois ele é ignorado de
 * propósito (quem não tem setor continua com o comportamento de sempre em
 * `todos`, e continua recusado em `ninguem`).
 */
export function liberaAgendaDosColegas(
  regra: RegraDosColegasNaAgenda,
  setorDoAtor: string | null,
): boolean {
  if (regra.modo === "todos") return true;
  if (regra.modo === "ninguem") return false;
  if (!setorDoAtor) return false;
  return regra.setores.includes(setorDoAtor);
}
