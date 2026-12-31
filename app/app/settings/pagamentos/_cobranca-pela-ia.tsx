"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CheckboxField } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { AjustesDePagamento } from "@/lib/pagamentos/ajustes";

interface Agente {
  id: string;
  nome: string;
  cobra: boolean;
  freado: boolean;
}
interface Leitura {
  ajustes: AjustesDePagamento;
  texto_padrao: string;
  texto_padrao_do_lembrete: string;
  /** Dos últimos 90 dias. */
  lembretes: { enviados: number; cruzaram: number };
  agentes: Agente[];
}
const CHAVE = ["pagamentos", "ia"];

/** Quais agentes cobram, com que prazo, e o que o cliente recebe depois de pagar. */
export function CobrancaPelaIa() {
  const t = useT();
  const leitura = useQuery({ queryKey: CHAVE, queryFn: async () => (await apiClient.get<{ data: Leitura }>("/api/v1/pagamentos/ia")).data });
  if (leitura.isPending) return <Skeleton className="h-48 w-full" />;
  if (leitura.isError) {
    return (
      <div role="alert" className="space-y-2">
        <p className="text-sm text-error-fg">{t("Não consegui ler como a IA cobra.")}</p>
        <Button size="sm" variant="outline" onClick={() => void leitura.refetch()}>{t("Tentar de novo")}</Button>
      </div>
    );
  }
  return (
    <>
      <Agentes agentes={leitura.data.agentes} />
      <Ajustes leitura={leitura.data} />
    </>
  );
}

function Agentes({ agentes }: { agentes: Agente[] }) {
  const t = useT();
  const consultas = useQueryClient();
  const mudar = useMutation({
    mutationFn: (v: { agente_id: string; acao: "ligar" | "desligar" | "religar" }) => apiClient.post("/api/v1/pagamentos/ia", v),
    onSuccess: (_r, v) => toast.success(v.acao === "desligar" ? t("Este agente não cobra mais.") : t("Pronto. Vale a partir da próxima mensagem.")),
    onError: showApiError,
    onSettled: () => void consultas.invalidateQueries({ queryKey: CHAVE }),
  });
  return (
    <Card className="space-y-3 p-4" data-testid="agentes-que-cobram">
      <h2 className="text-base font-semibold">{t("Quais agentes podem cobrar?")}</h2>
      <p className="text-sm text-text-muted">
        {t("O agente cobra sozinho só o que tem preço no catálogo ou uma proposta que o cliente aceitou. Valor combinado na conversa vira sugestão, e alguém da equipe confirma.")}
      </p>
      {agentes.length === 0 ? (
        <p className="text-sm">
          {t("Nenhum agente no ar ainda.")}{" "}
          <Link className="underline underline-offset-4" href="/app/ai/agents">{t("Abrir os agentes")}</Link>
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {agentes.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 py-3">
              <div className="min-w-0 flex-1">
                <p className="wrap-anywhere text-sm font-medium">{a.nome}</p>
                <p className="text-xs text-text-muted">
                  {!a.cobra ? t("Não cobra") : a.freado ? t("Só sugere: a equipe cancelou várias cobranças dele.") : t("Cobra pela conversa")}
                </p>
              </div>
              {a.cobra && a.freado && (
                <Button size="sm" className="pointer-coarse:min-h-11" disabled={mudar.isPending} onClick={() => mudar.mutate({ agente_id: a.id, acao: "religar" })}>
                  {t("Deixar cobrar de novo")}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="pointer-coarse:min-h-11"
                disabled={mudar.isPending}
                aria-label={(a.cobra ? t("Tirar a cobrança de {agente}") : t("Permitir que {agente} cobre")).replace("{agente}", a.nome)}
                onClick={() => mudar.mutate({ agente_id: a.id, acao: a.cobra ? "desligar" : "ligar" })}
              >
                {a.cobra ? t("Tirar") : t("Permitir")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-text-muted">{t("Permitir ou tirar publica o agente na hora, igual ao que está no ar. Um rascunho aberto não muda: ajuste a capacidade nele também.")}</p>
    </Card>
  );
}

function Ajustes({ leitura }: { leitura: Leitura }) {
  const { ajustes, lembretes } = leitura;
  const t = useT();
  const consultas = useQueryClient();
  const [prazo, setPrazo] = useState(String(ajustes.prazo_dias));
  const [avisar, setAvisar] = useState(ajustes.avisar_cliente);
  const [texto, setTexto] = useState(ajustes.texto_do_aviso);
  const [lembrar, setLembrar] = useState(ajustes.lembrar_cliente);
  const [lembrete, setLembrete] = useState(ajustes.texto_do_lembrete);
  const dias = /^\d{1,2}$/.test(prazo.trim()) ? Number(prazo) : -1;
  const valido = dias >= 0 && dias <= 30;
  const salvar = useMutation({
    mutationFn: () => 
      apiClient.patch("/api/v1/pagamentos/ia", {
        prazo_dias: dias,
        avisar_cliente: avisar,
        texto_do_aviso: texto.trim(),
        lembrar_cliente: lembrar,
        texto_do_lembrete: lembrete.trim(),
      }),
    onSuccess: () => toast.success(t("Ajustes salvos.")),
    onError: showApiError,
    onSettled: () => void consultas.invalidateQueries({ queryKey: CHAVE }),
  });
  return (
    <Card className="p-4">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (valido) salvar.mutate();
        }}
      >
        <h2 className="text-base font-semibold">{t("Prazo e mensagens ao cliente")}</h2>
        <Field
          label={t("Dias para pagar o que a IA cobrou")}
          error={valido ? undefined : t("Use de 0 a 30 dias.")}
          description={t("0 é no mesmo dia. Passou do prazo, a cobrança encerra sozinha. A do Pix com a chave da empresa fica aberta até alguém marcar.")}
        >
          <Input id="prazo-da-ia" type="number" min={0} max={30} className="max-w-28" value={prazo} onChange={(e) => setPrazo(e.target.value)} />
        </Field>
        <CheckboxField
          id="avisar-o-cliente"
          checked={avisar}
          onChange={(e) => setAvisar(e.target.checked)}
          label={t("Avisar o cliente quando o pagamento for conferido")}
        />
        {avisar && (
          <Field label={t("O que ele recebe")} description={t("Vazio usa o texto do sistema. {valor} e {descricao} são trocados pelos da cobrança.")}>
            <Textarea id="texto-do-aviso" rows={2} maxLength={500} placeholder={leitura.texto_padrao} value={texto} onChange={(e) => setTexto(e.target.value)} />
          </Field>
        )}
        <CheckboxField
          id="lembrar-o-cliente"
          checked={lembrar}
          onChange={(e) => setLembrar(e.target.checked)}
          label={t("Lembrar o cliente na véspera e no dia do vencimento")}
        />
        {lembrar && (
          <Field
            label={t("Texto do lembrete")}
            description={t("Vazio usa o texto do sistema. {valor}, {descricao} e {dia} são trocados pelos da cobrança. O link e o código Pix entram sozinhos. Sai a partir das 9h, só se a cobrança continua sem pagar.")}
          >
            <Textarea id="texto-do-lembrete" rows={2} maxLength={500} placeholder={leitura.texto_padrao_do_lembrete} value={lembrete} onChange={(e) => setLembrete(e.target.value)} />
          </Field>
        )}
        {lembretes.enviados > 0 && (
          <p className="text-xs text-text-muted" data-testid="contagem-de-lembretes">
            {t("Nos últimos 90 dias: {enviados} lembretes enviados, {cruzaram} cruzaram com o pagamento.")
              .replace("{enviados}", String(lembretes.enviados))
              .replace("{cruzaram}", String(lembretes.cruzaram))}
          </p>
        )}
        <Button type="submit" disabled={!valido || salvar.isPending}>{salvar.isPending ? t("Salvando…") : t("Salvar")}</Button>
      </form>
    </Card>
  );
}
