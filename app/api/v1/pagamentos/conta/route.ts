/**
 * /api/v1/pagamentos/conta — a conta em que a EMPRESA recebe dos clientes dela
 * (ADR-0009, desenho §8.2). GET lê a projeção sem segredo; POST conecta, troca a
 * chave ou troca de conta (quem diz qual dos três é a conta que a chave responde);
 * DELETE para de cobrar.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { chaveDoProvedor } from "@/lib/cobranca/configuracao";
import { encryptKey } from "@/lib/crypto/aes_gcm";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { ADAPTADORES_DE_RECEBIMENTO, adaptadorDeRecebimento } from "@/lib/pagamentos/adaptadores";
import { avisarSobreConta } from "@/lib/pagamentos/avisos";
import { conectarConta, contaAtiva, contaParaTela, desconectarConta, nomeDaConta, type LinhaDaConta, type MotivoDaRecusa } from "@/lib/pagamentos/conta";
import { contextoDoRecebimento, urlDoAvisoDaConta } from "@/lib/pagamentos/instalacao";

import { portaoDosPagamentos } from "../_portao";

export const dynamic = "force-dynamic";

const corpoSchema = z.strictObject({
  provedor: z.string().max(32),
  chave: z.string().trim().min(10).max(300),
  /** O nome da conta nova, digitado: só é pedido quando o dinheiro mudaria de conta. */
  confirmacao: z.string().trim().max(200).optional(),
});

const FRASE_DA_RECUSA: Record<Exclude<MotivoDaRecusa, "chave_invalida">, string> = {
  sem_permissao: "Esta chave do {meio} não tem permissão para cobrar. Gere uma chave nova no {meio}.",
  provedor_fora: "O {meio} não respondeu. Tente de novo em alguns minutos.",
};
const FRASE_DA_CHAVE_INVALIDA: Record<string, string> = {
  asaas: "O Asaas não aceitou esta chave. Confira se copiou a chave de API inteira (começa com $aact_).",
  pagarme: "O Pagar.me não aceitou esta chave. Confira se copiou a chave secreta inteira (começa com sk_) e se a conta não limita os endereços IP que podem usá-la.",
};

export async function GET() {
  const p = await portaoDosPagamentos("admin");
  if (!p.ok) return p.response;
  try {
    const conta = await contaAtiva(p.admin, p.organizationId);
    return ok(
      {
        conta: conta ? contaParaTela(conta) : null,
        provedores: Object.values(ADAPTADORES_DE_RECEBIMENTO).map((a) => ({ id: a.id, nome: a.nome })),
        // Antes do clique: sem https público o aviso não chega, e o pago só aparece na conferência periódica.
        endereco_publico: urlDoAvisoDaConta("asaas", "x") !== null,
      },
      { requestId: p.requestId, headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return p.falhou(e);
  }
}

const identidade = (c: LinhaDaConta) => ({ conta_id: c.id, provedor: c.provider, modo: c.mode, last4: c.api_key_last4, conta_no_provedor: c.account_id });

/** Quem hospeda e também vende: os avisos do cliente final chegariam também à cobrança do revendedor. */
async function mesmaContaDoRevendedor(conta: LinhaDaConta): Promise<boolean> {
  if (conta.provider !== "asaas") return false;
  try {
    const chave = await chaveDoProvedor("asaas");
    if (chave === null) return false;
    const lida = await adaptadorDeRecebimento("asaas")!.testarConexao(contextoDoRecebimento(chave));
    return lida.ok && lida.conta.id === conta.account_id;
  } catch {
    return false; // é só um conselho na tela: não derruba a conexão que já foi feita.
  }
}

export async function POST(req: NextRequest) {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await portaoDosPagamentos("admin");
  if (!p.ok) return p.response;
  const { requestId, admin, organizationId, user, t } = p;

  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  const adaptador = corpo.success ? adaptadorDeRecebimento(corpo.data.provedor) : null;
  if (!corpo.success || !adaptador) {
    return fail("validation_failed", t("Informe o meio de pagamento e a chave de API."), 400, { requestId });
  }
  try {
    encryptKey("sonda-da-cifra");
  } catch {
    return fail("unavailable", t("O servidor ainda não tem a chave de cifra (AI_CRED_AES_KEY), e sem ela a credencial não pode ser guardada. Peça a quem administra o servidor."), 503, { requestId });
  }

  try {
    const r = await conectarConta(admin, {
      organizationId,
      ator: { id: user.id, email: user.email ?? "" },
      adaptador,
      chave: corpo.data.chave,
      confirmacao: corpo.data.confirmacao ?? null,
    });
    if (!r.ok && r.motivo === "confirmar_troca") {
      return fail("troca_de_conta_requer_confirmacao", t("Esta chave é de outra conta. Para receber nela, digite o nome da conta nova."), 409, {
        requestId,
        details: { conta_nova: r.contaNova, conta_atual: r.contaAtual },
      });
    }
    if (!r.ok) {
      const frase = t(r.motivo === "chave_invalida" ? FRASE_DA_CHAVE_INVALIDA[adaptador.id]! : FRASE_DA_RECUSA[r.motivo]).replaceAll("{meio}", adaptador.nome);
      return fail("chave_recusada", frase, r.motivo === "provedor_fora" ? 503 : 422, { requestId, details: { motivo: r.motivo } });
    }
    await audit({
      action: `pagamento.conta_${r.acao === "chave_trocada" ? "chave_trocada" : r.acao === "conta_trocada" ? "trocada" : "conectada"}`,
      actorUserId: user.id,
      organizationId,
      bypassedRls: true,
      resourceType: "organization_payment_gateway",
      resourceId: r.conta.id,
      requestId,
      metadata: { ...identidade(r.conta), ...(r.anterior ? { anterior: identidade(r.anterior) } : {}) },
    });
    if (r.acao === "conta_trocada" && r.anterior) {
      await avisarSobreConta(admin, organizationId, {
        titulo: "A conta de recebimento mudou para {conta}",
        corpo: "As próximas cobranças caem na conta {conta}. As que já foram enviadas continuam na conta {anterior}. Se não foi alguém da sua equipe, desconecte a conta e troque as senhas de quem administra.",
        valores: { conta: nomeDaConta(r.conta), anterior: nomeDaConta(r.anterior) },
      });
    }
    return ok(
      { conta: contaParaTela(r.conta), acao: r.acao, aviso_manual: r.manual ?? null, mesma_conta_do_revendedor: await mesmaContaDoRevendedor(r.conta) },
      // O passo manual leva o segredo do aviso em claro, uma vez.
      { requestId, headers: { "cache-control": "no-store, max-age=0" } },
    );
  } catch (e) {
    return p.falhou(e);
  }
}

export async function DELETE() {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await portaoDosPagamentos("admin");
  if (!p.ok) return p.response;
  try {
    const conta = await contaAtiva(p.admin, p.organizationId);
    if (!conta) return ok({ desconectada: false }, { requestId: p.requestId });
    await desconectarConta(p.admin, conta, p.user.id);
    await audit({
      action: "pagamento.conta_desconectada",
      actorUserId: p.user.id,
      organizationId: p.organizationId,
      bypassedRls: true,
      resourceType: "organization_payment_gateway",
      resourceId: conta.id,
      requestId: p.requestId,
      metadata: identidade(conta),
    });
    return ok({ desconectada: true }, { requestId: p.requestId });
  } catch (e) {
    return p.falhou(e);
  }
}
