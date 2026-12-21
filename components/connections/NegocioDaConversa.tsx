"use client";

import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

type ModoDoCelular = "na_hora" | "quando_responder";

interface Negocio {
  conversa_nova_cria_negocio: boolean;
  conversa_pelo_celular_cria_negocio: ModoDoCelular;
}

/**
 * A leitura do interruptor num lugar só (#5142).
 *
 * O seletor do funil de entrada precisa do MESMO valor que o interruptor
 * mostra — e precisa reagir quando ele muda. Duas `useQuery` com a mesma
 * `queryKey` e a mesma `queryFn` compartilham o cache e o GET em voo, mas isso
 * só vale enquanto forem idênticas; por isso elas moram aqui, e não repetidas
 * em cada componente que lê o interruptor.
 */
export function useNegocioDaConversa(channelId: string) {
  const query = useQuery({
    queryKey: ["channel-negocio", channelId],
    queryFn: () => apiClient.get<{ data: Negocio }>(`/api/v1/channel-sessions/${channelId}/negocio-da-conversa`),
    refetchOnWindowFocus: false,
  });
  // Padrão do banco (`not null default true` e `not null default 'na_hora'`):
  // enquanto a rota não respondeu, a tela mostra o que a instalação antiga faz.
  return {
    ...query,
    ligado: query.data?.data.conversa_nova_cria_negocio ?? true,
    modoDoCelular: query.data?.data.conversa_pelo_celular_cria_negocio ?? ("na_hora" as ModoDoCelular),
  };
}

/**
 * O interruptor da #4670 no cartão da conexão: as conversas novas DESTE número
 * criam negócio no funil?
 *
 * Ligado é o estado de sempre, e o padrão vem do banco (`not null default
 * true`) — enquanto a rota não respondeu a tela mostra `true`, que é o que a
 * instalação antiga faz. A frase abaixo diz o que muda quando desliga, porque é
 * ali que a pessoa decide: sem ela, "não criar negócio" soa como "não atender".
 *
 * Ao lado, a opção da porta do celular (#6462): quando quem fala primeiro é o
 * operador pelo aparelho conectado, o card nasce na hora (`na_hora`, o padrão e
 * o comportamento de sempre) ou só quando o contato responder
 * (`quando_responder`, para prospecção ativa não encher a etapa de entrada de
 * quem nunca respondeu). A opção nova só faz sentido com o interruptor ligado:
 * desligado, nenhuma porta cria card, e ela fica desabilitada em vez de
 * escondida — é ali que o admin vê que a escolha existe e volta a valer quando
 * religar.
 *
 * Mesma porta e mesmo desenho do `ChannelAcervo` ao lado: a opção é POR CONEXÃO,
 * a gravação é auditada no servidor e a leitura é de admin.
 */
export function NegocioDaConversa({ channelId }: { channelId: string }) {
  const t = useT();
  const id = useId();
  const idCelular = useId();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState(false);
  const { ligado, modoDoCelular, ...query } = useNegocioDaConversa(channelId);
  const semLeitura = query.isFetching || query.isError;

  async function trocar(valor: boolean) {
    setBusy(true);
    setErro(false);
    try {
      await apiClient.patch<{ data: Negocio }>(`/api/v1/channel-sessions/${channelId}/negocio-da-conversa`, {
        conversa_nova_cria_negocio: valor,
      });
      qc.setQueryData(["channel-negocio", channelId], {
        data: { conversa_nova_cria_negocio: valor, conversa_pelo_celular_cria_negocio: modoDoCelular },
      });
      toast.success(t("Opção de negócio salva."));
    } catch {
      setErro(true);
      void query.refetch();
    } finally {
      setBusy(false);
    }
  }

  async function trocarModoDoCelular(modo: ModoDoCelular) {
    setBusy(true);
    setErro(false);
    try {
      await apiClient.patch<{ data: Negocio }>(`/api/v1/channel-sessions/${channelId}/negocio-da-conversa`, {
        conversa_pelo_celular_cria_negocio: modo,
      });
      qc.setQueryData(["channel-negocio", channelId], {
        data: { conversa_nova_cria_negocio: ligado, conversa_pelo_celular_cria_negocio: modo },
      });
      toast.success(t("Opção de negócio salva."));
    } catch {
      setErro(true);
      void query.refetch();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Switch
          id={id}
          checked={ligado}
          disabled={busy || semLeitura}
          onCheckedChange={(v) => void trocar(v)}
        />
        <Label htmlFor={id} className="cursor-pointer text-xs font-normal">
          {t("Conversas novas criam negócio no funil")}
        </Label>
      </div>
      {/* Leitura que falhou não é "ligado": mostrar o padrão aqui afirmaria um estado que ninguém leu. */}
      {query.isError ? (
        <p role="alert" className="text-[11px] text-destructive">
          {t("Não foi possível ler esta opção.")}
        </p>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          {ligado
            ? t("Ligado: cada conversa nova neste número abre um card no funil.")
            : t("Desligado: a conversa chega, o contato nasce, a IA atende — só o card não nasce. Criar o negócio à mão continua igual.")}
        </p>
      )}
      <div className="mt-1 flex flex-col gap-1">
        <Label htmlFor={idCelular} className="text-xs font-normal">
          {t("Conversa iniciada pelo celular")}
        </Label>
        <Select
          value={modoDoCelular}
          disabled={!ligado || busy || semLeitura}
          onValueChange={(v) => {
            if (v !== "na_hora" && v !== "quando_responder") return;
            void trocarModoDoCelular(v);
          }}
        >
          <SelectTrigger id={idCelular} className="h-8 w-full text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="na_hora">{t("Na hora (como hoje)")}</SelectItem>
            <SelectItem value="quando_responder">{t("Só quando o contato responder")}</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-[11px] text-muted-foreground">
          {!ligado
            ? t("Sem efeito enquanto a opção acima estiver desligada")
            : t("Na hora, a primeira fala do operador pelo celular já abre o card. Só quando o contato responder, a conversa fica no Inbox e o card nasce na resposta, na etapa de entrada.")}
        </p>
      </div>
      {erro && (
        <p role="alert" className="text-[11px] text-destructive">
          {t("Não foi possível guardar esta opção.")}
        </p>
      )}
    </div>
  );
}
