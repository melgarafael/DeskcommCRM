"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { CheckboxField } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { FRASES_DE_FALHA } from "@/lib/channels/frases-de-falha";
import { formatCents, parseReaisToCents } from "@/lib/money";
import type { AoPagar } from "@/lib/pagamentos/vocabulario";
import { randomId } from "@/lib/random-id";

import type { CobrancaDaTela } from "./situacao";

const MOEDA = "BRL";

export interface Preparo {
  conectada: boolean;
  /** A empresa cadastrou a chave Pix dela. */
  pix_da_empresa: boolean;
  teste: boolean;
  minimo_cents: number;
  hoje: string;
  impedimento: { motivo: string; mensagem: string } | null;
  cobravel: boolean;
  negocios: { id: string; titulo: string }[];
}
interface Resposta {
  cobranca: CobrancaDaTela;
  entrega: { enviada: boolean; incerta?: boolean } | null;
}

/** Montado só enquanto aberto: cada abertura é um pedido novo, com chave própria. */
export function CobrarDialog({ conversationId, onClose, sugestao }: { conversationId: string; onClose: () => void; sugestao?: CobrancaDaTela }) {
  const t = useT();
  const preparo = useQuery({
    queryKey: ["cobrancas", "preparo", conversationId],
    // Relida a cada abertura: canal, janela e negócios mudam entre uma e outra.
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => (await apiClient.get<{ data: Preparo }>(`/api/v1/conversations/${conversationId}/cobrancas`)).data,
  });
  const p = preparo.data;
  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onClose()}>
      <DialogContent data-testid="cobrar-dialog">
        <DialogHeader>
          <DialogTitle>{t("Cobrar")}</DialogTitle>
          <DialogDescription>{t("O cliente recebe nesta conversa o que precisa para pagar.")}</DialogDescription>
        </DialogHeader>
        {preparo.isPending ? (
          <Skeleton className="h-64 w-full" />
        ) : !p ? (
          <div className="space-y-3" role="alert">
            <p className="text-sm">{t("Não consegui abrir a cobrança.")}</p>
            <Button type="button" variant="outline" onClick={() => void preparo.refetch()}>
              {t("Tentar de novo")}
            </Button>
          </div>
        ) : !p.conectada && !p.pix_da_empresa ? (
          <p className="text-sm" role="alert">{t("A empresa ainda não conectou uma conta para receber. Quem administra conecta em Configurações, em Receber pagamentos.")}</p>
        ) : !p.cobravel ? (
          <p className="text-sm" role="alert">{p.impedimento?.mensagem ?? t("Não dá para cobrar nesta conversa.")}</p>
        ) : (
          <Formulario conversationId={conversationId} preparo={p} onClose={onClose} sugestao={sugestao} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Formulario({ conversationId, preparo, onClose, sugestao }: { conversationId: string; preparo: Preparo; onClose: () => void; sugestao?: CobrancaDaTela }) {
  const t = useT();
  const consultas = useQueryClient();
  const { negocios, impedimento } = preparo;
  const [valor, setValor] = useState(sugestao ? (sugestao.valor_cents / 100).toFixed(2).replace(".", ",") : "");
  const [descricao, setDescricao] = useState(sugestao?.descricao ?? "");
  const [venceEm, setVenceEm] = useState(preparo.hoje);
  // Com mais de um negócio a pessoa escolhe: adivinhar fecharia o errado.
  const [negocio, setNegocio] = useState(negocios.length === 1 ? negocios[0]!.id : "");
  const [pelaChave, setPelaChave] = useState(!preparo.conectada);
  const teste = preparo.teste && !pelaChave;
  const [aoPagar, setAoPagar] = useState<AoPagar>(preparo.teste ? "so_registrar" : "ganhar_negocio");
  const [venceSozinha, setVenceSozinha] = useState(false);
  const [documento, setDocumento] = useState("");
  const [pedeDocumento, setPedeDocumento] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [soCriar, setSoCriar] = useState(impedimento !== null);
  const [fase, setFase] = useState<"editando" | "enviando" | "criando">("editando");
  // A mesma chave em toda tentativa deste diálogo: rede lenta não vira duas cobranças.
  const chave = useRef(randomId());
  const emVoo = useRef(false);

  const cents = parseReaisToCents(valor, MOEDA);
  const abaixo = cents !== null && cents > 0 && !pelaChave && cents < preparo.minimo_cents;
  const valido = cents !== null && cents > 0 && !abaixo && descricao.trim() !== "" && venceEm >= preparo.hoje && (pelaChave || !pedeDocumento || documento.trim() !== "");

  async function enviar() {
    if (!valido || cents === null || emVoo.current) return;
    emVoo.current = true;
    setErro(null);
    setFase("enviando");
    try {
      const { data } = await apiClient.post<{ data: Resposta }>(
        `/api/v1/conversations/${conversationId}/cobrancas`,
        {
          valor_cents: cents,
          descricao: descricao.trim(),
          vence_em: venceEm,
          ...(pelaChave ? { via: "pix_da_empresa" } : { vence_sozinha: venceSozinha }),
          lead_id: negocio || null,
          ao_pagar: negocio ? aoPagar : "so_registrar",
          ...(!pelaChave && documento.trim() ? { documento: documento.trim() } : {}),
          enviar: !soCriar,
          ...(sugestao ? { sugestao_id: sugestao.id } : {}),
        },
        { idempotencyKey: chave.current },
      );
      void consultas.invalidateQueries({ queryKey: ["cobrancas"] });
      if (data.cobranca.status === "criando") return setFase("criando");
      if (data.entrega?.enviada) toast.success(t("Cobrança enviada."));
      else if (soCriar) toast.success(t("Cobrança criada. Copie o link em Pagamentos de clientes."));
      else if (data.entrega?.incerta) toast.warning(t(FRASES_DE_FALHA.envio_incerto!));
      else toast.warning(t("A cobrança foi criada, mas a mensagem não saiu. Copie o link em Pagamentos de clientes."));
      onClose();
    } catch (e) {
      setFase("editando");
      if (!(e instanceof ApiError) || e.semEnvelope) return showApiError(e);
      const motivo = e.details?.motivo;
      if (motivo === "falta_documento" || motivo === "documento_invalido") setPedeDocumento(true);
      if (e.details?.sem_enviar === true) setSoCriar(true);
      // Recusa = nada foi criado: a reserva desta chave morreu, e tentar de novo é um pedido novo.
      if (e.code === "cobranca_recusada") chave.current = randomId();
      setErro(e.message);
    } finally {
      emVoo.current = false;
    }
  }

  if (fase === "criando") {
    return (
      <>
        <p role="status" className="text-sm">{t("O meio de pagamento ainda está criando a cobrança. Não crie outra.")}</p>
        <p className="text-sm text-text-muted">{t("Ela já está em Pagamentos de clientes. Quando ficar pronta, a Central avisa e você copia o link para o cliente.")}</p>
        <DialogFooter>
          <Button type="button" onClick={onClose}>{t("Entendi")}</Button>
        </DialogFooter>
      </>
    );
  }
  const enviando = fase === "enviando";
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void enviar();
      }}
    >
      {preparo.conectada && preparo.pix_da_empresa && (
        <Field label={t("Como receber")}>
          <NativeSelect id="cobrar-via" value={pelaChave ? "chave" : "conta"} onChange={(e) => (setPelaChave(e.target.value === "chave"), setErro(null))}>
            <option value="conta">{t("Link e Pix da conta conectada")}</option>
            <option value="chave">{t("Pix com a chave da empresa")}</option>
          </NativeSelect>
        </Field>
      )}
      {pelaChave && (
        <p role="note" className="rounded-md border border-border p-2 text-xs">
          {t("Confirmação manual: o sistema não fica sabendo do pagamento. Quem gerencia confere o extrato e marca como paga.")}
        </p>
      )}
      {teste && (
        <p className="rounded-md bg-warning-bg p-2 text-xs text-warning-fg">{t("Conta de teste: nenhum pagamento é real, e a mensagem avisa o cliente.")}</p>
      )}
      {(impedimento || soCriar) && (
        <p role="note" className="rounded-md border border-border p-2 text-xs">
          {impedimento?.mensagem} {t("Dá para criar a cobrança sem enviar e copiar o link depois.")}
        </p>
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field
          label={t("Valor")}
          error={abaixo ? t("O mínimo é {valor}.").replace("{valor}", formatCents(preparo.minimo_cents, MOEDA)) : undefined}
          description={cents ? formatCents(cents, MOEDA) : undefined}
        >
          <Input id="cobrar-valor" inputMode="decimal" placeholder="150,00" value={valor} onChange={(e) => setValor(e.target.value)} autoFocus />
        </Field>
        <Field label={t("Pagar até")}>
          <Input id="cobrar-prazo" type="date" min={preparo.hoje} value={venceEm} onChange={(e) => setVenceEm(e.target.value)} />
        </Field>
      </div>
      <Field label={t("Descrição")} description={t("O cliente lê esta frase.")}>
        <Input id="cobrar-descricao" maxLength={200} value={descricao} onChange={(e) => setDescricao(e.target.value)} />
      </Field>
      {!pelaChave && <CheckboxField
        id="cobrar-vence-sozinha"
        checked={venceSozinha}
        onChange={(e) => setVenceSozinha(e.target.checked)}
        label={t("Encerrar sozinha se não for paga até esse dia")}
      />}
      {pedeDocumento && !pelaChave && (
        <Field label={t("CPF ou CNPJ de quem vai pagar")} description={t("O meio de pagamento exige. Não fica guardado aqui.")}>
          <Input id="cobrar-documento" inputMode="numeric" autoComplete="off" maxLength={20} value={documento} onChange={(e) => (setDocumento(e.target.value), setErro(null))} />
        </Field>
      )}
      {negocios.length > 1 && (
        <Field label={t("Negócio")}>
          <NativeSelect id="cobrar-negocio" value={negocio} onChange={(e) => setNegocio(e.target.value)}>
            <option value="">{t("Nenhum negócio")}</option>
            {negocios.map((n) => (
              <option key={n.id} value={n.id}>{n.titulo || t("Negócio sem título")}</option>
            ))}
          </NativeSelect>
        </Field>
      )}
      {negocio !== "" && (
        <Field label={t("Quando pagar")} description={teste ? undefined : t("O valor pago vira uma venda registrada, e o valor do negócio passa a ser a soma das vendas dele.")}>
          <NativeSelect id="cobrar-ao-pagar" value={aoPagar} onChange={(e) => setAoPagar(e.target.value as AoPagar)}>
            <option value="ganhar_negocio">{t("Fechar o negócio como ganho")}</option>
            <option value="so_registrar">{t("Só registrar o pagamento")}</option>
          </NativeSelect>
        </Field>
      )}
      {erro && <p role="alert" className="text-sm text-error-fg">{erro}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={enviando}>{t("Voltar")}</Button>
        <Button type="submit" disabled={!valido || enviando}>
          {enviando ? t("Criando…") : soCriar ? t("Criar sem enviar") : t("Criar e enviar")}
        </Button>
      </DialogFooter>
    </form>
  );
}
