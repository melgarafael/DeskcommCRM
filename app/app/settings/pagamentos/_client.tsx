"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { copyToClipboard } from "@/lib/clipboard";
import { dataEHoraCompletas } from "@/lib/i18n/hora-curta";
import type { ContaNaTela, PassoManual } from "@/lib/pagamentos/conta";
import { CheckCircle, WarningOctagon } from "@/lib/ui/icons";

import { CobrancaPelaIa } from "./_cobranca-pela-ia";
import { PixDaEmpresa, usePixDaEmpresa } from "./_pix-da-empresa";

interface Leitura {
  conta: ContaNaTela | null;
  provedores: { id: string; nome: string }[];
  endereco_publico: boolean;
}
interface Conectada {
  conta: ContaNaTela;
  acao: "conectada" | "chave_trocada" | "conta_trocada";
  aviso_manual: PassoManual | null;
  mesma_conta_do_revendedor: boolean;
}
interface Conferida {
  conta: ContaNaTela | null;
  lida: boolean;
  aviso_manual: PassoManual | null;
}
const CHAVE = ["pagamentos", "conta"];
/** O que muda na tela de um meio para o outro. */
const MEIOS: Record<string, { painel: string; rotulo: string; ajuda: string; exemplo: string; avisoManual: string }> = {
  asaas: {
    painel: "https://www.asaas.com/customerApiAccessToken/index",
    rotulo: "Chave de API do Asaas",
    ajuda: "No Asaas, abra Integrações › Chaves de API, crie uma chave e cole aqui. Ela fica guardada cifrada.",
    exemplo: "$aact_…",
    avisoManual: "O Asaas não deixou cadastrar o aviso sozinho. Lá, abra Integrações › Webhooks, crie um aviso e copie os três valores abaixo. Eles só aparecem agora.",
  },
  pagarme: {
    painel: "https://id.pagar.me",
    rotulo: "Chave secreta do Pagar.me",
    ajuda: "No Pagar.me, abra Desenvolvimento › Chaves, copie a chave secreta e cole aqui. Ela fica guardada cifrada.",
    exemplo: "sk_…",
    avisoManual: "O Pagar.me só aceita o cadastro do aviso pelo painel. Lá, abra Webhooks, crie um com autenticação por usuário e senha e copie os valores abaixo. Eles só aparecem agora.",
  },
};

type Estado = "ok" | "falta" | "nao_lido";
interface Item {
  id: string;
  estado: Estado;
  titulo: string;
  detalhe: string | null;
  acao?: "chave" | "conferir";
}

export function ReceberPagamentos() {
  const t = useT();
  const locale = useLocaleDeData();
  const router = useRouter();
  const consultas = useQueryClient();
  const pix = usePixDaEmpresa();
  const [chave, setChave] = useState("");
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [troca, setTroca] = useState<{ nova: string; atual: string } | null>(null);
  const [nomeDigitado, setNomeDigitado] = useState("");
  const [manual, setManual] = useState<PassoManual | null>(null);
  const [mesmaConta, setMesmaConta] = useState(false);
  const [desconectando, setDesconectando] = useState(false);

  const leitura = useQuery({
    queryKey: CHAVE,
    queryFn: async () => (await apiClient.get<{ data: Leitura }>("/api/v1/pagamentos/conta")).data,
  });
  const guardar = (conta: ContaNaTela | null) => {
    consultas.setQueryData<Leitura>(CHAVE, (antes) => (antes ? { ...antes, conta } : antes));
    // O item Cobrar das conversas depende da conta: a sessão é relida.
    router.refresh();
  };

  const provedor = escolhido ?? leitura.data?.conta?.provedor ?? "asaas";

  const conectar = useMutation({
    mutationFn: async (confirmacao: string | null) =>
      (
        await apiClient.post<{ data: Conectada }>("/api/v1/pagamentos/conta", {
          provedor,
          chave: chave.trim(),
          ...(confirmacao ? { confirmacao } : {}),
        })
      ).data,
    onMutate: () => setErro(null),
    onSuccess: (r) => {
      setChave("");
      setTroca(null);
      setNomeDigitado("");
      setManual(r.aviso_manual);
      setMesmaConta(r.mesma_conta_do_revendedor);
      guardar(r.conta);
      toast.success(r.acao === "chave_trocada" ? t("Chave trocada.") : t("Conta conectada."));
    },
    onError: (e) => {
      if (!(e instanceof ApiError) || e.semEnvelope) return showApiError(e);
      if (e.code === "troca_de_conta_requer_confirmacao") {
        const mesma = troca !== null;
        setTroca({ nova: String(e.details?.conta_nova ?? ""), atual: String(e.details?.conta_atual ?? "") });
        if (mesma) setErro(t("O nome digitado não é o da conta nova."));
        return;
      }
      setErro(e.message);
    },
  });
  const conferir = useMutation({
    mutationFn: async () => (await apiClient.post<{ data: Conferida }>("/api/v1/pagamentos/conta/conferir", {})).data,
    onSuccess: (r) => {
      if (r.aviso_manual) setManual(r.aviso_manual);
      guardar(r.conta);
      if (r.lida) toast.success(t("Conferido agora."));
      else toast.warning(t("O meio de pagamento não respondeu. Tente de novo em alguns minutos."));
    },
    onError: showApiError,
  });
  const desconectar = useMutation({
    mutationFn: () => apiClient.delete("/api/v1/pagamentos/conta"),
    onSuccess: () => {
      setManual(null);
      setMesmaConta(false);
      guardar(null);
      toast.success(t("Conta desconectada. Ninguém cobra pela conversa até você conectar outra."));
    },
    onError: showApiError,
    onSettled: () => setDesconectando(false),
  });

  if (leitura.isPending) return <Skeleton className="h-64 w-full max-w-2xl" />;
  if (leitura.isError) {
    return (
      <div role="alert" className="space-y-2">
        <p className="text-sm text-error-fg">{t("Não consegui ler a conta de recebimento.")}</p>
        <Button size="sm" variant="outline" onClick={() => void leitura.refetch()}>{t("Tentar de novo")}</Button>
      </div>
    );
  }
  const { conta, provedores, endereco_publico } = leitura.data;
  const meio = MEIOS[provedor] ?? MEIOS.asaas!;
  const nomeDoMeio = provedores.find((x) => x.id === provedor)?.nome ?? provedor;
  const nomeDoConectado = conta?.nome_do_provedor ?? nomeDoMeio;
  const irParaAChave = () => {
    const campo = document.getElementById("chave-do-meio");
    campo?.scrollIntoView({ block: "center" });
    campo?.focus();
  };
  const p = conta?.prontidao ?? null;
  const itens: Item[] = [
    {
      id: "conta",
      estado: !conta ? "falta" : p?.chave === "falta" ? "falta" : "ok",
      titulo: conta ? t("Conta conectada: {conta}").replace("{conta}", conta.nome) : t("Conectar a conta"),
      detalhe: p?.chave === "falta" ? t("O meio de pagamento recusou a chave guardada. Troque a chave. O que já foi cobrado volta a ser conferido assim que a nova entrar.") : null,
      acao: "chave",
    },
    ...(conta
      ? ([
          // Só o Asaas deixa ler estes três: nos outros, "não consegui conferir" seria para sempre.
          ...(conta.provedor === "asaas" ? ([{
            id: "aprovada",
            estado: p?.conta_aprovada ?? "nao_lido",
            titulo: t("Conta aprovada para receber"),
            detalhe: p?.conta_aprovada === "falta" ? t("O Asaas ainda analisa seus dados. Veja no painel dele o que está pendente.") : null,
            acao: "conferir",
          },
          {
            id: "pix",
            estado: p?.chave_pix ?? "nao_lido",
            titulo: t("Pix pronto"),
            detalhe: p?.chave_pix === "falta" ? t("Cadastre uma chave Pix no painel do Asaas, em Pix, e confira de novo aqui.") : null,
            acao: "conferir",
          },
          {
            id: "limite",
            estado: p?.limite_diario ?? "nao_lido",
            titulo: t("Limite de cobranças do dia"),
            detalhe: p?.limite_diario === "falta" ? t("A conta atingiu o limite de hoje no Asaas. Amanhã volta sozinho.") : null,
            acao: "conferir",
          }] satisfies Item[]) : []),
          {
            id: "endereco",
            estado: endereco_publico ? "ok" : "falta",
            titulo: t("Endereço do sistema com https"),
            detalhe: endereco_publico ? null : t("Sem https o aviso de pagamento não chega. As cobranças continuam sendo conferidas de tempos em tempos, com atraso. Peça a quem cuida do servidor."),
          },
          ...(endereco_publico
            ? [
                {
                  id: "aviso",
                  // Cadastro à mão só se prova quando o primeiro aviso chega.
                  estado: p?.aviso === "ok" || (p?.aviso === "manual" && conta.ultimo_aviso_em) ? "ok" : p?.aviso === "nao_lido" ? "nao_lido" : "falta",
                  titulo: t("Aviso de pagamento"),
                  detalhe: conta.ultimo_aviso_em
                    ? t("Último aviso recebido em {quando}").replace("{quando}", dataEHoraCompletas(conta.ultimo_aviso_em, locale))
                    : p?.aviso === "ok"
                      ? t("Cadastrado. Nenhum aviso recebido ainda.")
                      : p?.aviso === "manual"
                        ? t("Falta cadastrar o aviso no painel do {meio}. Se você já cadastrou, espere o primeiro pagamento: conferir de novo gera valores novos, e os antigos param de valer.").replace("{meio}", nomeDoConectado)
                        : t("O {meio} ainda não está avisando este sistema. Enquanto isso, os pagamentos aparecem com atraso.").replace("{meio}", nomeDoConectado),
                  acao: "conferir",
                } satisfies Item,
              ]
            : []),
        ] satisfies Item[])
      : []),
  ];
  const primeiraPendente = itens.find((i) => i.estado === "falta")?.id;

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {conta?.modo === "teste" && (
        <p className="rounded-md bg-warning-bg p-3 text-sm text-warning-fg" data-testid="faixa-de-teste">
          {t("Conta de teste: nenhum pagamento é real. Para cobrar de verdade, cole a chave da sua conta de produção.")}
        </p>
      )}
      {!conta && !endereco_publico && (
        <p role="note" className="rounded-md border border-border p-3 text-sm">
          {t("Este sistema ainda não tem um endereço com https. Dá para conectar, mas o aviso de pagamento não chega: os pagos só aparecem na conferência periódica.")}
        </p>
      )}
      {mesmaConta && (
        <p role="note" className="rounded-md border border-border p-3 text-sm">
          {t("Esta é a mesma conta que cobra a assinatura do sistema. Funciona, mas os avisos de clientes chegam misturados. Prefira uma conta só para os clientes.")}
        </p>
      )}

      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{t("O que falta para cobrar")}</h2>
          {conta && (
            <Button size="sm" variant="ghost" disabled={conferir.isPending} onClick={() => conferir.mutate()}>
              {conferir.isPending ? t("Conferindo…") : t("Conferir agora")}
            </Button>
          )}
        </div>
        <ul className="divide-y divide-border" data-testid="prontidao">
          {itens.map((i) => (
            <li key={i.id} data-item={i.id} data-estado={i.estado} className="flex flex-wrap items-start gap-3 py-3">
              {i.estado === "ok" ? (
                <CheckCircle size={20} weight="fill" className="mt-0.5 shrink-0 text-success-fg" aria-hidden />
              ) : (
                <WarningOctagon size={20} weight={i.estado === "falta" ? "fill" : "regular"} className="mt-0.5 shrink-0 text-warning-fg" aria-hidden />
              )}
              <div className="min-w-0 flex-1">
                <p className="wrap-anywhere text-sm font-medium">
                  {i.titulo}
                  <span className="sr-only">: {i.estado === "ok" ? t("pronto") : i.estado === "falta" ? t("falta") : t("não conferido")}</span>
                </p>
                {i.detalhe && <p className="text-xs text-text-muted">{i.detalhe}</p>}
                {i.estado === "nao_lido" && <p className="text-xs text-text-muted">{t("Não consegui conferir.")}</p>}
              </div>
              {i.id === primeiraPendente && i.acao && (
                <Button size="sm" className="pointer-coarse:min-h-11" disabled={conferir.isPending} onClick={i.acao === "chave" ? irParaAChave : () => conferir.mutate()}>
                  {t("Fazer agora")}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {conta && !primeiraPendente && (
          <p className="mt-3 text-sm">
            {t("Tudo pronto. Abra uma conversa, toque no + ao lado da mensagem e escolha Cobrar.")}{" "}
            <Link className="underline underline-offset-4" href="/app/inbox">{t("Ir para as conversas")}</Link>
          </p>
        )}
      </Card>

      {manual && <PassoManualDoAviso passo={manual} nome={nomeDoConectado} instrucao={t((MEIOS[conta?.provedor ?? provedor] ?? meio).avisoManual)} />}

      {(conta || pix.data) && <CobrancaPelaIa />}

      <Card className="space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">{conta ? t("Trocar a chave ou a conta") : t("Conectar o {meio}").replace("{meio}", nomeDoMeio)}</h2>
          {conta && <Badge variant={conta.modo === "producao" ? "success" : "warning"}>{conta.modo === "producao" ? t("Produção") : t("Teste")}</Badge>}
        </div>
        {conta && (
          <p className="text-sm text-text-muted">
            {t("Em uso: {conta}, chave terminada em {final}.").replace("{conta}", conta.nome).replace("{final}", conta.last4)}
          </p>
        )}
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (chave.trim().length >= 10) conectar.mutate(null);
          }}
        >
          <Field label={t("Meio de pagamento")}>
            <select
              id="meio-de-pagamento"
              className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm"
              value={provedor}
              onChange={(e) => {
                setEscolhido(e.target.value);
                setChave("");
                setErro(null);
              }}
            >
              {provedores.map((x) => (
                <option key={x.id} value={x.id}>{x.nome}</option>
              ))}
            </select>
          </Field>
          <Field
            label={t(meio.rotulo)}
            error={troca ? undefined : (erro ?? undefined)}
            description={t(meio.ajuda)}
          >
            <Input id="chave-do-meio" type="password" autoComplete="off" spellCheck={false} maxLength={300} placeholder={meio.exemplo} value={chave} onChange={(e) => setChave(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={chave.trim().length < 10 || conectar.isPending}>
              {conectar.isPending ? t("Conferindo…") : conta ? t("Trocar") : t("Conectar")}
            </Button>
            <Button asChild variant="outline">
              <a href={meio.painel} target="_blank" rel="noopener noreferrer">{t("Abrir o {meio}").replace("{meio}", nomeDoMeio)}</a>
            </Button>
          </div>
        </form>
        {conta && (
          <Button variant="ghost" className="w-fit text-error-fg" onClick={() => setDesconectando(true)}>{t("Desconectar a conta")}</Button>
        )}
      </Card>

      <PixDaEmpresa />

      <AlertDialog open={troca !== null} onOpenChange={(aberto) => !aberto && !conectar.isPending && (setTroca(null), setErro(null), setNomeDigitado(""))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("O dinheiro vai mudar de conta")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Hoje você recebe em {atual}. Com esta chave, as próximas cobranças caem em {nova}. As já enviadas continuam na conta atual.")
                .replace("{atual}", troca?.atual ?? "")
                .replace("{nova}", troca?.nova ?? "")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Field label={t("Digite o nome da conta nova: {nova}").replace("{nova}", troca?.nova ?? "")} error={erro ?? undefined}>
            <Input id="nome-da-conta-nova" autoComplete="off" value={nomeDigitado} onChange={(e) => setNomeDigitado(e.target.value)} />
          </Field>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={conectar.isPending}>{t("Voltar")}</AlertDialogCancel>
            <Button disabled={nomeDigitado.trim() === "" || conectar.isPending} onClick={() => conectar.mutate(nomeDigitado.trim())}>{t("Mudar de conta")}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={desconectando} onOpenChange={(aberto) => !desconectar.isPending && setDesconectando(aberto)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Desconectar a conta?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Ninguém consegue criar cobrança nova. As já enviadas continuam valendo e sendo conferidas.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={desconectar.isPending}>{t("Voltar")}</AlertDialogCancel>
            <Button variant="destructive" disabled={desconectar.isPending} onClick={() => desconectar.mutate()}>{t("Desconectar")}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Quando o gateway não deixa cadastrar por API. O segredo aparece uma vez: quem o perder confere de novo e recebe outro. */
function PassoManualDoAviso({ passo, nome, instrucao }: { passo: PassoManual; nome: string; instrucao: string }) {
  const t = useT();
  async function copiar(valor: string) {
    if (await copyToClipboard(valor)) toast.success(t("Copiado."));
    else toast.error(t("Não consegui copiar. Selecione o texto e copie à mão."));
  }
  const campos = [
    { rotulo: t("Endereço"), valor: passo.url },
    ...(passo.usuario ? [{ rotulo: t("Usuário"), valor: passo.usuario }] : []),
    { rotulo: passo.usuario ? t("Senha") : t("Token de autenticação"), valor: passo.segredo },
    { rotulo: t("Eventos"), valor: passo.eventos.join(", ") },
  ];
  return (
    <Card className="space-y-3 border-warning-fg p-4" data-testid="passo-manual">
      <h2 className="text-base font-semibold">{t("Falta um passo no {meio}").replace("{meio}", nome)}</h2>
      <p className="text-sm">{instrucao}</p>
      {campos.map((c) => (
        <div key={c.rotulo} className="space-y-1">
          <p className="text-xs font-medium">{c.rotulo}</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 break-all rounded-md bg-muted px-2 py-1 text-xs">{c.valor}</code>
            <Button size="sm" variant="outline" onClick={() => void copiar(c.valor)}>{t("Copiar")}</Button>
          </div>
        </div>
      ))}
    </Card>
  );
}
