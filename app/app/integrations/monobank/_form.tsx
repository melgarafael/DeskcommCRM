"use client";

import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

const CAMINHO = "/api/v1/integrations/monobank";

interface Fiscal {
  ativa: boolean;
  item_nome: string;
  item_codigo: string;
  taxas: number[];
}

export function FormDaMono({ inicial }: { inicial: { conectada: boolean; fiscal: Fiscal } }) {
  const t = useT();
  const [conectada, setConectada] = useState(inicial.conectada);
  const [token, setToken] = useState("");
  const [fiscal, setFiscal] = useState(inicial.fiscal);
  const [taxas, setTaxas] = useState(inicial.fiscal.taxas.join(", "));
  const [mensagem, setMensagem] = useState<{ erro: boolean; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function executar(acao: () => Promise<unknown>, sucesso: string, depois: () => void) {
    setMensagem(null);
    setOcupado(true);
    try {
      await acao();
      depois();
      setMensagem({ erro: false, texto: sucesso });
    } catch (falha) {
      setMensagem({ erro: true, texto: falha instanceof Error ? falha.message : t("Não foi possível salvar.") });
    } finally {
      setOcupado(false);
    }
  }

  function salvar(evento: FormEvent) {
    evento.preventDefault();
    const codigos = taxas.split(/[,;\s]+/).filter(Boolean).map(Number);
    if (codigos.some((n) => !Number.isInteger(n))) {
      setMensagem({ erro: true, texto: t("Os códigos de imposto são números separados por vírgula.") });
      return;
    }
    const corpo = { ...(token.trim() ? { token: token.trim() } : {}), fiscal: { ...fiscal, taxas: codigos } };
    void executar(
      () => apiClient.put(CAMINHO, corpo),
      t("Conexão salva."),
      () => {
        setToken("");
        setConectada(true);
      },
    );
  }

  return (
    <form onSubmit={salvar} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="mono-token">{t("Token do monobank")}</Label>
        <Input
          id="mono-token"
          type="password"
          autoComplete="new-password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          required={!conectada}
        />
        <p className="text-xs text-muted-foreground">
          {conectada
            ? t("O token está gravado cifrado. Deixe em branco para mantê-lo.")
            : t("O token de produção sai de web.monobank.ua; o de teste, de api.monobank.ua.")}
        </p>
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={fiscal.ativa} onChange={(e) => setFiscal({ ...fiscal, ativa: e.target.checked })} />
        {t("Emitir cupom fiscal (ПРРО)")}
      </label>
      <p className="text-xs text-muted-foreground">
        {t("Vale para o link de pagamento com cartão. Transferência por IBAN não passa por aqui.")}
      </p>

      <div className="flex flex-col gap-2">
        <Label htmlFor="mono-item">{t("Nome do item no pagamento")}</Label>
        <Input
          id="mono-item"
          value={fiscal.item_nome}
          onChange={(e) => setFiscal({ ...fiscal, item_nome: e.target.value })}
          required
        />
      </div>

      {fiscal.ativa ? (
        <>
          <div className="flex flex-col gap-2">
            <Label htmlFor="mono-codigo">{t("Código do item")}</Label>
            <Input
              id="mono-codigo"
              value={fiscal.item_codigo}
              onChange={(e) => setFiscal({ ...fiscal, item_codigo: e.target.value })}
              required
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="mono-taxas">{t("Códigos de imposto do Checkbox")}</Label>
            <Input id="mono-taxas" value={taxas} onChange={(e) => setTaxas(e.target.value)} />
          </div>
        </>
      ) : null}

      {mensagem ? (
        <p role={mensagem.erro ? "alert" : "status"} className={mensagem.erro ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
          {mensagem.texto}
        </p>
      ) : null}

      <div className="flex gap-3">
        <Button type="submit" disabled={ocupado}>
          {conectada ? t("Salvar") : t("Conectar monobank")}
        </Button>
        {conectada ? (
          <Button
            type="button"
            variant="outline"
            disabled={ocupado}
            onClick={() => void executar(() => apiClient.delete(CAMINHO), t("Conta desconectada."), () => setConectada(false))}
          >
            {t("Desconectar")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
