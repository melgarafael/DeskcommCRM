"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";

interface ProxyNaTela {
  endereco: string;
  scheme: string;
  servidor: string;
  usuario: string | null;
  tem_senha: boolean;
}

/** A última saída MEDIDA (#4916, F5): IP, cidade e quando. Lida, nunca calculada aqui. */
interface SaidaNaTela {
  ip: string;
  cidade: string | null;
  uf: string | null;
  pais: string | null;
  em: string;
}

interface EstadoDoProxy {
  proprio: ProxyNaTela | null;
  padrao_da_empresa: ProxyNaTela | null;
  efetivo: ProxyNaTela | null;
  origem: "numero" | "empresa" | null;
  /** `null` = este número ainda não teve a saída medida. */
  saida?: SaidaNaTela | null;
  aplicado?: boolean;
  motivo?: "working_sem_confirmacao" | "transporte_indisponivel" | "sessao_nao_aplicou" | null;
}

/**
 * O motivo que a rota devolve vira uma frase — uma por ramo, com o literal
 * dentro de `t()`. A chave montada em runtime (ou sobre variável) sairia sempre
 * em português: o guarda de i18n reprova, e com razão.
 */
function mensagemDoMotivo(motivo: string | null, t: (texto: string) => string): string | null {
  switch (motivo) {
    case "sem_proxy":
      return t("Este número não tem proxy de saída configurado, nem próprio nem padrão da empresa.");
    case "esquema_nao_testavel":
      return t("Só é possível testar proxy http ou https.");
    case "identidade_indisponivel":
      return t("Não foi possível medir a saída: a instalação não alcançou o serviço de eco de IP.");
    case "proxy_indisponivel":
      return t("O proxy não respondeu.");
    case "proxy_recusou":
      return t("O proxy recusou a credencial.");
    case "resposta_invalida":
      return t("O proxy respondeu algo que não é um endereço de saída.");
    case "nao_passou_pelo_proxy":
      return t("O tráfego não saiu pelo proxy: o IP observado é o desta instalação.");
    case "destino_recusado":
      return t("O proxy de saída configurado para este número não pôde ser usado. Confira o endereço em Conexões.");
    default:
      return null;
  }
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
  const [medindo, setMedindo] = useState(false);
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

  /**
   * Mede a saída de verdade (#4916, F3): o servidor faz a chamada de identidade
   * direto e pelo proxy e reprova quando as duas dão o mesmo IP. A tela não
   * decide nada — mostra o que voltou, ou o motivo exato da recusa.
   */
  async function testar() {
    setMedindo(true);
    setErro(null);
    try {
      await apiClient.post(`/api/v1/channel-sessions/${channelId}/proxy/teste`, {});
      await query.refetch();
      toast.success(t("Saída medida pelo proxy."));
    } catch (e) {
      const motivo = e instanceof ApiError && typeof e.details?.motivo === "string" ? e.details.motivo : null;
      const frase = mensagemDoMotivo(motivo, t);
      setErro(frase ?? (e instanceof Error ? e.message : t("A verificação da saída não foi concluída.")));
    } finally {
      setMedindo(false);
    }
  }

  const saida = estado?.saida ?? null;
  const rotuloDaSaida = saida
    ? `${t("Saída medida:")} ${saida.ip} · ${saida.cidade ?? t("cidade não identificada")}${saida.uf ? `/${saida.uf}` : ""}${saida.em ? ` · ${new Date(saida.em).toLocaleString()}` : ""}`
    : t("Saída ainda não medida. Use \"Testar proxy\".");

  return (
    <details className="rounded-md border p-2 text-xs">
      <summary className="cursor-pointer font-normal">{t("Proxy de saída")}</summary>
      <p className="mt-2 text-[11px] text-muted-foreground">{origem}</p>
      {estado?.efetivo && (
        <p className="mt-1 text-[11px] text-muted-foreground">
          {`${estado.efetivo.endereco}${estado.efetivo.usuario ? ` (${estado.efetivo.usuario})` : ""}${estado.efetivo.tem_senha ? ` · ${t("senha guardada")}` : ""}`}
        </p>
      )}
      {estado?.efetivo && (
        <p className="mt-1 text-[11px] text-muted-foreground" data-testid={`saida-do-proxy-${channelId}`}>
          {rotuloDaSaida}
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
          {estado?.efetivo && (
            <Button variant="outline" size="sm" disabled={medindo} onClick={() => void testar()}>
              {medindo ? t("Testando…") : t("Testar proxy")}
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
