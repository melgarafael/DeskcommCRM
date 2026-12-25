/**
 * O RECEBIMENTO PELO MONOBANK: a credencial da empresa, o link e o aviso.
 *
 * A credencial mora em `tenant_integrations` (provider `monobank`): o token
 * cifrado por `fn_encrypt_oauth`, e em `store_metadata` só o que a sessão pode
 * ler (chave pública e fiscalização).
 *
 * Aqui o link é criado pelo CRM, ao contrário da InfinitePay, e o "pago" só vale
 * depois de relido no banco (doc 232 A): o aviso assinado é o sinal para reler.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { logger } from "@/lib/logger";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

import { confirmarPagamento, type ResultadoDaConfirmacao } from "./confirmar";
import {
  ErroDaMono,
  assinaturaValida,
  chavePublica,
  consultarFatura,
  criarFatura,
  type ItemDaCesta,
  type MotivoDaMono,
} from "./monobank";
import type { Recebimento } from "./registrar";

export const PROVEDOR_DA_MONO = "monobank";

/**
 * Fiscalização é escolha da empresa. Vale para o link de CARTÃO, que é o que
 * passa por aqui; transferência por IBAN não usa este caminho nem cheque.
 */
export const fiscalSchema = z.strictObject({
  ativa: z.boolean(),
  item_nome: z.string().trim().min(1).max(200),
  item_codigo: z.string().trim().min(1).max(64),
  /** Códigos de taxa como o Checkbox os numera. */
  taxas: z.array(z.number().int().min(0).max(1000)).max(5),
});
export type FiscalDaMono = z.infer<typeof fiscalSchema>;

export const FISCAL_PADRAO: FiscalDaMono = { ativa: false, item_nome: "Оплата замовлення", item_codigo: "1", taxas: [] };

const metadadosSchema = z.object({ chave_publica: z.string().min(1), fiscal: fiscalSchema });

export interface CredencialDaMono {
  token: string;
  chavePublica: string;
  fiscal: FiscalDaMono;
}

/** `null`: a empresa não conectou, ou o token não decifra. Sempre filtrado pela empresa. */
export async function lerCredencialDaMono(admin: SupabaseClient, organizationId: string): Promise<CredencialDaMono | null> {
  const { data, error } = await admin
    .from("tenant_integrations")
    .select("oauth_access_token_encrypted, status, store_metadata")
    .eq("organization_id", organizationId)
    .eq("provider", PROVEDOR_DA_MONO)
    .maybeSingle();
  if (error) throw new Error(`monobank: credencial ilegível (${error.code ?? "sem código"})`);
  const linha = data as { oauth_access_token_encrypted: string; status: string; store_metadata: unknown } | null;
  if (!linha || linha.status !== "healthy") return null;
  const metadados = metadadosSchema.safeParse(linha.store_metadata);
  if (!metadados.success) return null;
  const token = await decryptWebhookSecret(admin, linha.oauth_access_token_encrypted);
  if (!token) return null;
  return { token, chavePublica: metadados.data.chave_publica, fiscal: metadados.data.fiscal };
}

export type ResultadoDoLink =
  | { ok: true; link: string }
  | { ok: false; motivo: MotivoDaMono | "nao_conectada" };

export async function criarLinkDaMono(
  admin: SupabaseClient,
  recebimento: Recebimento,
  urlDoAviso: string,
  fetcher: typeof fetch = fetch,
): Promise<ResultadoDoLink> {
  const credencial = await lerCredencialDaMono(admin, recebimento.organization_id);
  if (!credencial) return cancelar(admin, recebimento, "nao_conectada");
  const { fiscal } = credencial;
  const itens: ItemDaCesta[] | undefined = fiscal.ativa
    ? [
        {
          name: fiscal.item_nome,
          qty: 1,
          sum: recebimento.valor_cents,
          total: recebimento.valor_cents,
          code: fiscal.item_codigo,
          ...(fiscal.taxas.length ? { tax: fiscal.taxas } : {}),
        },
      ]
    : undefined;

  try {
    const fatura = await criarFatura(
      credencial.token,
      {
        valorCents: recebimento.valor_cents,
        referencia: recebimento.id,
        destino: fiscal.item_nome,
        urlDoAviso,
        ...(itens ? { itens } : {}),
      },
      fetcher,
    );
    const { error } = await admin
      .from("pagamento_recebimentos")
      .update({ external_id: fatura.faturaId })
      .eq("id", recebimento.id)
      .eq("organization_id", recebimento.organization_id);
    // Sem o id gravado o aviso não teria o que reler: o link não é entregue.
    if (error) return cancelar(admin, recebimento, "indisponivel");
    return { ok: true, link: fatura.linkDePagamento };
  } catch (erro) {
    if (!(erro instanceof ErroDaMono)) throw erro;
    logger.warn("[pagamentos.monobank] fatura não criada", {
      organization_id: recebimento.organization_id,
      motivo: erro.motivo,
      status: erro.status,
    });
    return cancelar(admin, recebimento, erro.motivo);
  }
}

/** Link que ninguém recebeu não fica pendente. */
async function cancelar(
  admin: SupabaseClient,
  recebimento: Recebimento,
  motivo: MotivoDaMono | "nao_conectada",
): Promise<ResultadoDoLink> {
  await admin
    .from("pagamento_recebimentos")
    .update({ status: "cancelada" })
    .eq("id", recebimento.id)
    .eq("organization_id", recebimento.organization_id)
    .eq("status", "pendente");
  return { ok: false, motivo };
}

export type ResultadoDoAvisoDaMono =
  | { efeito: "assinatura_invalida" }
  /** Sem credencial ou banco fora: responder erro, para o banco reentregar. */
  | { efeito: "indisponivel" }
  | { efeito: "ignorado" }
  | { efeito: "encerrado"; status: "expirada" | "estornada" }
  | { efeito: "confirmacao"; resultado: ResultadoDaConfirmacao };

export async function processarAvisoDaMono(
  admin: SupabaseClient,
  recebimento: Recebimento,
  corpo: Buffer,
  xSign: string | null,
  fetcher: typeof fetch = fetch,
): Promise<ResultadoDoAvisoDaMono> {
  const credencial = await lerCredencialDaMono(admin, recebimento.organization_id);
  if (!credencial || !recebimento.external_id) return { efeito: "indisponivel" };
  try {
    if (!assinaturaValida(credencial.chavePublica, xSign, corpo)) {
      // O banco pode ter trocado a chave: busca a atual antes de recusar.
      const atual = await chavePublica(credencial.token, fetcher);
      if (!assinaturaValida(atual, xSign, corpo)) return { efeito: "assinatura_invalida" };
      await guardarChave(admin, recebimento.organization_id, atual, credencial.fiscal);
    }
    // O id é o GRAVADO na criação, nunca o do corpo.
    const fatura = await consultarFatura(credencial.token, recebimento.external_id, fetcher);
    if (fatura.situacao === "paga") {
      const resultado = await confirmarPagamento(admin, {
        recebimento,
        idNoProvedor: fatura.faturaId,
        valorAvisadoCents: fatura.moeda === recebimento.moeda ? fatura.valorCents : null,
        quando: new Date(),
      });
      return { efeito: "confirmacao", resultado };
    }
    if (fatura.situacao !== "expirada" && fatura.situacao !== "estornada") return { efeito: "ignorado" };
    // Só encerra o que ainda está pendente: estorno de pagamento já confirmado é outra fatia.
    const { error } = await admin
      .from("pagamento_recebimentos")
      .update({ status: fatura.situacao })
      .eq("id", recebimento.id)
      .eq("organization_id", recebimento.organization_id)
      .eq("status", "pendente");
    return error ? { efeito: "indisponivel" } : { efeito: "encerrado", status: fatura.situacao };
  } catch (erro) {
    if (!(erro instanceof ErroDaMono)) throw erro;
    logger.warn("[pagamentos.monobank] aviso não conferido", {
      organization_id: recebimento.organization_id,
      motivo: erro.motivo,
    });
    return { efeito: "indisponivel" };
  }
}

async function guardarChave(admin: SupabaseClient, organizationId: string, chave: string, fiscal: FiscalDaMono) {
  await admin
    .from("tenant_integrations")
    .update({ store_metadata: { chave_publica: chave, fiscal }, updated_at: new Date().toISOString() })
    .eq("organization_id", organizationId)
    .eq("provider", PROVEDOR_DA_MONO);
}
