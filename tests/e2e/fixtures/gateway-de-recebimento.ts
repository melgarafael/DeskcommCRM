/**
 * O Asaas da EMPRESA, de mentira, para a prova pela tela de pagamentos na conversa.
 * Fala só o que `lib/pagamentos/adaptadores/asaas.ts` usa, com as respostas medidas
 * na conta de teste em 17/12/2026. O dublê da cobrança do revendedor é outro.
 */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

/** Manual do Banco Central: CRC válido, ninguém real. */
export const PIX_DE_EXEMPLO =
  "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D";

export interface CobrancaNoDuble {
  id: string;
  status: string;
  deleted: boolean;
  value: number;
  dueDate: string;
  billingType: string;
  description: string;
  externalReference: string;
  invoiceUrl: string;
}

export async function subirGatewayDeRecebimento(baseUrl: string, chave: string) {
  const base = new URL(baseUrl);
  const cobrancas = new Map<string, CobrancaNoDuble>();
  const clientes: { id: string; cpfCnpj: string; externalReference: string; deleted: boolean }[] = [];
  let aviso: { id: string; url: string; authToken: string } | null = null;

  const responder = (metodo: string, url: URL, corpo: Record<string, unknown>): [number, unknown] => {
    const rota = url.pathname.replace(/^\/v3/, "").replace(/\/$/, "");
    const lista = (data: unknown[]): [number, unknown] => [200, { object: "list", hasMore: false, totalCount: data.length, limit: 100, offset: 0, data }];
    const ref = url.searchParams.get("externalReference");
    if (rota === "/myAccount/status") return [200, { id: "conta-da-clinica", general: "APPROVED" }];
    if (rota === "/myAccount/commercialInfo") return [200, { companyName: "Clínica da Prova" }];
    if (rota === "/pix/addressKeys") return lista([{ id: "chave-pix" }]);
    if (rota === "/payments/limits") return [200, { creation: { daily: { wasReached: false } } }];
    if (rota === "/webhooks" && metodo === "POST") {
      aviso = { id: "wh_1", url: String(corpo.url), authToken: String(corpo.authToken) };
      return [200, { id: aviso.id }];
    }
    if (rota.startsWith("/webhooks/")) {
      if (metodo === "DELETE") aviso = null;
      return aviso || metodo === "DELETE" ? [200, { enabled: true, interrupted: false }] : [404, {}];
    }
    if (rota === "/customers" && metodo === "GET") return lista(clientes.filter((c) => c.externalReference === ref));
    if (rota === "/customers" && metodo === "POST") {
      const c = { id: `cus_${clientes.length + 1}`, cpfCnpj: String(corpo.cpfCnpj), externalReference: String(corpo.externalReference), deleted: false };
      clientes.push(c);
      return [200, c];
    }
    if (rota === "/payments" && metodo === "GET") return lista([...cobrancas.values()].filter((c) => c.externalReference === ref && !c.deleted));
    if (rota === "/payments" && metodo === "POST") {
      const id = `pay_${randomUUID().slice(0, 12)}`;
      const c: CobrancaNoDuble = {
        id,
        status: "PENDING",
        deleted: false,
        value: Number(corpo.value),
        dueDate: String(corpo.dueDate),
        billingType: String(corpo.billingType),
        description: String(corpo.description),
        externalReference: String(corpo.externalReference),
        invoiceUrl: `${base.origin}/i/${id}`,
      };
      cobrancas.set(id, c);
      return [200, c];
    }
    const [, id = "", resto] = /^\/payments\/([^/]+)(\/pixQrCode)?$/.exec(rota) ?? [];
    const c = cobrancas.get(id);
    if (!c) return [404, { errors: [{ code: "not_found", description: "não existe" }] }];
    if (resto) return [200, { payload: PIX_DE_EXEMPLO, expirationDate: "2099-12-31 23:59:59" }];
    if (metodo === "DELETE") {
      if (c.status !== "PENDING") return [400, { errors: [{ code: "invalid_action", description: "só pendentes" }] }];
      // Medido: apagada continua PENDING, com `deleted: true`.
      c.deleted = true;
      return [200, { deleted: true, id }];
    }
    return [200, c];
  };

  const servidor = createServer((req, res) => {
    const partes: Buffer[] = [];
    req.on("data", (p: Buffer) => partes.push(p));
    req.on("end", () => {
      const cru = Buffer.concat(partes).toString();
      const [status, corpo] =
        req.headers["access_token"] !== chave
          ? [401, { errors: [{ code: "invalid_access_token", description: "chave" }] }]
          : responder(req.method ?? "GET", new URL(req.url ?? "/", base), cru ? (JSON.parse(cru) as Record<string, unknown>) : {});
      res.writeHead(status as number, { "content-type": "application/json" });
      res.end(JSON.stringify(corpo));
    });
  });
  await new Promise<void>((certo, errado) => {
    servidor.once("error", errado);
    servidor.listen(Number(base.port), base.hostname, certo);
  });

  let numero = 0;
  return {
    cobrancas,
    /** O cliente pagou: muda a situação e manda o aviso, como o Asaas. Devolve o status que o CRM respondeu. */
    async pagar(id: string, valor?: number): Promise<number> {
      const c = cobrancas.get(id)!;
      if (valor !== undefined) c.value = valor;
      c.status = "RECEIVED";
      return this.avisar(id, "PAYMENT_RECEIVED");
    },
    async avisar(id: string, tipo: string, token = aviso?.authToken ?? ""): Promise<number> {
      if (!aviso) throw new Error("o CRM não cadastrou o aviso");
      // Avisa sempre o app sob teste: do endereço cadastrado só entra o localizador da conta.
      const destino = new URL("/api/v1/webhooks/pagamento/asaas", process.env.NEXT_PUBLIC_APP_URL ?? `http://localhost:${process.env.E2E_PORT ?? "3001"}`);
      destino.search = new URL(aviso.url).search;
      const r = await fetch(destino, {
        method: "POST",
        headers: { "content-type": "application/json", "asaas-access-token": token },
        body: JSON.stringify({ id: `evt_prova&${++numero}`, event: tipo, payment: { id, externalReference: cobrancas.get(id)?.externalReference } }),
      });
      return r.status;
    },
    async fechar() {
      await new Promise<void>((certo) => {
        servidor.close(() => certo());
        servidor.closeAllConnections();
      });
    },
  };
}
