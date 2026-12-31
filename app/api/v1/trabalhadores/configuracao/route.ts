import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { configuracaoDaEmpresa, gravarConfiguracao } from "@/lib/trabalhadores/modulo-configuracao";
import { configuracaoSchema } from "@/lib/trabalhadores/respostas";

import { abrirPorta, escrever, lerCorpo, registrar, responder } from "../_porta";

export const dynamic = "force-dynamic";

/** Responde também com a empresa desligada: é a tela que liga. */
export async function GET(): Promise<Response> {
  const porta = await abrirPorta("admin", { valeDesligado: true });
  if (!porta.ok) return porta.response;
  return responder(porta, () => configuracaoDaEmpresa(porta.admin, porta.orgId));
}

export async function PUT(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta("admin", { valeDesligado: true });
  if (!porta.ok) return porta.response;
  const corpo = await lerCorpo(porta, req, configuracaoSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "configuracao", corpo: corpo.dados }, async () => {
    await gravarConfiguracao(porta.admin, porta.orgId, porta.autor, corpo.dados);
    registrar(porta, "trabalhadores.settings_updated", "organization", porta.orgId, { ...corpo.dados });
    return configuracaoDaEmpresa(porta.admin, porta.orgId);
  });
}
