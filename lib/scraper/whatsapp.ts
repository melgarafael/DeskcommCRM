/**
 * Só empresas com WhatsApp no resultado do Scraper.
 *
 * O "Com WhatsApp" era um palpite pelo formato do número (celular com nono
 * dígito): celular sem WhatsApp passava, e empresa com WhatsApp Business em
 * número fixo ficava de fora — e a equipe separava à mão. Aqui cada telefone é
 * perguntado ao WhatsApp (check-exists do WAHA) por um número conectado da
 * própria organização, e fica só quem existe.
 *
 * Sem número conectado para perguntar, cai no palpite antigo (nunca devolve
 * zero por não conseguir consultar). Consulta que falha num telefone específico
 * ("incerto") também usa o palpite.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { getWahaClient } from "../waha/client";
import { numeroTemWhatsapp } from "../waha/resolve-contact-whatsapp-id";
import { temCaraDeWhatsapp, type EmpresaEncontrada } from "./regras";

/** Consultas simultâneas ao WhatsApp: poucas, para não parecer varredura. */
const SIMULTANEAS = 3;
/** Pausa entre consultas de um mesmo "trabalhador" (ms). */
const PAUSA_MS = 350;

const espera = (ms: number) => new Promise((pronto) => setTimeout(pronto, ms));

/** A sessão WAHA conectada da organização que vai fazer as perguntas (a mais antiga conectada). */
async function sessaoParaConsultar(db: SupabaseClient, organizationId: string): Promise<string | null> {
  const { data } = await db
    .from("channel_sessions")
    .select("waha_session_name, provider, status, created_at")
    .eq("organization_id", organizationId)
    .eq("status", "WORKING")
    .is("archived_at", null)
    .not("waha_session_name", "is", null)
    .order("created_at", { ascending: true })
    .limit(5);
  const linha = ((data ?? []) as { waha_session_name: string | null; provider: string | null }[]).find(
    (l) => l.waha_session_name && (l.provider ?? "waha") !== "wacalls",
  );
  return linha?.waha_session_name ?? null;
}

export interface ResultadoDoFiltro {
  empresas: (EmpresaEncontrada & { whatsapp: boolean })[];
  /** `consultado` = perguntado ao WhatsApp; `palpite` = sem número conectado, pelo formato. */
  como: "consultado" | "palpite";
  descartadas: number;
}

export async function soComWhatsapp(
  db: SupabaseClient,
  organizationId: string,
  empresas: readonly EmpresaEncontrada[],
): Promise<ResultadoDoFiltro> {
  const comTelefone = empresas.filter((e) => e.phone.replace(/\D/g, "").length >= 10);
  const cliente = getWahaClient();
  const sessao = cliente ? await sessaoParaConsultar(db, organizationId) : null;
  if (!cliente || !sessao) {
    const ficam = comTelefone.filter((e) => temCaraDeWhatsapp(e.phone)).map((e) => ({ ...e, whatsapp: true }));
    return { empresas: ficam, como: "palpite", descartadas: empresas.length - ficam.length };
  }
  const resposta = new Map<number, boolean>();
  let proxima = 0;
  const trabalhar = async () => {
    while (proxima < comTelefone.length) {
      const i = proxima++;
      const e = comTelefone[i]!;
      const tem = await numeroTemWhatsapp(cliente, sessao, e.phone).catch(() => "incerto" as const);
      resposta.set(i, tem === "sim" || (tem === "incerto" && temCaraDeWhatsapp(e.phone)));
      await espera(PAUSA_MS);
    }
  };
  await Promise.all(Array.from({ length: SIMULTANEAS }, trabalhar));
  const ficam = comTelefone.filter((_, i) => resposta.get(i)).map((e) => ({ ...e, whatsapp: true }));
  return { empresas: ficam, como: "consultado", descartadas: empresas.length - ficam.length };
}
