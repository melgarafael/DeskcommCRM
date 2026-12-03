"use client";

import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import {
  MAX_ENTRADAS_IGNORADAS,
  MAX_TEXTO_DA_ENTRADA,
  mensagensDoAparelhoIgnoradasUpdateSchema,
  type EntradaIgnorada,
  type ModoDeCasamento,
} from "@/lib/channels/mensagens-do-aparelho-ignoradas";

interface Lista {
  ignorar: EntradaIgnorada[];
}

/**
 * "MENSAGENS DO CELULAR A IGNORAR" — o cartão do número no WhatsApp.
 *
 * Quando outro sistema está ligado ao MESMO celular e manda um aviso automático (ex.: "recebemos
 * seu contato…"), a IA lia aquilo como "uma pessoa assumiu" e se calava antes de responder. Os
 * textos desta lista não contam como pessoa: a IA segue respondendo, e a mensagem continua na
 * conversa (como "Automação"). A regra e a limitação aceita estão em
 * `lib/channels/mensagens-do-aparelho-ignoradas.ts` — o schema daqui é o MESMO da rota.
 */
export function ChannelAparelhoIgnorado({ channelId }: { channelId: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: ["channel-aparelho-ignorado", channelId],
    queryFn: () => apiClient.get<{ data: Lista }>(`/api/v1/channel-sessions/${channelId}/mensagens-do-aparelho-ignoradas`),
    refetchOnWindowFocus: !open,
  });
  const n = query.data?.data?.ignorar?.length;
  return (
    <div className="flex flex-col items-start gap-2">
      {n !== undefined && (
        <p className="text-xs text-muted-foreground">
          {n === 0
            ? t("Nenhuma mensagem do celular é ignorada pela IA.")
            : n === 1
              ? t("1 mensagem do celular é ignorada pela IA.")
              : `${n} ${t("mensagens do celular são ignoradas pela IA.")}`}
        </p>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setOpen(true);
          void query.refetch();
        }}
      >
        {t("Mensagens do celular a ignorar")}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="flex w-full flex-col gap-6 overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{t("Mensagens do celular a ignorar")}</SheetTitle>
            <SheetDescription>
              {t("Textos que o celular conectado manda sozinho, como o aviso de outro sistema ligado ao mesmo número, e que não devem calar a IA.")}
            </SheetDescription>
          </SheetHeader>
          {query.isFetching ? (
            <p role="status">{t("Carregando…")}</p>
          ) : query.isError ? (
            <div className="flex flex-col gap-3" role="alert">
              <p>{t("Não foi possível carregar a lista.")}</p>
              <Button variant="outline" onClick={() => void query.refetch()}>
                {t("Tentar novamente")}
              </Button>
            </div>
          ) : open && query.data ? (
            <Formulario channelId={channelId} inicial={query.data.data.ignorar} onClose={() => setOpen(false)} />
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Formulario({ channelId, inicial, onClose }: { channelId: string; inicial: EntradaIgnorada[]; onClose: () => void }) {
  const t = useT();
  const id = useId();
  const qc = useQueryClient();
  const [linhas, setLinhas] = useState<EntradaIgnorada[]>(inicial);
  const [erro, setErro] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const listaCheia = linhas.length >= MAX_ENTRADAS_IGNORADAS;
  const mudar = (i: number, parte: Partial<EntradaIgnorada>) => {
    setErro(null);
    setLinhas((atual) => atual.map((l, j) => (j === i ? { ...l, ...parte } : l)));
  };

  async function salvar() {
    // Linha em branco é "ainda não escrevi": sai sem reclamar, em vez de bloquear o salvar.
    const preenchidas = linhas.filter((l) => l.texto.trim() !== "");
    const parsed = mensagensDoAparelhoIgnoradasUpdateSchema.safeParse({ ignorar: preenchidas });
    if (!parsed.success) {
      setErro(t(parsed.error.issues[0]?.message ?? "Confira os textos da lista."));
      return;
    }
    setBusy(true);
    setErro(null);
    try {
      const salvo = await apiClient.patch<{ data: Lista }>(
        `/api/v1/channel-sessions/${channelId}/mensagens-do-aparelho-ignoradas`,
        parsed.data,
      );
      qc.setQueryData(["channel-aparelho-ignorado", channelId], salvo);
      toast.success(t("Lista atualizada."));
      onClose();
    } catch {
      setErro(t("Não foi possível salvar a lista. Reabra este painel para conferir."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">
        {t("Quando o celular conectado envia uma mensagem com um destes textos, a IA continua respondendo. A mensagem fica na conversa, identificada como automação.")}
      </p>
      <p className="text-sm text-muted-foreground">
        {t("Maiúsculas, espaços e quebras de linha não fazem diferença na comparação.")}
      </p>

      {linhas.length === 0 && (
        <p className="text-sm">{t("Lista vazia: toda mensagem enviada pelo celular pausa a IA, como sempre.")}</p>
      )}

      <ul className="flex flex-col gap-4">
        {linhas.map((linha, i) => (
          <li key={i} className="flex flex-col gap-2 rounded-md border p-3">
            <Label htmlFor={`${id}-texto-${i}`}>{t("Texto")}</Label>
            <Textarea
              id={`${id}-texto-${i}`}
              rows={3}
              maxLength={MAX_TEXTO_DA_ENTRADA}
              value={linha.texto}
              disabled={busy}
              placeholder={t("Ex.: Acabamos de receber seu contato")}
              onChange={(e) => mudar(i, { texto: e.target.value })}
            />
            <Label htmlFor={`${id}-modo-${i}`}>{t("Como comparar")}</Label>
            <select
              id={`${id}-modo-${i}`}
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={linha.modo}
              disabled={busy}
              onChange={(e) => mudar(i, { modo: e.target.value as ModoDeCasamento })}
            >
              <option value="contem">{t("A mensagem contém o texto")}</option>
              <option value="regex">{t("Expressão regular")}</option>
            </select>
            <div>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setErro(null);
                  setLinhas((atual) => atual.filter((_, j) => j !== i));
                }}
              >
                {t("Remover")}
              </Button>
            </div>
          </li>
        ))}
      </ul>

      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || listaCheia}
          onClick={() => setLinhas((atual) => [...atual, { texto: "", modo: "contem" }])}
        >
          {t("Adicionar mensagem")}
        </Button>
      </div>

      <p className="text-sm text-muted-foreground">
        {t("Atenção: se uma pessoa digitar esse trecho no celular, a mensagem dela também será ignorada. Use um texto específico, não uma saudação comum.")}
      </p>

      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void salvar()}>
          {busy ? t("Salvando…") : t("Salvar lista")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {t("Cancelar")}
        </Button>
      </div>
    </div>
  );
}
