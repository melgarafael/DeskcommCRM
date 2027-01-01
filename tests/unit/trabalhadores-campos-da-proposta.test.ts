import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { NODE_VISUALS } from "@/app/app/ai/followups/[id]/_components/nodes/nodeVisuals";
import { CAMPO, VALOR_DO_CAMPO } from "@/components/trabalhadores/rotulos";
import { NADA_MESMO, VAZIO, completar, completarItem, completarPasso } from "@/components/trabalhadores/vazios";
import { camposDoTipo } from "@/lib/agenda/tipos-de-agendamento";
import { versionCreateSchema } from "@/lib/ai/agents/validation";
import { triggerConfigSchema } from "@/lib/followup/api-schemas";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import { OPERACOES } from "@/lib/trabalhadores/contratos";
import { operacaoDe } from "@/lib/trabalhadores/operacoes";
import type { ItemDaProposta } from "@/lib/trabalhadores/respostas";

/** Tudo o que um esquema aceita: o nome de cada campo e cada valor de lista fechada, com o campo onde ele mora. */
function percorrer(raiz: z.ZodType) {
  const campos = new Set<string>();
  const valores = new Set<string>();
  const vistos = new Set<string>();
  /** Campos que aceitam vir sem valor, com `null` ou com a lista vazia. */
  const vazios = new Set<string>();
  const andar = (esquema: unknown, campo: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a definição interna do zod não tem tipo comum
    const def = (esquema as any)?._zod?.def;
    if (!def) return;
    switch (def.type) {
      case "object":
        for (const [nome, filho] of Object.entries(def.shape as Record<string, unknown>)) {
          if (nome === "grafo") continue; // Percorrido à parte: é desenhado por passos.
          campos.add(nome);
          andar(filho, nome);
        }
        return;
      case "enum":
      case "literal":
        for (const v of def.type === "enum" ? Object.values(def.entries) : def.values)
          if (typeof v === "string") valores.add(`${campo}: ${v}`);
        return;
      case "array":
        if ((esquema as z.ZodType).safeParse([]).success) vazios.add(campo);
        return andar(def.element, campo);
      case "union":
        return def.options.forEach((o: unknown) => andar(o, campo));
      case "intersection":
        return [def.left, def.right].forEach((o) => andar(o, campo));
      case "tuple":
        return def.items.forEach((o: unknown) => andar(o, campo));
      case "record":
        return andar(def.valueType, campo);
      case "pipe":
        return [def.in, def.out].forEach((o) => andar(o, campo));
      case "optional":
      case "nullable":
        vazios.add(campo);
        return andar(def.innerType, campo);
      case "default":
      case "prefault":
      case "nonoptional":
      case "readonly":
      case "catch":
        return andar(def.innerType, campo);
      default:
        // Um tipo novo do zod não pode passar em silêncio com campos dentro.
        vistos.add(def.type);
    }
  };
  andar(raiz, "");
  return { campos: [...campos], valores: [...valores], folhas: [...vistos], vazios: [...vazios].filter(Boolean) };
}

const FOLHAS = ["string", "number", "int", "boolean", "null", "undefined", "unknown", "any", "date", "transform", "custom", "never"];
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- idem
const passos = (flowGraphSchema as any).shape.nodes._zod.def.element.options.map((o: any) => o.shape) as Array<{
  type: z.ZodLiteral<keyof typeof NODE_VISUALS>;
  config: z.ZodType;
}>;
const esquemas: Array<[string, z.ZodType]> = [
  ...OPERACOES.map((o): [string, z.ZodType] => [o, operacaoDe(o)!.conteudo as z.ZodType]),
  ["quem entra no retorno", triggerConfigSchema as z.ZodType],
  ["versão do agente", versionCreateSchema as z.ZodType],
  ["ajustes do retorno", flowGraphSchema.shape.settings as z.ZodType],
  ...passos.map((p): [string, z.ZodType] => [`passo ${p.type.value}`, p.config]),
];
/** Só existe dentro do passo, para ligar um ao outro: a tela mostra a ligação, não o código dela. */
const FORA_DA_TELA = ["id"];

const semEspanhol = (frase: string) => !(DICIONARIO as Record<string, { es?: string }>)[frase]?.es;

describe("tudo o que uma proposta pode trazer tem nome na tela", () => {
  it.each(esquemas)("%s", (_, esquema) => {
    const { campos, valores, folhas } = percorrer(esquema);
    const semTexto = valores.filter((par) => {
      const [campo, valor] = par.split(": ") as [string, string];
      return !Object.hasOwn(VALOR_DO_CAMPO[campo] ?? {}, valor);
    });
    const semNome = campos.filter((c) => !FORA_DA_TELA.includes(c) && !Object.hasOwn(CAMPO, c));
    // Texto corrido, e não lista: a mensagem de falha sai inteira.
    expect([...semNome, ...semTexto].join(" | ")).toBe("");
    expect(folhas.filter((f) => !FOLHAS.includes(f))).toEqual([]);
  });

  it("o percurso alcança o fundo dos esquemas", () => {
    const tudo = esquemas.map(([, e]) => percorrer(e));
    const campos = new Set(tudo.flatMap((x) => x.campos));
    const valores = new Set(tudo.flatMap((x) => x.valores));
    for (const c of ["location_kind", "threshold_minutes", "horario_por_dia", "ao_finalizar", "weekdays"]) expect(campos).toContain(c);
    for (const v of ["location_kind: in_person", "voz_quando: sempre", "kind: silence", "tipo: ganho", "op: gte"]) expect(valores).toContain(v);
  });

  it("campo que chega de outra parte do sistema também tem nome", () => {
    expect(CAMPO.canal_id).toBe("Número por onde sai");
  });

  it("nome e valor existem em espanhol", () => {
    const frases = [...Object.values(VAZIO).flatMap((v) => (typeof v === "string" ? [v] : [v.nulo, v.lista])), ...Object.values(CAMPO), ...Object.values(VALOR_DO_CAMPO).flatMap((v) => Object.values(v))];
    frases.push(...passos.map((p) => NODE_VISUALS[p.type.value].defaultLabel));
    expect([...new Set(frases)].filter(semEspanhol)).toEqual([]);
  });
});

/** Só o que chega ao antes e depois de um item. */
const mostrados: Array<[string, z.ZodType]> = [
  ["tipo de agendamento novo", z.object(camposDoTipo)],
  ...esquemas.filter(([nome]) => !(OPERACOES as readonly string[]).includes(nome)),
  ...esquemas.filter(([nome]) => ["agenda.jornada", "negocios.tarefa", "memoria.anotar"].includes(nome)),
];
/** Nome que muda entre o pedido e o item: o item grava o resultado, com outro nome ou sempre preenchido. */
const NAO_CHEGA = ["pessoa_id", "params"];
/** Só valem em roteiro de atendimento, que a proposta de retorno recusa: a tela não diz que há um padrão. */
const SO_EM_ROTEIRO = ["expira_em_horas", "pode_recomecar"];

describe("campo que pode vir vazio diz o que isso faz", () => {
  const preenchidos = new Set(
    [
      ...["silence", "lead_created", "stage_change", "appointment_no_show", "inbound_after_silence"].flatMap((kind) => {
        const g = completar("gatilho", { kind, params: { reentry_pause_minutes: 5 } });
        return [g, g.params as Record<string, never>];
      }),
      ...["trigger_config", "filters", "business_hours", "followup", "settings"].map((c) => completar(c, {})),
      ...passos.map((p) => completarPasso(p.type.value, { save_to: "x" })),
      ...["fixed", "until_lead_date"].map((mode) => completarPasso("wait", { mode })),
      completarItem({ alvo_tipo: "tipo_de_agendamento", acao: "criar", depois: { reminder_enabled: true } }).depois!,
    ].flatMap((o) => Object.entries(o).flatMap(([c, v]) => (v === null ? [] : [c]))),
  );
  it.each(mostrados)("%s", (_, esquema) => {
    const semFrase = percorrer(esquema).vazios.filter(
      (c) => !Object.hasOwn(VAZIO, c) && !preenchidos.has(c) && !NADA_MESMO.includes(c) && !NAO_CHEGA.includes(c) && !SO_EM_ROTEIRO.includes(c) && !FORA_DA_TELA.includes(c),
    );
    expect(semFrase.join(" | ")).toBe("");
  });

  it("o tipo de agendamento novo mostra o padrão que o banco grava", () => {
    const sql = readFileSync("supabase/baseline.sql", "utf8");
    const tabela = sql.slice(sql.indexOf("create table if not exists public.calendar_event_types"));
    const novo = completarItem({ alvo_tipo: "tipo_de_agendamento", acao: "criar", depois: { reminder_enabled: true } }).depois as ItemDaProposta["depois"] & object;
    for (const c of ["buffer_before_minutes", "buffer_after_minutes", "minimum_notice_minutes", "booking_window_days", "reminder_minutes_before"]) {
      expect([c, Number(new RegExp(`\\n\\s+${c} int not null default (\\d+)`).exec(tabela)?.[1])]).toEqual([c, novo[c]]);
    }
    // Todo campo que a criação aceita sem valor aparece.
    const calados = Object.entries(camposDoTipo).filter(([c, e]) => e.safeParse(undefined).success && !Object.hasOwn(novo, c));
    expect(calados.map(([c]) => c)).toEqual([]);
  });
});
