/**
 * Os DUBLÊS DA PORTA das rotas de configuração da hotelaria (T6): sessão com
 * papel, módulo ligado por organização, modo suporte, auditoria, cifra do
 * segredo e o banco falso que recusa consulta sem organização.
 *
 * Uso, no topo do arquivo de teste (o `vi.mock` é içado; a fábrica importa
 * este módulo, e o teste recebe a MESMA instância de `porta`):
 *
 *   vi.mock("@/lib/auth/require-role", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.requireRole);
 *
 * O papel é conferido pelo `ROLE_RANK` real, então "viewer/agent → 403" mede a
 * régua que a rota pede, não uma régua do dublê.
 */
import { vi } from "vitest";

import { ROLE_RANK, type Role } from "@/lib/auth/types";
import { bancoFalsoDaHotelaria } from "@/tests/helpers/banco-falso-da-hotelaria";

export const ORG_A = "11111111-1111-4111-8111-111111111111";
export const ORG_B = "33333333-3333-4333-8333-333333333333";
export const USUARIO = "44444444-4444-4444-8444-444444444444";

export const porta = {
  banco: bancoFalsoDaHotelaria(),
  /** `null` = sem sessão (401). */
  papel: "manager" as Role | null,
  org: ORG_A,
  ligada: new Map<string, boolean>(),
  instalado: true,
  suporte: null as Response | null,
  cifraAtiva: true,
  auditou: vi.fn(),
  reiniciar() {
    this.banco = bancoFalsoDaHotelaria();
    this.papel = "manager";
    this.org = ORG_A;
    this.ligada = new Map([[ORG_A, true]]);
    this.instalado = true;
    this.suporte = null;
    this.cifraAtiva = true;
    this.auditou = vi.fn();
  },
  /** As ações auditadas, na ordem. */
  acoesAuditadas(): string[] {
    return this.auditou.mock.calls.map((c) => (c[0] as { action: string }).action);
  },
};

export const dublesDaPorta = {
  requireRole: {
    requireRole: async (min: Role) => {
      if (!porta.papel) return { ok: false, response: new Response(null, { status: 401 }) };
      if (ROLE_RANK[porta.papel] < ROLE_RANK[min]) return { ok: false, response: new Response(null, { status: 403 }) };
      return {
        ok: true,
        user: { id: USUARIO, idioma: "pt-BR" },
        org: { orgId: porta.org, role: porta.papel },
      };
    },
  },
  modulo: {
    hotelariaLigada: async (_db: unknown, orgId: string) => porta.ligada.get(orgId) ?? false,
  },
  audit: { audit: (...args: unknown[]) => porta.auditou(...args) },
  suporte: { requireSupportWrite: async () => porta.suporte },
  admin: { createAdminClient: () => porta.banco.cliente },
  /** Cifra reversível de mentira: `cifrado:<texto>`. */
  cifrar: async (_db: unknown, texto: string) => (porta.cifraAtiva ? `cifrado:${texto}` : null),
  decifrar: async (_db: unknown, cifrado: string) => (cifrado.startsWith("cifrado:") ? cifrado.slice(8) : null),
};

/** Um hotel gravado, com o segredo `segredo-antigo` cifrado pelo dublê. */
export function hotelGravado(id: string, org: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    organization_id: org,
    nome: `Hotel ${id.slice(0, 2)}`,
    fuso: "America/Sao_Paulo",
    adaptador: "universal",
    ativa: true,
    path_token: `token-${id}`,
    segredo_cifrado: "cifrado:segredo-antigo",
    credenciais_cifradas: null,
    mapeamento: {},
    etapa_por_status: {},
    funil_id: null,
    channel_session_id: null,
    capturando_amostra: false,
    amostra: null,
    amostra_em: null,
    falhas_seguidas: 0,
    ultimo_recebimento_em: null,
    ...extra,
  };
}

export function pedido(url: string, metodo: string, corpo?: unknown): Request {
  return new Request(`https://crm.exemplo${url}`, {
    method: metodo,
    headers: { "content-type": "application/json" },
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
  });
}

export function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

export async function corpoDe(res: Response): Promise<{ data?: Record<string, unknown>; error?: { code: string; message: string } }> {
  return (await res.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string } };
}
