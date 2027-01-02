/**
 * A CONTA DE RECEBIMENTO DA EMPRESA (desenho de pagamentos na conversa, §8.2).
 *
 * No máximo uma ativa por empresa; a anterior nunca é apagada, porque a cobrança
 * aponta para a conta que a criou e é conferida com a credencial DELA. Só o
 * servidor escreve aqui: a chave e o segredo do aviso entram cifrados e não
 * saem — nem em log, nem em auditoria, nem na tela.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { bufToBytea, byteaToBuffer, decryptKey, encryptKey } from "@/lib/crypto/aes_gcm";
import { ErroDoProvedor } from "@/lib/erro-do-provedor";
import { logger } from "@/lib/logger";

import { adaptadorDeRecebimento } from "./adaptadores";
import type { AdaptadorDeRecebimento, ContextoDoRecebimento, ItemDeProntidao, Modo } from "./adaptadores/porta";
import { contextoDoRecebimento, urlDoAvisoDaConta } from "./instalacao";

export interface Prontidao {
  /** `falta` = o gateway recusou a chave guardada. */
  chave: ItemDeProntidao;
  conta_aprovada: ItemDeProntidao;
  chave_pix: ItemDeProntidao;
  limite_diario: ItemDeProntidao;
  /** `manual` = o gateway não deixou cadastrar por API: a pessoa cadastra, e só o primeiro aviso prova. */
  aviso: ItemDeProntidao | "manual";
  endereco_publico: "ok" | "falta";
}

export interface LinhaDaConta {
  id: string;
  organization_id: string;
  provider: string;
  mode: Modo;
  api_key_encrypted: unknown;
  api_key_iv: unknown;
  api_key_tag: unknown;
  api_key_last4: string;
  webhook_id: string | null;
  webhook_locator: string;
  webhook_secret_encrypted: unknown;
  webhook_secret_iv: unknown;
  webhook_secret_tag: unknown;
  account_id: string | null;
  account_name: string | null;
  prontidao: Prontidao | null;
  prontidao_em: string | null;
  ultimo_aviso_em: string | null;
  is_active: boolean;
}

const TABELA = "organization_payment_gateways";
export const COLUNAS_DA_CONTA =
  "id, organization_id, provider, mode, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, webhook_id, webhook_locator, webhook_secret_encrypted, webhook_secret_iv, webhook_secret_tag, account_id, account_name, prontidao, prontidao_em, ultimo_aviso_em, is_active";

/** A conta pronta para usar: a credencial decifrada vive só aqui, em memória. */
export interface ContaAberta {
  linha: LinhaDaConta;
  adaptador: AdaptadorDeRecebimento;
  ctx: ContextoDoRecebimento;
}

/** Falha de banco. Quem chama responde 500: "não li" nunca vira "não há conta". */
export class FalhaDaConta extends Error {
  constructor(oque: string, codigo: string | undefined) {
    super(`${oque} (${codigo ?? "sem_codigo"})`);
    this.name = "FalhaDaConta";
  }
}

const umaLinha = (r: { data: unknown; error: { code?: string } | null }, oque: string): LinhaDaConta | null => {
  if (r.error) throw new FalhaDaConta(oque, r.error.code);
  return (r.data as LinhaDaConta | null) ?? null;
};

export async function contaAtiva(admin: SupabaseClient, organizationId: string): Promise<LinhaDaConta | null> {
  return umaLinha(
    await admin.from(TABELA).select(COLUNAS_DA_CONTA).eq("organization_id", organizationId).eq("is_active", true).maybeSingle(),
    "conta ativa ilegível",
  );
}

/** Os ids das contas de teste: o que elas cobraram não entra em número nenhum. */
export async function contasDeTeste(admin: SupabaseClient, organizationId: string): Promise<string[]> {
  const { data, error } = await admin.from(TABELA).select("id").eq("organization_id", organizationId).eq("mode", "teste");
  if (error) throw new FalhaDaConta("contas de teste ilegíveis", error.code);
  return (data ?? []).map((l) => l.id as string);
}

export async function contaPorId(admin: SupabaseClient, organizationId: string, id: string): Promise<LinhaDaConta | null> {
  return umaLinha(
    await admin.from(TABELA).select(COLUNAS_DA_CONTA).eq("organization_id", organizationId).eq("id", id).maybeSingle(),
    "conta ilegível",
  );
}

export async function contaPeloLocalizador(admin: SupabaseClient, provedor: string, localizador: string): Promise<LinhaDaConta | null> {
  return umaLinha(
    await admin.from(TABELA).select(COLUNAS_DA_CONTA).eq("provider", provedor).eq("webhook_locator", localizador).maybeSingle(),
    "conta ilegível pelo localizador",
  );
}

/** Todas, inclusive as desconectadas: a cobrança antiga é conferida com a credencial da conta dela. */
export async function contasEmUso(admin: SupabaseClient): Promise<LinhaDaConta[]> {
  // ponytail: 1.000 contas por instalação; acima disso, paginar.
  const { data, error } = await admin.from(TABELA).select(COLUNAS_DA_CONTA).order("prontidao_em", { ascending: true, nullsFirst: true }).limit(1000);
  if (error) throw new FalhaDaConta("contas ilegíveis", error.code);
  return (data ?? []) as unknown as LinhaDaConta[];
}

/** A prova de que o aviso desta conta chega aqui. */
export async function carimbarAviso(admin: SupabaseClient, linha: LinhaDaConta): Promise<void> {
  await gravar(admin, linha, { ultimo_aviso_em: new Date().toISOString() });
}

function decifrar(cifrado: unknown, iv: unknown, tag: unknown): string | null {
  try {
    return decryptKey({ ciphertext: byteaToBuffer(cifrado), iv: byteaToBuffer(iv), tag: byteaToBuffer(tag) });
  } catch {
    // A chave de cifra do servidor mudou: a credencial guardada não abre mais.
    return null;
  }
}

/** `null` = gateway desconhecido neste servidor, ou credencial que não abre: peça a chave de novo. */
export function abrirConta(linha: LinhaDaConta): ContaAberta | null {
  const adaptador = adaptadorDeRecebimento(linha.provider);
  const chave = decifrar(linha.api_key_encrypted, linha.api_key_iv, linha.api_key_tag);
  if (!adaptador || chave === null) {
    logger.error("pagamentos.conta_nao_abre", { conta_id: linha.id, provedor: linha.provider, motivo: adaptador ? "cifra" : "gateway_desconhecido" });
    return null;
  }
  return { linha, adaptador, ctx: contextoDoRecebimento(chave) };
}

export function segredoDoAviso(linha: LinhaDaConta): string | null {
  return linha.webhook_secret_encrypted == null
    ? null
    : decifrar(linha.webhook_secret_encrypted, linha.webhook_secret_iv, linha.webhook_secret_tag);
}

/** O nome que a tela mostra e que a pessoa digita para confirmar a troca de conta. */
export function nomeDaConta(conta: { account_name: string | null; account_id: string | null; api_key_last4: string }): string {
  return conta.account_name ?? `${(conta.account_id ?? "conta").slice(0, 8)}…${conta.api_key_last4}`;
}

/** O que a tela recebe. Nada cifrado, nem o localizador. */
export function contaParaTela(linha: LinhaDaConta) {
  return {
    id: linha.id,
    provedor: linha.provider,
    nome_do_provedor: adaptadorDeRecebimento(linha.provider)?.nome ?? linha.provider,
    modo: linha.mode,
    nome: nomeDaConta(linha),
    last4: linha.api_key_last4,
    prontidao: linha.prontidao,
    prontidao_em: linha.prontidao_em,
    ultimo_aviso_em: linha.ultimo_aviso_em,
  };
}
export type ContaNaTela = ReturnType<typeof contaParaTela>;

const colunasDaChave = (chave: string) => {
  const c = encryptKey(chave);
  return {
    api_key_encrypted: bufToBytea(c.ciphertext),
    api_key_iv: bufToBytea(c.iv),
    api_key_tag: bufToBytea(c.tag),
    api_key_last4: c.last4,
  };
};

async function gravar(admin: SupabaseClient, linha: Pick<LinhaDaConta, "id" | "organization_id">, valores: Record<string, unknown>) {
  const { data, error } = await admin
    .from(TABELA)
    .update(valores)
    .eq("organization_id", linha.organization_id)
    .eq("id", linha.id)
    .select(COLUNAS_DA_CONTA)
    .single();
  if (error) throw new FalhaDaConta("conta não gravada", error.code);
  return data as unknown as LinhaDaConta;
}

export interface PassoManual {
  url: string;
  eventos: string[];
  usuario?: string;
  /** Mostrado uma vez. */
  segredo: string;
}

/**
 * Deixa o aviso desta conta de pé. O que está saudável fica como está; o que o
 * gateway perdeu ou parou é refeito com segredo novo. O segredo é gravado ANTES
 * de o gateway conhecê-lo: um aviso que chegasse primeiro levaria 401.
 */
async function garantirAviso(
  admin: SupabaseClient,
  aberta: ContaAberta,
  email: string,
): Promise<{ aviso: Prontidao["aviso"]; manual?: PassoManual }> {
  const { linha, adaptador, ctx } = aberta;
  const url = urlDoAvisoDaConta(linha.provider, linha.webhook_locator);
  if (url === null) return { aviso: "falta" };
  try {
    if (linha.webhook_id !== null) {
      const lido = await adaptador.lerAviso(ctx, linha.webhook_id);
      if (lido?.ligado && !lido.filaInterrompida) return { aviso: "ok" };
      if (lido) await adaptador.removerAviso(ctx, linha.webhook_id);
    } else if (linha.webhook_secret_encrypted != null && linha.ultimo_aviso_em !== null) {
      // Cadastrado à mão e já provado por um aviso que chegou: trocar o segredo o quebraria.
      return { aviso: "ok" };
    }
    const segredo = randomBytes(32).toString("base64url");
    const c = encryptKey(segredo);
    await gravar(admin, linha, {
      webhook_id: null,
      webhook_secret_encrypted: bufToBytea(c.ciphertext),
      webhook_secret_iv: bufToBytea(c.iv),
      webhook_secret_tag: bufToBytea(c.tag),
      webhook_secret_last4: c.last4,
      ultimo_aviso_em: null,
    });
    const preparo = await adaptador.prepararAviso(ctx, { url, segredo, email });
    if ("manual" in preparo) return { aviso: "manual", manual: { ...preparo.manual, segredo } };
    await gravar(admin, linha, { webhook_id: preparo.avisoId });
    return { aviso: "ok" };
  } catch (e) {
    if (!(e instanceof ErroDoProvedor)) throw e;
    logger.warn("pagamentos.aviso_nao_registrado", { conta_id: linha.id, status: e.status, codigo: e.codigo });
    return { aviso: "falta" };
  }
}

/** Só lê: a conferência periódica não refaz aviso sozinha, ela conta a quem administra. */
async function lerSaudeDoAviso({ linha, adaptador, ctx }: ContaAberta): Promise<Prontidao["aviso"]> {
  if (linha.webhook_id === null) {
    if (linha.webhook_secret_encrypted == null) return "falta";
    return linha.ultimo_aviso_em === null ? "manual" : "ok";
  }
  try {
    const lido = await adaptador.lerAviso(ctx, linha.webhook_id);
    return lido?.ligado && !lido.filaInterrompida ? "ok" : "falta";
  } catch (e) {
    if (!(e instanceof ErroDoProvedor)) throw e;
    return "nao_lido";
  }
}

const enderecoPublico = (linha: LinhaDaConta): Prontidao["endereco_publico"] =>
  urlDoAvisoDaConta(linha.provider, linha.webhook_locator) === null ? "falta" : "ok";

export type MotivoDaRecusa = "chave_invalida" | "sem_permissao" | "provedor_fora";

export type ResultadoDaConexaoDaConta =
  | { ok: true; acao: "conectada" | "chave_trocada" | "conta_trocada"; conta: LinhaDaConta; anterior: LinhaDaConta | null; manual?: PassoManual }
  | { ok: false; motivo: MotivoDaRecusa }
  /** Outra conta: todo o dinheiro mudaria de destino. Quem pede digita o nome da nova. */
  | { ok: false; motivo: "confirmar_troca"; contaNova: string; contaAtual: string };

const mesmoNome = (a: string, b: string) => a.trim().toLocaleLowerCase("pt-BR") === b.trim().toLocaleLowerCase("pt-BR");

/**
 * Conectar, trocar a chave e trocar de conta são o MESMO pedido: quem diz qual
 * dos três é a conta que a chave digitada responde, nunca a pessoa.
 */
export async function conectarConta(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    ator: { id: string; email: string };
    adaptador: AdaptadorDeRecebimento;
    chave: string;
    /** O nome da conta nova, digitado. */
    confirmacao: string | null;
  },
): Promise<ResultadoDaConexaoDaConta> {
  const { organizationId, ator, adaptador, chave } = entrada;
  const ctx = contextoDoRecebimento(chave);
  const teste = await adaptador.testarConexao(ctx);
  if (!teste.ok) return { ok: false, motivo: teste.motivo };

  const atual = await contaAtiva(admin, organizationId);
  const mesma = atual !== null && atual.provider === adaptador.id && atual.account_id === teste.conta.id;
  const lida = {
    mode: teste.modo,
    account_id: teste.conta.id,
    account_name: teste.conta.nome,
    ...colunasDaChave(chave),
    updated_by: ator.id,
  };
  if (atual !== null && !mesma) {
    const contaNova = nomeDaConta(lida);
    if (entrada.confirmacao === null || !mesmoNome(entrada.confirmacao, contaNova)) {
      return { ok: false, motivo: "confirmar_troca", contaNova, contaAtual: nomeDaConta(atual) };
    }
  }

  let linha: LinhaDaConta;
  if (mesma) {
    linha = await gravar(admin, atual, lida);
  } else {
    // Voltar a uma conta que já foi desta empresa reusa a linha: as cobranças
    // antigas dela passam a ser conferidas com a chave que funciona.
    const { data: antigas, error } = await admin
      .from(TABELA)
      .select(COLUNAS_DA_CONTA)
      .eq("organization_id", organizationId)
      .eq("provider", adaptador.id)
      .eq("account_id", teste.conta.id)
      .order("created_at", { ascending: false })
      .limit(1);
    if (error) throw new FalhaDaConta("contas anteriores ilegíveis", error.code);
    const antiga = (antigas as unknown as LinhaDaConta[] | null)?.[0] ?? null;
    if (antiga) {
      linha = await gravar(admin, antiga, lida);
    } else {
      const nova = await admin
        .from(TABELA)
        .insert({
          organization_id: organizationId,
          provider: adaptador.id,
          webhook_locator: randomUUID().replaceAll("-", ""),
          is_active: false,
          created_by: ator.id,
          ...lida,
        })
        .select(COLUNAS_DA_CONTA)
        .single();
      if (nova.error) throw new FalhaDaConta("conta não criada", nova.error.code);
      linha = nova.data as unknown as LinhaDaConta;
    }
    // A vaga de ativa é uma só (índice único): solta a anterior e, se a nova não
    // entrar, devolve. Dois cliques ao mesmo tempo: um dos dois recebe o erro.
    if (atual) await gravar(admin, atual, { is_active: false, updated_by: ator.id });
    try {
      linha = await gravar(admin, linha, { is_active: true });
    } catch (e) {
      if (atual) await gravar(admin, atual, { is_active: true }).catch(() => logger.error("pagamentos.conta_anterior_nao_voltou", { conta_id: atual.id }));
      throw e;
    }
  }

  const { aviso, manual } = await garantirAviso(admin, { linha, adaptador, ctx }, ator.email);
  const prontidao: Prontidao = { chave: "ok", ...teste.prontidao, aviso, endereco_publico: enderecoPublico(linha) };
  const conta = await gravar(admin, linha, { prontidao, prontidao_em: new Date().toISOString() });
  return {
    ok: true,
    acao: mesma ? "chave_trocada" : atual ? "conta_trocada" : "conectada",
    conta,
    anterior: mesma ? null : atual,
    ...(manual ? { manual } : {}),
  };
}

/**
 * Refaz o retrato. `consertarAviso` (o botão da tela) também refaz o aviso que o
 * gateway perdeu. Gateway fora do ar não muda nada: retrato velho com a hora
 * dele é melhor que um "falta" inventado.
 */
export async function conferirConta(
  admin: SupabaseClient,
  linha: LinhaDaConta,
  consertarAviso: { email: string } | null = null,
): Promise<{ conta: LinhaDaConta; lida: boolean; manual?: PassoManual }> {
  const aberta = abrirConta(linha);
  const teste = aberta ? await aberta.adaptador.testarConexao(aberta.ctx) : ({ ok: false, motivo: "chave_invalida" } as const);
  if (!teste.ok && teste.motivo === "provedor_fora") return { conta: linha, lida: false };
  let manual: PassoManual | undefined;
  let prontidao: Prontidao;
  if (!aberta || !teste.ok) {
    prontidao = {
      chave: "falta",
      conta_aprovada: "nao_lido",
      chave_pix: "nao_lido",
      limite_diario: "nao_lido",
      aviso: "nao_lido",
      endereco_publico: enderecoPublico(linha),
    };
  } else {
    let aviso: Prontidao["aviso"];
    if (consertarAviso) ({ aviso, manual } = await garantirAviso(admin, aberta, consertarAviso.email));
    else aviso = await lerSaudeDoAviso(aberta);
    prontidao = { chave: "ok", ...teste.prontidao, aviso, endereco_publico: enderecoPublico(linha) };
  }
  const conta = await gravar(admin, linha, {
    prontidao,
    prontidao_em: new Date().toISOString(),
    ...(teste.ok && teste.conta.nome !== null ? { account_name: teste.conta.nome } : {}),
  });
  return { conta, lida: true, ...(manual ? { manual } : {}) };
}

/** Para de cobrar. A credencial fica para conferir o que já foi cobrado; o aviso sai quando nada mais estiver aberto. */
export async function desconectarConta(admin: SupabaseClient, linha: LinhaDaConta, atorId: string): Promise<void> {
  await gravar(admin, linha, { is_active: false, updated_by: atorId });
}

/** Conta parada e sem nada a conferir: o aviso dela sai do gateway. `true` = saiu agora. */
export async function aposentarAviso(admin: SupabaseClient, linha: LinhaDaConta): Promise<boolean> {
  if (linha.is_active || linha.webhook_id === null) return false;
  const aberta = abrirConta(linha);
  if (!aberta) return false;
  try {
    await aberta.adaptador.removerAviso(aberta.ctx, linha.webhook_id);
  } catch (e) {
    if (!(e instanceof ErroDoProvedor)) throw e;
    return false;
  }
  await gravar(admin, linha, {
    webhook_id: null,
    webhook_secret_encrypted: null,
    webhook_secret_iv: null,
    webhook_secret_tag: null,
    webhook_secret_last4: null,
  });
  return true;
}
