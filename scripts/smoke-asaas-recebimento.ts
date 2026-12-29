/**
 * Smoke do adaptador do Asaas no eixo do RECEBIMENTO (a empresa cobra o cliente
 * dela), FORA do CI, contra a conta de TESTE real. Recusa chave de produção.
 *
 * Uso: ASAAS_SANDBOX_API_KEY="$(cat <arquivo da chave>)" pnpm exec tsx scripts/smoke-asaas-recebimento.ts
 *
 * Deixa na conta de teste uma cobrança paga (o Asaas não apaga cobrança paga);
 * a cancelada, o aviso e os cadastros são removidos no fim, mesmo se falhar.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";

import { ASAAS_API_BASE } from "@/lib/asaas/transporte";
import { adaptadorAsaas } from "@/lib/pagamentos/adaptadores/asaas";
import type { ContextoDoRecebimento, PedidoDeCobranca } from "@/lib/pagamentos/adaptadores/porta";

/** O "hoje" do Asaas é o de São Paulo. */
const hojeEmSaoPaulo = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

/** CPF sintético com dígito verificador certo. */
function gerarCpf(): string {
  const d = Array.from({ length: 9 }, () => randomInt(10));
  for (const peso of [10, 11]) {
    const resto = (d.reduce((total, n, i) => total + n * (peso - i), 0) * 10) % 11;
    d.push(resto % 10);
  }
  return d.join("");
}

const chave = (process.env.ASAAS_SANDBOX_API_KEY ?? "").trim();
if (adaptadorAsaas.modoDaChave(chave) !== "teste") {
  console.error("✗ RECUSADO: só roda com chave da conta de teste ($aact_hmlg_).");
  process.exit(3);
}
const ctx: ContextoDoRecebimento = { chave, marca: "smoke" };
const pix = adaptadorAsaas.instrumentos.pix_cobranca!;

function confere(certo: boolean, oque: string): void {
  if (!certo) throw new Error(`NÃO CONFERE: ${oque}`);
  console.info(`✓ ${oque}`);
}
/** Só o que o adaptador não faz: simular o pagamento e limpar cadastro. */
async function cru(metodo: string, caminho: string, corpo?: unknown) {
  const r = await fetch(`${ASAAS_API_BASE.teste}${caminho}`, {
    method: metodo,
    headers: { access_token: chave, "user-agent": "smoke-recebimento/1.0", "content-type": "application/json" },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as { data?: { id: string }[] } };
}
const pedido = (contatoRef: string, documento: string | null): PedidoDeCobranca => ({
  pagador: { contatoRef, nome: "Cliente de Teste", documento },
  valorCents: 1234,
  venceNoDia: hojeEmSaoPaulo(),
  descricao: "Smoke do recebimento",
  referencia: `SMOKE${randomBytes(10).toString("hex").toUpperCase()}`,
});

async function rodar(contato: string): Promise<void> {
  const conexao = await adaptadorAsaas.testarConexao(ctx);
  confere(conexao.ok && conexao.modo === "teste" && conexao.conta.nome !== null, "conexão: modo de teste, identidade e nome lidos");
  if (conexao.ok) console.info("  prontidão:", JSON.stringify(conexao.prontidao));

  confere((await pix.faltaDoPagador(ctx, pedido(contato, null).pagador)) === "documento", "contato novo: falta o documento");
  const p1 = pedido(contato, gerarCpf());
  const c1 = await pix.criarCobranca(ctx, p1);
  confere(c1.situacao === "pendente" && c1.cobradoCents === 1234, "cobrança criada, pendente, R$ 12,34");
  confere(c1.linkUrl !== null && c1.pixCopiaECola !== null, "link https e copia e cola conferido");
  confere((await pix.faltaDoPagador(ctx, { ...p1.pagador, documento: null })) === null, "segunda vez: o CPF não é pedido de novo");
  const achadas = await pix.buscarPorReferencia(ctx, p1.referencia);
  confere(achadas.length === 1 && achadas[0]?.provedorRef === c1.provedorRef, "achada pela referência");

  const pago = await cru("POST", `/sandbox/payment/${c1.provedorRef}/confirm`);
  confere(pago.status === 200, "pagamento simulado aceito");
  const lida = await pix.lerCobranca(ctx, c1.provedorRef);
  confere(lida?.situacao === "paga" && lida.pagoCents === 1234 && lida.pagoNoDia !== null, "relida como paga, com o valor certo");
  const tarde = await pix.cancelarCobranca(ctx, c1.provedorRef);
  confere(!tarde.cancelada && tarde.lida.situacao === "paga", "cancelar a paga é recusado e devolve a leitura");

  const c2 = await pix.criarCobranca(ctx, pedido(contato, null));
  confere((await pix.cancelarCobranca(ctx, c2.provedorRef)).cancelada, "a segunda (sem pedir CPF) foi cancelada");
  confere((await pix.lerCobranca(ctx, c2.provedorRef))?.situacao === "cancelada", "relida como cancelada");
  confere((await pix.lerCobranca(ctx, "pay_naoexiste000")) === null, "id inexistente: null");

  const aviso = await adaptadorAsaas.prepararAviso(ctx, {
    url: `https://example.com/api/v1/webhooks/pagamento/asaas?l=${randomBytes(8).toString("hex")}`,
    segredo: randomBytes(32).toString("base64url"),
    email: "smoke@example.com",
  });
  if (!("avisoId" in aviso)) throw new Error("NÃO CONFERE: o aviso caiu no passo manual");
  try {
    const estado = await adaptadorAsaas.lerAviso(ctx, aviso.avisoId);
    confere(estado?.ligado === true && !estado.filaInterrompida, "aviso cadastrado por API e lido");
  } finally {
    await adaptadorAsaas.removerAviso(ctx, aviso.avisoId);
  }
  confere((await adaptadorAsaas.lerAviso(ctx, aviso.avisoId)) === null, "aviso removido");
}

async function principal(): Promise<void> {
  const contato = randomUUID();
  try {
    await rodar(contato);
    console.info("✓ SMOKE COMPLETO");
  } finally {
    const { json } = await cru("GET", `/customers?externalReference=${contato}`);
    for (const c of json.data ?? []) await cru("DELETE", `/customers/${c.id}`);
  }
}
principal().catch((e: unknown) => {
  console.error("✗", e instanceof Error ? e.message : "falha");
  process.exit(1);
});
