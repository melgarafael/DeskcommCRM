import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { ehOperante } from "@/lib/organizacao/operante";
import { trabalhadoresAtivosNaEmpresa } from "@/lib/schemas/settings";

import type { CodigoDeRecusa } from "./modulo-recusas";

export type EstadoDoModuloNaEmpresa = "fora" | "desligado" | "ligado";

/**
 * `fora`: a instalação não tem o módulo ou a empresa está parada. `desligado`: falta a empresa ligar.
 * Erro de leitura é `fora` (falha fechada).
 */
export async function estadoNaEmpresa(db: SupabaseClient, orgId: string): Promise<EstadoDoModuloNaEmpresa> {
  try {
    if (!(await moduloLigado(db, "trabalhadores", orgId))) return "fora";
    const { data, error } = await db.from("organizations").select("settings, status").eq("id", orgId).maybeSingle();
    if (error || !ehOperante(data?.status)) return "fora";
    return trabalhadoresAtivosNaEmpresa(data?.settings) ? "ligado" : "desligado";
  } catch {
    return "fora";
  }
}

export async function trabalhadoresLigados(db: SupabaseClient, orgId: string): Promise<boolean> {
  return (await estadoNaEmpresa(db, orgId)) === "ligado";
}

/** Recusa de regra do módulo: vira resposta 4xx na rota e resultado de ferramenta no MCP. */
export class ErroDeTrabalhador extends Error {
  constructor(
    readonly codigo: CodigoDeRecusa,
    /** Em `conta_de_outra_pessoa`, o id de quem conectou a conta. O banco recusa sem dizer quem é. */
    readonly titular?: string,
  ) {
    super(`trabalhadores_${codigo}`);
    this.name = "ErroDeTrabalhador";
  }
}

interface ErroDoBanco {
  message: string;
  code?: string;
}

/** De outra empresa ou de contato pessoal: a mesma resposta, para uma não denunciar a outra. */
const FORA = new Set(["referencia_de_outra_empresa", "conversa_de_outra_empresa"]);

function erroDoBanco(erro: ErroDoBanco, onde: string): Error {
  const codigo = /^trabalhadores_([a-z0-9_]+)$/.exec(erro.message)?.[1];
  if (codigo && FORA.has(codigo)) return new ErroDeTrabalhador("alvo_fora");
  if (codigo && !codigo.endsWith("_check")) return new ErroDeTrabalhador(codigo as CodigoDeRecusa);
  if (erro.code === "23503") return new ErroDeTrabalhador("alvo_fora");
  return new Error(`${onde}: ${erro.message}`);
}

export async function chamar<T>(admin: SupabaseClient, funcao: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await admin.rpc(funcao, args);
  if (error) throw erroDoBanco(error, funcao);
  return data as T;
}

/** O resultado de uma consulta, já sem o erro: falha de leitura nunca vira lista vazia. */
export async function ler<T>(consulta: PromiseLike<{ data: unknown; error: ErroDoBanco | null }>, onde: string): Promise<T> {
  const { data, error } = await consulta;
  if (error) throw erroDoBanco(error, onde);
  return data as T;
}
