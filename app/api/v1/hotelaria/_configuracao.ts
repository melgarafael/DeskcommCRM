/**
 * O que as rotas de CONFIGURAÇÃO da hotelaria compartilham (T6 de
 * docs/superpowers/plans/2026-12-03-hotelaria.md): a porta (sessão, papel,
 * módulo ligado), os schemas do cadastro e a geração do segredo e do token.
 *
 * ─── Por que só sessão, e não Bearer ────────────────────────────────────────
 * Estas rotas devolvem o segredo do webhook em texto (criação e giro) e a
 * amostra crua do PMS, que pode trazer um hóspede. Quem configura é uma pessoa
 * na tela; a integração (n8n, Make, PMS) usa a entrada do webhook e a API de
 * reservas, que aceitam Bearer. Uma porta a menos para um token vazado.
 *
 * ─── Por que a organização nunca vem do corpo ───────────────────────────────
 * Vem de `requireRole` (sessão + organização ativa). Toda consulta com service
 * role filtra `organization_id`; `id` de hotel de outra empresa é o mesmo 404
 * de um id que não existe.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import type { Role } from "@/lib/auth/types";
import { ADAPTADORES } from "@/lib/hotelaria/adaptadores";
import { hotelariaLigada } from "@/lib/hotelaria/modulo";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { createAdminClient } from "@/lib/supabase/admin";

export interface PortaAberta {
  ok: true;
  requestId: string;
  orgId: string;
  userId: string;
  idioma: Idioma;
  t: (texto: string) => string;
  admin: SupabaseClient;
}

export type Porta = PortaAberta | { ok: false; response: Response };

/**
 * Sessão com o papel mínimo e a hotelaria LIGADA nesta empresa (módulo
 * instalado + `settings.hotelaria.ativa`). Desligada: 404, como se a rota não
 * existisse. A trava do modo suporte (`requireSupportWrite`) fica no próprio
 * handler mutante, ANTES desta porta — a cerca `suporte-cobertura-de-efeitos`
 * a procura lá.
 */
export async function abrirPorta(papel: Role): Promise<Porta> {
  const requestId = randomUUID();
  const authz = await requireRole(papel, { requestId, resource: "hotelaria_propriedades" });
  if (!authz.ok) return { ok: false, response: authz.response };
  const idioma = authz.user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);
  const admin = createAdminClient();
  if (!(await hotelariaLigada(admin, authz.org.orgId))) {
    return { ok: false, response: fail("not_found", t("Hotelaria não está ligada nesta empresa."), 404, { requestId }) };
  }
  return { ok: true, requestId, orgId: authz.org.orgId, userId: authz.user.id, idioma, t, admin };
}

/** Corpo JSON ou `null` (corpo vazio ou quebrado). */
export async function corpoJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

/** Fuso que o `Intl` conhece (o cron da estadia e o painel calculam o dia nele). */
export function fusoValido(fuso: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: fuso });
    return true;
  } catch {
    return false;
  }
}

const horario = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, "Use o formato HH:MM.")
  .nullable();

/** Os dados do hotel que a tela edita (aba Dados). */
const dadosDoHotel = {
  nome: z.string().trim().min(1, "Dê um nome ao hotel.").max(120),
  fuso: z.string().trim().min(1).max(64).refine(fusoValido, "Fuso horário desconhecido."),
  horario_checkin: horario,
  horario_checkout: horario,
  link_de_avaliacao: z
    .string()
    .trim()
    .max(2048)
    .regex(/^https?:\/\//, "O link precisa começar com https://.")
    .nullable(),
  channel_session_id: z.uuid().nullable(),
};

export const criarHotelSchema = z.strictObject({
  nome: dadosDoHotel.nome,
  fuso: dadosDoHotel.fuso.optional(),
  horario_checkin: dadosDoHotel.horario_checkin.optional(),
  horario_checkout: dadosDoHotel.horario_checkout.optional(),
  link_de_avaliacao: dadosDoHotel.link_de_avaliacao.optional(),
  channel_session_id: dadosDoHotel.channel_session_id.optional(),
  adaptador: z
    .string()
    .refine((id) => Object.hasOwn(ADAPTADORES, id), "Adaptador desconhecido.")
    .optional(),
});

export const editarHotelSchema = z
  .strictObject({
    nome: dadosDoHotel.nome.optional(),
    fuso: dadosDoHotel.fuso.optional(),
    horario_checkin: dadosDoHotel.horario_checkin.optional(),
    horario_checkout: dadosDoHotel.horario_checkout.optional(),
    link_de_avaliacao: dadosDoHotel.link_de_avaliacao.optional(),
    channel_session_id: dadosDoHotel.channel_session_id.optional(),
    ativa: z.boolean().optional(),
    // O tradutor: validado contra `mapeamentoSchema` na rota (a mensagem de
    // erro por campo é a do schema central).
    mapeamento: z.unknown().optional(),
  })
  .refine((c) => Object.keys(c).length > 0, "Nada para alterar.");

/** O segredo do webhook: 32 bytes em hex. Texto só na resposta da criação e do giro. */
export function gerarSegredo(): string {
  return randomBytes(32).toString("hex");
}

/** O identificador da URL do webhook (`FORMATO_DO_TOKEN`: 32 caracteres seguros para URL). */
export function gerarToken(): string {
  return randomBytes(24).toString("base64url");
}

/** O caminho da entrada do webhook (a tela antepõe o host). */
export function caminhoDaEntrada(pathToken: string): string {
  return `/api/v1/hotelaria/entrada/${pathToken}`;
}

/**
 * As colunas que a tela lê. NUNCA `segredo_cifrado` nem `credenciais_cifradas`:
 * o cifrado não serve à tela e não sai do servidor.
 */
export const COLUNAS_DA_LISTA =
  "id, nome, adaptador, ativa, fuso, channel_session_id, funil_id, ultimo_recebimento_em, falhas_seguidas, ultimo_erro, ultimo_erro_em, created_at";

export const COLUNAS_DO_DETALHE = `${COLUNAS_DA_LISTA}, horario_checkin, horario_checkout, link_de_avaliacao, path_token, mapeamento, etapa_por_status, capturando_amostra, amostra, amostra_em, updated_at`;

/**
 * A linha como a tela a recebe: os campos cifrados saem MESMO que um `select`
 * futuro os traga (a projeção das colunas é a primeira barreira; esta é a
 * segunda, e é a que o teste de rota mede).
 */
export function paraATela<T extends Record<string, unknown>>(linha: T): Omit<T, "segredo_cifrado" | "credenciais_cifradas"> {
  const { segredo_cifrado: _s, credenciais_cifradas: _c, ...resto } = linha;
  return resto;
}

export type EstadoDaConexao = "recebendo" | "falhando" | "nunca_recebeu";

/** O que a lista mostra: "Recebendo", "Com falha há N tentativas" ou "Nunca recebeu". */
export function estadoDaConexao(linha: { ultimo_recebimento_em?: unknown; falhas_seguidas?: unknown }): EstadoDaConexao {
  if (Number(linha.falhas_seguidas ?? 0) > 0) return "falhando";
  return linha.ultimo_recebimento_em ? "recebendo" : "nunca_recebeu";
}

/** O número de WhatsApp é desta empresa? (A FK não sabe de organização.) */
export async function numeroDaOrganizacao(admin: SupabaseClient, orgId: string, id: string): Promise<boolean> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("id")
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`hotelaria: leitura do número falhou: ${error.message}`);
  return Boolean(data);
}

export const FRASE_DO_NUMERO_DE_FORA = "Escolha um número de WhatsApp desta empresa.";
export const FRASE_DO_HOTEL_DESCONHECIDO = "Hotel não encontrado nesta empresa.";
export const FRASE_DE_FALHA = "Não foi possível concluir agora. Tente de novo em instantes.";
export const FRASE_DA_CIFRA =
  "Não foi possível guardar o segredo com segurança: a chave de cifra desta instalação não está ativa. Quem administra o servidor resolve rodando o update.sh, que gera e ativa a chave.";
