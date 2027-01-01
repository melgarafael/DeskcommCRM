"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { salvarDestinosVendaGoogle } from "@/app/actions/settings/salvarDestinosVendaGoogle";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { DestinoDeVendaGoogle } from "@/lib/conversoes/destinos-venda-google";
import { CATEGORIAS_DE_CONVERSAO } from "@/lib/conversoes/regras-google";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { ConferirContagemGoogle, CriarAcaoNoGoogle } from "./_criarAcaoGoogle";
import type { ContaSugeridaGoogle } from "./_regrasGoogle";

interface Rascunho {
  chave: string;
  salvo: boolean;
  googleCustomerId: string;
  googleLoginCustomerId: string;
  googleActionId: string;
  enabled: boolean;
}

const ERROS: Record<string, string> = {
  validation_failed: "Confira os campos: algum valor não está no formato esperado.",
  unauthenticated: "Sua sessão expirou. Entre de novo.",
  forbidden_tenant: "Você não está em nenhuma organização ativa.",
  forbidden_role: "Só um administrador da organização pode mudar estas regras.",
  mfa_required: "Confirme o segundo fator para salvar esta mudança.",
  erro_ao_gravar: "Não consegui gravar agora. Tente de novo em instantes.",
};

export function DestinosVendaGoogle({
  destinos,
  idioma,
  podeCriarAcao,
  categoria,
  contasSugeridas = [],
}: {
  /** null é falha de leitura, nunca uma lista vazia editável. */
  destinos: DestinoDeVendaGoogle[] | null;
  idioma: Idioma;
  podeCriarAcao: boolean;
  categoria: string;
  contasSugeridas?: ContaSugeridaGoogle[];
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const router = useRouter();
  const categoriaValida =
    CATEGORIAS_DE_CONVERSAO.find((c) => c.valor === categoria)?.valor ?? "PURCHASE";
  const [pendente, iniciar] = useTransition();
  const proximo = useRef(0);
  const [rascunhos, setRascunhos] = useState<Rascunho[]>(() =>
    (destinos ?? []).map((d) => ({
      chave: d.id,
      salvo: true,
      googleCustomerId: d.googleCustomerId,
      googleLoginCustomerId: d.googleLoginCustomerId ?? "",
      googleActionId: d.googleActionId,
      enabled: d.enabled,
    })),
  );
  function mudar(chave: string, campos: Partial<Rascunho>) {
    setRascunhos((atuais) => atuais.map((r) => (r.chave === chave ? { ...r, ...campos } : r)));
  }
  function salvar(r: Rascunho) {
    iniciar(async () => {
      try {
        const resultado = await salvarDestinosVendaGoogle({
          google_customer_id: r.googleCustomerId,
          google_login_customer_id: r.googleLoginCustomerId || null,
          google_action_id: r.googleActionId,
          enabled: r.enabled,
        });
        if (!resultado.ok) {
          toast.error(
            t(ERROS[resultado.error] ?? "Não consegui gravar agora. Tente de novo em instantes."),
          );
          return;
        }
        mudar(r.chave, { salvo: true });
        toast.success(t("Destino de venda salvo."));
        router.refresh();
      } catch {
        toast.error(t("Não consegui gravar agora. Tente de novo em instantes."));
      }
    });
  }

  if (destinos === null) {
    return (
      <p role="alert" className="rounded-md border p-4 text-sm">
        {t("Não foi possível ler os destinos de venda. Atualize a página para tentar novamente.")}
      </p>
    );
  }
  return (
    <Card className="flex flex-col gap-4 p-6" data-testid="destinos-venda-google">
      <h3 className="font-medium">{t("Vendas por conta do Google Ads")}</h3>
      <p className="text-sm text-muted-foreground">
        {t(
          "Cada venda vai uma única vez para a conta registrada no clique do negócio. Um destino específico substitui a ação padrão dessa conta, inclusive quando pausado. Com mais de uma conta, negócios sem conta de origem ficam nas pendências, sem envio.",
        )}
      </p>
      <p className="text-sm text-muted-foreground">
        {t(
          "O valor, a categoria e o envio de telefone seguem a configuração acima. Todas as contas usam a mesma autorização de envio do Google, que precisa ter acesso a cada destino.",
        )}
      </p>
      {contasSugeridas.length > 0 && (
        <datalist id="contas-google-venda">
          {contasSugeridas.map((c) => (
            <option key={c.customerId} value={c.customerId}>
              {c.label}
            </option>
          ))}
        </datalist>
      )}
      {rascunhos.map((r) => {
        const contaValida = /^\d{10}$/.test(r.googleCustomerId);
        const mccValido = !r.googleLoginCustomerId || /^\d{10}$/.test(r.googleLoginCustomerId);
        const repetida = rascunhos.some(
          (outro) => outro.chave !== r.chave && outro.googleCustomerId === r.googleCustomerId,
        );
        const nome = contasSugeridas.find((c) => c.customerId === r.googleCustomerId)?.label;
        return (
          <form
            key={r.chave}
            data-testid={`destino-venda-${r.chave}`}
            onSubmit={(e) => {
              e.preventDefault();
              salvar(r);
            }}
          >
            <fieldset
              disabled={pendente}
              className="flex min-w-0 flex-col gap-4 rounded-md border p-4"
            >
              <div className="grid min-w-0 gap-4 md:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2">
                  <Label htmlFor={`venda-conta-${r.chave}`}>{t("ID da conta de destino")}</Label>
                  <Input
                    id={`venda-conta-${r.chave}`}
                    list="contas-google-venda"
                    inputMode="numeric"
                    value={r.googleCustomerId}
                    disabled={r.salvo}
                    placeholder="123-456-7890"
                    onChange={(e) => {
                      const id = e.target.value.replace(/\D/g, "");
                      const sugerida = contasSugeridas.find((c) => c.customerId === id);
                      mudar(r.chave, {
                        googleCustomerId: id,
                        googleLoginCustomerId: sugerida?.loginCustomerId ?? "",
                        googleActionId: "",
                      });
                    }}
                  />
                  {nome && <p className="text-xs text-muted-foreground">{nome}</p>}
                </div>
                <div className="flex min-w-0 flex-col gap-2">
                  <Label htmlFor={`venda-mcc-${r.chave}`}>
                    {t("ID da conta administradora (MCC, opcional)")}
                  </Label>
                  <Input
                    id={`venda-mcc-${r.chave}`}
                    inputMode="numeric"
                    value={r.googleLoginCustomerId}
                    onChange={(e) =>
                      mudar(r.chave, {
                        googleLoginCustomerId: e.target.value.replace(/\D/g, ""),
                        googleActionId: "",
                      })
                    }
                  />
                </div>
              </div>
              <div className="flex min-w-0 flex-col gap-2">
                <Label htmlFor={`venda-acao-${r.chave}`}>
                  {t("Ação de conversão da venda (ID)")}
                </Label>
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                  <Input
                    id={`venda-acao-${r.chave}`}
                    className="min-w-0"
                    inputMode="numeric"
                    value={r.googleActionId}
                    onChange={(e) =>
                      mudar(r.chave, { googleActionId: e.target.value.replace(/\D/g, "") })
                    }
                  />
                  <CriarAcaoNoGoogle
                    idioma={idioma}
                    habilitado={podeCriarAcao && contaValida && mccValido && !repetida}
                    motivoDesabilitado={
                      !contaValida || !mccValido
                        ? t("Informe os 10 dígitos da conta de destino e, se houver, do MCC.")
                        : repetida
                          ? t("Esta conta já tem um destino de venda. Edite o registro existente.")
                          : undefined
                    }
                    nome={`${t("Venda")} · ${nome || r.googleCustomerId}`.slice(0, 100)}
                    categoria={categoriaValida}
                    incluirEmConversoes
                    googleCustomerId={r.googleCustomerId}
                    googleLoginCustomerId={r.googleLoginCustomerId || null}
                    onCriada={(id) =>
                      setRascunhos((atuais) =>
                        atuais.map((atual) =>
                          atual.chave === r.chave &&
                          atual.googleCustomerId === r.googleCustomerId &&
                          atual.googleLoginCustomerId === r.googleLoginCustomerId
                            ? { ...atual, googleActionId: id }
                            : atual,
                        ),
                      )
                    }
                  />
                </div>
                <ConferirContagemGoogle
                  idioma={idioma}
                  habilitado={podeCriarAcao && !repetida}
                  acaoId={r.googleActionId}
                  conta={r.googleCustomerId}
                  gerente={r.googleLoginCustomerId}
                />
              </div>
              <div className="flex items-center gap-3">
                <Switch
                  id={`venda-ligada-${r.chave}`}
                  checked={r.enabled}
                  onCheckedChange={(enabled) => mudar(r.chave, { enabled })}
                />
                <Label htmlFor={`venda-ligada-${r.chave}`}>
                  {t("Enviar vendas para esta conta")}
                </Label>
              </div>
              {repetida && (
                <p role="alert" className="text-sm text-destructive">
                  {t("Esta conta já tem um destino de venda. Edite o registro existente.")}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {t(
                  "Salve para aplicar a alteração. Para trocar de conta, pause este destino e adicione outro.",
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  disabled={
                    pendente ||
                    !contaValida ||
                    !mccValido ||
                    repetida ||
                    !/^\d{1,32}$/.test(r.googleActionId)
                  }
                >
                  {pendente ? t("Salvando...") : t("Salvar destino")}
                </Button>
                {!r.salvo && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      setRascunhos((atuais) => atuais.filter((atual) => atual.chave !== r.chave))
                    }
                  >
                    {t("Descartar")}
                  </Button>
                )}
              </div>
            </fieldset>
          </form>
        );
      })}
      <Button
        type="button"
        variant="outline"
        disabled={pendente}
        onClick={() =>
          setRascunhos((atuais) => [
            ...atuais,
            {
              chave: `nova-${proximo.current++}`,
              salvo: false,
              googleCustomerId: "",
              googleLoginCustomerId: "",
              googleActionId: "",
              enabled: true,
            },
          ])
        }
      >
        {t("Adicionar conta para vendas")}
      </Button>
    </Card>
  );
}
