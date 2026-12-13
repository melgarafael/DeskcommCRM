/**
 * A CONFIGURAÇÃO DO PAINEL COMERCIAL — `organizations.settings.painel_comercial`.
 *
 * Uma chave só no `settings`, com a mesma régua das outras capacidades
 * (`lib/organizacao/capacidades.ts`): `enabled` liga o painel; o resto é a
 * configuração dele (campanhas do discador, papel mínimo, filas da roleta).
 *
 * Sem tabela nova de propósito (v1a): a configuração é pequena (filas ≤ 10,
 * membros ≤ 20 por fila) e sempre lida e escrita JUNTA. A gravação é atômica
 * no banco (`jsonb_set` só nesta chave, sob trava por organização), para que um
 * salvamento simultâneo de outra tela não apague a chave e este salvamento não
 * apague as outras (`lib/painel-comercial/config-servidor.ts`).
 *
 * Puro: sem banco, sem env. Nunca lança na LEITURA — `settings` malformado vira
 * a configuração padrão (o painel abre vazio em vez de quebrar).
 */
import { z } from "zod";

import type { Role } from "@/lib/auth/types";

/** A chave em `organizations.settings`. */
export const CHAVE_DO_PAINEL = "painel_comercial";

/**
 * Os padrões são VAZIOS: campanhas do discador, listas de repescagem e de
 * teste são de cada organização e entram pela tela de configuração (ou pela
 * configuração gravada ao ligar o painel), nunca pelo código.
 */

/**
 * Peso da roleta. O campo existe (a regra já divide por ele), mas fica TRAVADO
 * em 1 até a liberação: o servidor grava 1 seja o que for que chegar.
 * shortcut: peso fixo; quando liberarem, trocar para `true` e a tela habilita o campo.
 */
export const PESO_LIBERADO = false;


export const PAPEIS_DO_PAINEL = ["agent", "manager", "admin"] as const satisfies readonly Role[];
export type PapelDoPainel = (typeof PAPEIS_DO_PAINEL)[number];

const instante = z.iso.datetime({ offset: true });

/**
 * Uma PESSOA DA FILA. Os corretores não são usuários do Manhattan (decisão de
 * 12/12): a pessoa existe só aqui, com o nome e o id dela no CV. Atribuir não
 * troca o dono do lead — grava o corretor nos campos do lead
 * (`custom_fields.corretor_nome` / `corretor_cv_id`).
 */
export const membroSchema = z.object({
  /** Id interno, estável (a tela gera). É ele que o log da roleta guarda. */
  id: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[A-Za-z0-9_-]+$/),
  nome: z.string().trim().min(1).max(80),
  cv_corretor_id: z.number().int().positive().nullable().default(null),
  ordem: z.number().int().min(0).max(999),
  ativo: z.boolean().default(true),
  ausente_ate: instante.nullable().default(null),
  peso: z.number().int().min(1).max(10).default(1),
  /**
   * Quando a pessoa voltou de uma ausência encerrada à mão (o gestor apagou o
   * "ausente até" antes da data). Gravado pelo SERVIDOR, nunca pela tela: é o
   * marco do retorno que iguala o placar dela ao menor da fila
   * (`lib/painel-comercial/roleta.ts`).
   */
  voltou_em: instante.nullable().default(null),
});
export type MembroDaFila = z.infer<typeof membroSchema>;

export const filaSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9_-]+$/),
  nome: z.string().trim().min(1).max(60),
  empreendimentos: z.array(z.object({ pipeline_id: z.guid() })).max(20).default([]),
  /** Os leads com a etiqueta `safira-base-antiga` contam nesta fila (ver `empreendimento.ts`). */
  incluir_tag_safira: z.boolean().default(false),
  membros: z.array(membroSchema).max(20).default([]),
  /** Início do ciclo da roleta. `null` = desde sempre. "Zerar ciclo" só move este marco. */
  ciclo_desde: instante.nullable().default(null),
});
export type FilaDaRoleta = z.infer<typeof filaSchema>;

export const configSchema = z.object({
  campanhas_3c: z
    .array(z.number().int().positive())
    .max(50)
    .default([]),
  papel_minimo: z.enum(PAPEIS_DO_PAINEL).default("manager"),
  filas: z.array(filaSchema).max(10).default([]),
  /**
   * Como separar a ORIGEM do lead (`crm_leads.source`, comparado sem caixa;
   * vale igual ou começo). Repescagem = importação de base; teste = fica fora
   * de tudo. O resto é tráfego/mídia. Lead com a etiqueta da base antiga da
   * Safira é sempre repescagem.
   */
  origem: z
    .object({
      repescagem: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
      teste: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
    })
    .prefault({}),
  /** Os nomes das etapas de visita (comparados sem caixa e sem acento), em qualquer funil. */
  etapas: z
    .object({
      visita_agendada: z.array(z.string().trim().min(1).max(80)).max(10).default(["Visita Agendada"]),
      visita_realizada: z.array(z.string().trim().min(1).max(80)).max(10).default(["Visita Realizada"]),
    })
    .prefault({}),
  /** Régua e onda do disparo saem do NOME da campanha: `<prefixo><valor>` (ex.: "regua-reativacao · onda-1"). */
  disparos: z
    .object({
      prefixo_regua: z.string().trim().min(1).max(30).default("regua-"),
      prefixo_onda: z.string().trim().min(1).max(30).default("onda-"),
    })
    .prefault({}),
});
export type ConfigDoPainel = z.infer<typeof configSchema>;

export function configPadrao(): ConfigDoPainel {
  return configSchema.parse({});
}

function objeto(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** `organizations.settings` → a configuração do painel. Nunca lança. */
export function configDoSettings(settings: unknown): ConfigDoPainel {
  const bruto = objeto(objeto(settings)?.[CHAVE_DO_PAINEL]) ?? {};
  const { enabled: _ligado, ...resto } = bruto;
  const lido = configSchema.safeParse(resto);
  return lido.success ? lido.data : configPadrao();
}

/** O que a configuração pode ter de errado ANTES de ir ao banco (conferência pura). */
export type ProblemaDaConfig =
  | { codigo: "fila_repetida"; fila_id: string }
  | { codigo: "membro_repetido"; fila_id: string; membro_id: string }
  | { codigo: "funil_em_duas_filas"; pipeline_id: string }
  | { codigo: "safira_em_duas_filas" };

/**
 * As regras que o schema sozinho não expressa. Um funil em duas filas tornaria
 * "qual fila atende este lead?" ambíguo, e a roleta escolheria por acaso.
 */
export function problemasDaConfig(config: ConfigDoPainel): ProblemaDaConfig[] {
  const problemas: ProblemaDaConfig[] = [];
  const filas = new Set<string>();
  const funis = new Set<string>();
  let comSafira = 0;
  for (const fila of config.filas) {
    if (filas.has(fila.id)) problemas.push({ codigo: "fila_repetida", fila_id: fila.id });
    filas.add(fila.id);
    const membros = new Set<string>();
    for (const m of fila.membros) {
      if (membros.has(m.id)) {
        problemas.push({ codigo: "membro_repetido", fila_id: fila.id, membro_id: m.id });
      }
      membros.add(m.id);
    }
    for (const e of fila.empreendimentos) {
      if (funis.has(e.pipeline_id)) problemas.push({ codigo: "funil_em_duas_filas", pipeline_id: e.pipeline_id });
      funis.add(e.pipeline_id);
    }
    if (fila.incluir_tag_safira) comSafira += 1;
  }
  if (comSafira > 1) problemas.push({ codigo: "safira_em_duas_filas" });
  return problemas;
}

function maisRecente(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return new Date(a).getTime() >= new Date(b).getTime() ? a : b;
}

/**
 * A configuração que vai ao banco, a partir da que a tela mandou e da que está
 * gravada. Três coisas são do SERVIDOR e não da tela:
 *
 *  - `peso` volta a 1 enquanto `PESO_LIBERADO` for falso;
 *  - `ciclo_desde` é preservado da gravada (só "Zerar ciclo" o move; uma fila
 *    nova nasce com o ciclo começando agora);
 *  - `voltou_em` é carimbado quando a tela encerra uma ausência que ainda
 *    estava valendo (apagou ou antecipou o "ausente até"), e preservado no resto.
 */
export function configParaGravar(
  enviada: ConfigDoPainel,
  gravada: ConfigDoPainel,
  agora: Date,
): ConfigDoPainel {
  const agoraIso = agora.toISOString();
  return {
    ...enviada,
    filas: enviada.filas.map((fila) => {
      const antes = gravada.filas.find((f) => f.id === fila.id);
      return {
        ...fila,
        ciclo_desde: antes ? antes.ciclo_desde : agoraIso,
        membros: fila.membros.map((m) => {
          const anterior = antes?.membros.find((a) => a.id === m.id);
          // Pessoa nova numa fila que já roda entra IGUALADA ao menor placar
          // (o mesmo marco do retorno de ausência), e não com zero contra
          // colegas que já receberam: senão levaria os próximos leads em sequência.
          if (antes && !anterior) return { ...m, peso: PESO_LIBERADO ? m.peso : 1, voltou_em: agoraIso };
          const estavaAusente =
            anterior?.ausente_ate != null && new Date(anterior.ausente_ate).getTime() > agora.getTime();
          const continuaAusente =
            m.ausente_ate != null && new Date(m.ausente_ate).getTime() > agora.getTime();
          // Ausência que já tinha vencido sozinha: o retorno foi no "ausente
          // até" antigo. Se a tela apagar a data, o marco não pode sumir junto.
          const retornoVencido =
            anterior?.ausente_ate != null && !estavaAusente ? anterior.ausente_ate : null;
          const voltouEm = estavaAusente && !continuaAusente
            ? agoraIso
            : maisRecente(anterior?.voltou_em ?? null, m.ausente_ate === anterior?.ausente_ate ? null : retornoVencido);
          return {
            ...m,
            peso: PESO_LIBERADO ? m.peso : 1,
            voltou_em: voltouEm,
          };
        }),
      };
    }),
  };
}
