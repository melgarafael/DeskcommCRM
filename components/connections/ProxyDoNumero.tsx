"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

interface ProxyNaTela {
  endereco: string;
  scheme: string;
  servidor: string;
  usuario: string | null;
  tem_senha: boolean;
}

interface EstadoDoProxy {
  proprio: ProxyNaTela | null;
  padrao_da_empresa: ProxyNaTela | null;
  efetivo: ProxyNaTela | null;
  origem: "numero" | "empresa" | null;
  aplicado?: boolean;
  motivo?: "working_sem_confirmacao" | "transporte_indisponivel" | "sessao_nao_aplicou" | null;
}

/**
 * O PROXY DE SAÍDA DESTE NÚMERO (#4916, F1). Sem proxy próprio, o número herda
 * o padrão da empresa — a tela diz qual dos dois está valendo, para ninguém
 * achar que configurou um IP e continua saindo pelo da VPS.
 *
 * `WORKING` só é reconfigurado com a caixa de confirmação marcada: o PUT do
 * transporte para e sobe a sessão ("it will be stopped and started with the new
 * configuration"), e um número atendendo não cai por causa de um salvamento
 * distraído. Sem a confirmação, a escolha fica gravada e vale na próxima
 * reconexão.
 */
export function ProxyDoNumero({ channelId, status }: { channelId: string; status: string }) {
  const t = useT();
  const [endereco, setEndereco] = useState("");
  const [usuario, setUsuario] = useState("");
  const [senha, setSenha] = useState("");
  const [confirmar, setConfirmar] = useState(false);
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["channel-proxy", channelId],
    queryFn: () => apiClient.get<{ data: EstadoDoProxy }>(`/api/v1/channel-sessions/${channelId}/proxy`),
    refetchOnWindowFocus: false,
  });
  const estado = query.data?.data ?? null;
  const working = status === "WORKING";

  async function salvar() {
    setBusy(true);
    setErro(null);
    try {
      const res = await apiClient.patch<{ data: EstadoDoProxy }>(`/api/v1/channel-sessions/${channelId}/proxy`, {
        endereco,
        usuario: usuario || null,
        ...(senha ? { senha } : {}),
        confirmar_reconexao: confirmar,
      });
      setEndereco("");
      setUsuario("");
      setSenha("");
      setConfirmar(false);
      await query.refetch();
      toast.success(res.data.aplicado === false
        ? t("Proxy salvo. Vale na próxima reconexão deste número.")
        : t("Proxy do número salvo e aplicado."));
    } catch (e) {
      setErro(e instanceof Error ? e.message : t("Não foi possível salvar o proxy deste número."));
    } finally {
      setBusy(false);
    }
  }

  async function remover() {
    setBusy(true);
    setErro(null);
    try {
      const res = await apiClient.patch<{ data: EstadoDoProxy }>(`/api/v1/channel-sessions/${channelId}/proxy`, {
        remover: true,
        confirmar_reconexao: confirmar,
      });
      setConfirmar(false);
      await query.refetch();
      toast.success(res.data.aplicado === false
        ? t("Proxy próprio removido. Vale na próxima reconexão deste número.")
        : t("Proxy próprio removido."));
    } catch (e) {
      setErro(e instanceof Error ? e.message : t("Não foi possível remover o proxy deste número."));
    } finally {
      setBusy(false);
    }
  }

  const origem = estado?.origem === "numero"
    ? t("Este número usa o proxy próprio.")
    : estado?.origem === "empresa"
      ? t("Sem proxy próprio: este número usa o padrão da empresa.")
      : t("Sem proxy configurado: este número sai pelo IP público desta instalação.");

  return (
    <details className="rounded-md border p-2 text-xs">
      <summary className="cursor-pointer font-normal">{t("Proxy de saída")}</summary>
      <p className="mt-2 text-[11px] text-muted-foreground">{origem}</p>
      {estado?.efetivo && (
        <p className="mt-1 text-[11px] text-muted-foreground">
          {`${estado.efetivo.endereco}${estado.efetivo.usuario ? ` (${estado.efetivo.usuario})` : ""}${estado.efetivo.tem_senha ? ` · ${t("senha guardada")}` : ""}`}
        </p>
      )}
      {query.isError && <p role="alert" className="mt-2 text-[11px] text-destructive">{t("Não foi possível ler o proxy deste número.")}</p>}
      <div className="mt-2 grid gap-2">
        <div>
          <Label htmlFor={`proxy-${channelId}-endereco`}>{t("Endereço")}</Label>
          <Input
            id={`proxy-${channelId}-endereco`}
            value={endereco}
            onChange={(e) => setEndereco(e.target.value)}
            placeholder={estado?.proprio?.endereco ?? "http://198.51.100.10:3128"}
            autoComplete="off"
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <Label htmlFor={`proxy-${channelId}-usuario`}>{t("Usuário (opcional)")}</Label>
            <Input id={`proxy-${channelId}-usuario`} value={usuario} onChange={(e) => setUsuario(e.target.value)} autoComplete="off" />
          </div>
          <div>
            <Label htmlFor={`proxy-${channelId}-senha`}>{t("Senha (opcional)")}</Label>
            <Input
              id={`proxy-${channelId}-senha`}
              type="password"
              value={senha}
              onChange={(e) => setSenha(e.target.value)}
              placeholder={estado?.proprio?.tem_senha ? t("senha guardada") : ""}
              autoComplete="new-password"
            />
          </div>
        </div>
        {working && (
          <label className="flex items-start gap-2 text-[11px]">
            <input type="checkbox" checked={confirmar} onChange={(e) => setConfirmar(e.target.checked)} className="mt-0.5" />
            <span>{t("Reconectar agora para aplicar. A conexão fica alguns segundos fora do ar.")}</span>
          </label>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy || !endereco.trim()} onClick={() => void salvar()}>
            {t("Salvar proxy")}
          </Button>
          {estado?.proprio && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void remover()}>
              {t("Remover proxy próprio")}
            </Button>
          )}
        </div>
        {working && !confirmar && (
          <p className="text-[11px] text-muted-foreground">
            {t("Salvar sem marcar a caixa não derruba o número: a troca vale na próxima reconexão.")}
          </p>
        )}
        <p className="text-[11px] text-muted-foreground">
          {t("O proxy vale para as mensagens do WhatsApp. As ligações saem por outro caminho e não mudam.")}
        </p>
      </div>
      {erro && <p role="alert" className="mt-2 text-[11px] text-destructive">{erro}</p>}
    </details>
  );
}
