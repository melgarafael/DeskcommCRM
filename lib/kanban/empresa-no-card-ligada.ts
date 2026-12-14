import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O módulo Empresas e pessoas (`crm_b2b`) está ligado PARA ESTA EMPRESA? Uma pergunta por leitura do
 * quadro, nunca por card. Nunca lança: qualquer falha = desligado (falha fechada, régua de `moduloLigado`).
 * Arquivo próprio para os testes da rota poderem dublá-lo sem tocar a regra pura.
 */
export async function empresaNoCardLigada(organizationId: string): Promise<boolean> {
  try {
    return await moduloLigado(createAdminClient(), "crm_b2b", organizationId);
  } catch {
    return false;
  }
}
