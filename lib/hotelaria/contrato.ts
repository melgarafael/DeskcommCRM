/**
 * O CONTRATO de uma reserva no módulo Hotelaria: a forma única em que toda
 * entrada (webhook com tradutor, API REST, adaptador de PMS) precisa chegar
 * antes de tocar no banco. Puro: sem banco, sem relógio, sem rede.
 *
 * Desenho: docs/superpowers/specs/2026-12-03-hotelaria-design.md ("O contrato").
 * Plano: T2 de docs/superpowers/plans/2026-12-03-hotelaria.md.
 *
 * ─── Por que o erro nunca repete o valor recebido ───────────────────────────
 * O motivo de cada erro vai para a resposta 422 E para
 * `hotelaria_recebimentos.erro`, que a sessão lê e a anonimização não apaga.
 * Um "valor 'Maria' inválido" ali seria o dado de um hóspede guardado fora do
 * alcance da LGPD. Então o motivo diz o CAMPO e a REGRA, nunca o valor — e as
 * mensagens padrão do Zod (que trazem o valor recebido) não saem daqui.
 */
import { z } from "zod";

export const STATUS_CANONICOS = [
  "pendente",
  "confirmada",
  "hospedada",
  "finalizada",
  "cancelada",
  "nao_compareceu",
] as const;
export type StatusCanonico = (typeof STATUS_CANONICOS)[number];

export const CAMPOS_CANONICOS = [
  "id_externo",
  "status",
  "chegada",
  "saida",
  "hospede.nome",
  "hospede.telefone",
  "hospede.email",
  "quarto",
  "tipo_de_quarto",
  "adultos",
  "criancas",
  "valor_total_cents",
  "valor_em_aberto_cents",
  "moeda",
  "canal",
  "observacoes",
  "atualizado_em",
] as const;
export type CampoCanonico = (typeof CAMPOS_CANONICOS)[number];

/** Um erro de um campo de uma reserva da entrega. `indice` é a posição na lista (0 sem lista). */
export interface ErroDeCampo {
  indice: number;
  campo: string;
  motivo: string;
}
/** Um campo descartado sem recusar a reserva (telefone ou e-mail sujo — decisão L5). */
export type AvisoDeCampo = ErroDeCampo;

const DATA = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `AAAA-MM-DD` que existe no calendário (31/02 não existe). */
export function dataExiste(ano: number, mes: number, dia: number): boolean {
  if (mes < 1 || mes > 12 || dia < 1) return false;
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

const dataSchema = z.string().superRefine((valor, ctx) => {
  const m = DATA.exec(valor);
  if (!m) {
    ctx.addIssue({ code: "custom", message: "data em formato inválido (esperado AAAA-MM-DD)" });
  } else if (!dataExiste(Number(m[1]), Number(m[2]), Number(m[3]))) {
    ctx.addIssue({ code: "custom", message: "data inexistente" });
  }
});

const texto = (max: number) => z.string().trim().min(1).max(max);
const inteiroPequeno = z.number().int().min(0).max(999);
const centavos = z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);

export const E164 = /^\+\d{8,15}$/;
export const MOEDA = /^[A-Z]{3}$/;

export const reservaCanonicaSchema = z
  .object({
    id_externo: texto(200),
    status: z.enum(STATUS_CANONICOS),
    chegada: dataSchema,
    saida: dataSchema,
    hospede: z.object({
      nome: texto(200),
      telefone: z.string().regex(E164).optional(),
      email: z.email().max(320).optional(),
    }),
    quarto: texto(200).optional(),
    tipo_de_quarto: texto(200).optional(),
    adultos: inteiroPequeno.optional(),
    criancas: inteiroPequeno.optional(),
    valor_total_cents: centavos.min(0).optional(),
    // Pode ser negativo: crédito do hóspede, comum em PMS (decisão L9).
    valor_em_aberto_cents: centavos.optional(),
    moeda: z.string().regex(MOEDA).optional(),
    canal: texto(200).optional(),
    observacoes: texto(5000).optional(),
    atualizado_em: z.iso.datetime({ offset: true }).optional(),
  })
  .superRefine((r, ctx) => {
    // Só compara quando as duas datas já passaram no formato (o erro delas sai antes).
    if (DATA.test(r.chegada) && DATA.test(r.saida) && r.saida < r.chegada) {
      ctx.addIssue({ code: "custom", path: ["saida"], message: "a saída é antes da chegada" });
    }
  });

export type ReservaCanonica = z.infer<typeof reservaCanonicaSchema>;

/** O que cada campo exige, dito sem repetir o valor recebido. */
const REGRA_DO_CAMPO: Record<string, string> = {
  id_externo: "deve ter de 1 a 200 caracteres",
  status: "valor sem correspondência — mapeie na aba Tradutor",
  chegada: "data em formato inválido (esperado AAAA-MM-DD)",
  saida: "data em formato inválido (esperado AAAA-MM-DD)",
  hospede: "deve ser um objeto com o nome do hóspede",
  "hospede.nome": "deve ter de 1 a 200 caracteres",
  "hospede.telefone": "telefone fora do padrão internacional (ex.: +5511987654321)",
  "hospede.email": "e-mail inválido",
  quarto: "deve ser texto de até 200 caracteres",
  tipo_de_quarto: "deve ser texto de até 200 caracteres",
  canal: "deve ser texto de até 200 caracteres",
  observacoes: "deve ser texto de até 5000 caracteres",
  adultos: "deve ser um número inteiro de 0 a 999",
  criancas: "deve ser um número inteiro de 0 a 999",
  valor_total_cents: "deve ser um valor inteiro em centavos, sem sinal negativo",
  valor_em_aberto_cents: "deve ser um valor inteiro em centavos",
  moeda: "deve ser a moeda em três letras maiúsculas (ex.: BRL)",
  atualizado_em: "deve ser data e hora ISO-8601 com fuso (ex.: 2026-12-01T10:00:00-03:00)",
};

function valorNoCaminho(raiz: unknown, caminho: readonly PropertyKey[]): unknown {
  let atual = raiz;
  for (const chave of caminho) {
    if (atual === null || typeof atual !== "object") return undefined;
    if (!Object.hasOwn(atual, chave)) return undefined;
    atual = (atual as Record<PropertyKey, unknown>)[chave];
  }
  return atual;
}

/**
 * Tira da entrada o que o PMS manda como "nada": `null`, `""` e texto só de
 * espaços. O contrato trata os três como campo ausente — é o que o PMS quis dizer.
 */
export function semVazios(valor: unknown, profundidade = 0): unknown {
  if (profundidade > 32) return undefined;
  if (Array.isArray(valor)) return valor.map((v) => semVazios(v, profundidade + 1));
  if (valor === null || typeof valor !== "object") return valor;
  const saida: Record<string, unknown> = {};
  for (const [chave, v] of Object.entries(valor as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (typeof v === "string" && v.trim() === "") continue;
    saida[chave] = semVazios(v, profundidade + 1);
  }
  return saida;
}

/**
 * Valida uma reserva contra o contrato. Nunca lança. O erro diz o campo e a
 * regra, um por campo, sem repetir o valor recebido.
 */
export function validarReserva(
  bruta: unknown,
  indice = 0,
): { ok: true; reserva: ReservaCanonica } | { ok: false; erros: ErroDeCampo[] } {
  const limpa = semVazios(bruta);
  if (limpa === null || typeof limpa !== "object" || Array.isArray(limpa)) {
    return { ok: false, erros: [{ indice, campo: "reserva", motivo: "a reserva deve ser um objeto" }] };
  }
  const r = reservaCanonicaSchema.safeParse(limpa);
  if (r.success) return { ok: true, reserva: r.data };

  const erros: ErroDeCampo[] = [];
  const vistos = new Set<string>();
  for (const issue of r.error.issues) {
    const caminho = issue.path.map(String);
    // `hospede` ausente: o que falta, para quem configura, é o nome.
    const ausente = valorNoCaminho(limpa, issue.path) === undefined;
    const campo = caminho.join(".") === "hospede" && ausente ? "hospede.nome" : caminho.join(".") || "reserva";
    if (vistos.has(campo)) continue;
    vistos.add(campo);
    const motivo =
      ausente
        ? "obrigatório"
        : issue.code === "custom"
          ? issue.message // as mensagens próprias deste arquivo, sem valor
          : (REGRA_DO_CAMPO[campo] ?? "valor inválido");
    erros.push({ indice, campo, motivo });
  }
  return { ok: false, erros };
}
