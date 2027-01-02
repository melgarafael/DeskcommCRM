"use client";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { useVoiceAgents } from "@/hooks/ai/useVoiceAgents";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { QUEM_ATENDE, type QuemAtende } from "@/lib/schemas/ramais";
import type { RamalNaTela } from "@/lib/voip/ramais/guardar";

const SITUACAO: Record<RamalNaTela["situacao"], string> = {
  pendente: "Conectando ao PABX…",
  conectado: "Conectado ao PABX",
  recusado: "O PABX recusou o usuário ou a senha. Corrija e salve de novo.",
  sem_resposta: "O PABX não respondeu. Nova tentativa a cada minuto.",
  fora_do_crm: "Fora do PABX. Conecta sozinho com o CRM aberto.",
};

export function SituacaoDoRamal({ ramal }: { ramal: RamalNaTela }) {
  const t = useT();
  if (!ramal.is_active) return <span className="text-sm text-muted-foreground">{t("Desligado")}</span>;
  return (
    <span
      data-testid="situacao-do-ramal"
      data-situacao={ramal.situacao}
      className={`text-sm ${ramal.situacao === "recusado" ? "text-destructive" : "text-muted-foreground"}`}
    >
      {t(SITUACAO[ramal.situacao])}
    </span>
  );
}

const ROTULO: Record<QuemAtende, { nome: string; explica: string }> = {
  pessoa: {
    nome: "Só a pessoa",
    explica: "O ramal só fica conectado ao PABX com o CRM aberto. Fora disso, o PABX segue a regra dele, como a caixa postal.",
  },
  pessoa_depois_ia: {
    nome: "A pessoa primeiro, depois a IA",
    explica: "Toca por 15 segundos. Se ela não atender, recusar ou estiver com o CRM fechado, a IA atende.",
  },
  ia_depois_pessoa: {
    nome: "A IA primeiro, depois a pessoa",
    explica: "A IA atende, faz a triagem e passa a ligação para a pessoa. Se ela não atender em 15 segundos ou estiver com o CRM fechado, a IA continua com o cliente. A conversa fica na transcrição.",
  },
  ia: {
    nome: "Só a IA",
    explica: "A IA atende do começo ao fim, mesmo com a pessoa no CRM, e não passa a ligação.",
  },
};

/** O mesmo formulário para "Meu ramal" e para o administrador; muda só o endereço. */
export function FormularioDoRamal({
  ramal,
  endereco,
  aoMudar,
}: {
  ramal: RamalNaTela | null;
  endereco: string;
  aoMudar: () => void;
}) {
  const t = useT();
  const [numero, setNumero] = useState(ramal?.ramal ?? "");
  const [usuario, setUsuario] = useState(ramal?.username ?? "");
  const [senha, setSenha] = useState("");
  const [ativo, setAtivo] = useState(ramal?.is_active ?? true);
  const [quemAtende, setQuemAtende] = useState<QuemAtende>(ramal?.quem_atende ?? "pessoa");
  const [agente, setAgente] = useState(ramal?.ai_agent_id ?? "");
  const { data: agentes } = useVoiceAgents();
  const agenteSumiu = agente !== "" && agentes !== undefined && !agentes.some((a) => a.agent_id === agente);
  const trocouUsuario = ramal !== null && usuario.trim() !== ramal.username;
  const faltaSenha = senha === "" && (ramal === null || trocouUsuario);

  const salvar = useMutation({
    mutationFn: () =>
      apiClient.put(endereco, {
        ramal: numero.trim(),
        username: usuario.trim(),
        is_active: ativo,
        quem_atende: quemAtende,
        ai_agent_id: agente || null,
        ...(senha ? { password: senha } : {}),
      }),
    onSuccess: () => {
      setSenha("");
      aoMudar();
    },
    onError: (e) => showApiError(e),
  });
  const remover = useMutation({
    mutationFn: () => apiClient.delete(endereco),
    onSuccess: aoMudar,
    onError: (e) => showApiError(e),
  });

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        salvar.mutate();
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ramal-numero">{t("Ramal")}</Label>
        <Input
          id="ramal-numero"
          inputMode="numeric"
          autoComplete="off"
          placeholder="205"
          value={numero}
          onChange={(e) => setNumero(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ramal-usuario">{t("Usuário do ramal")}</Label>
        <Input
          id="ramal-usuario"
          autoComplete="off"
          value={usuario}
          onChange={(e) => setUsuario(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">{t("Como está no PABX. Muitas vezes é o próprio número do ramal.")}</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ramal-senha">{t("Senha do ramal")}</Label>
        <Input
          id="ramal-senha"
          type="password"
          autoComplete="new-password"
          placeholder={ramal ? t("Deixe em branco para manter a atual") : ""}
          value={senha}
          onChange={(e) => setSenha(e.target.value)}
        />
        {trocouUsuario && senha === "" ? (
          <p className="text-xs text-muted-foreground">{t("Usuário novo pede a senha de novo.")}</p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <Switch id="ramal-ativo" checked={ativo} onCheckedChange={setAtivo} />
          <Label htmlFor="ramal-ativo">{t("Ativo")}</Label>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("Desligado, o ramal sai do PABX: nem a pessoa nem a IA atendem por ele, e não dá para ligar.")}
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ramal-quem-atende">{t("Quem atende este ramal")}</Label>
        <NativeSelect
          id="ramal-quem-atende"
          value={quemAtende}
          onChange={(e) => setQuemAtende(e.target.value as QuemAtende)}
        >
          {QUEM_ATENDE.map((opcao) => (
            <option key={opcao} value={opcao}>
              {t(ROTULO[opcao].nome)}
            </option>
          ))}
        </NativeSelect>
        <p className="text-xs text-muted-foreground">{t(ROTULO[quemAtende].explica)}</p>
      </div>
      {quemAtende !== "pessoa" ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ramal-agente">{t("Agente de voz")}</Label>
          <NativeSelect id="ramal-agente" value={agente} onChange={(e) => setAgente(e.target.value)}>
            <option value="">{t("Agente padrão da empresa")}</option>
            {(agentes ?? []).map((a) => (
              <option key={a.agent_id} value={a.agent_id}>
                {a.name}
              </option>
            ))}
            {agenteSumiu ? <option value={agente}>{t("Agente desligado (atende o padrão)")}</option> : null}
          </NativeSelect>
          <p className="text-xs text-muted-foreground">
            {t("O que a IA fala e pergunta está nas instruções do agente de voz. No editor dele, na aba “Modelo”, há textos prontos para começar.")}
          </p>
          {agentes?.length === 0 ? (
            <p role="alert" className="text-xs text-destructive">
              {t("A empresa não tem agente de voz ativo. Sem um, a IA não atende.")}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          disabled={salvar.isPending || remover.isPending || !numero.trim() || !usuario.trim() || faltaSenha}
        >
          {salvar.isPending ? t("Salvando...") : t("Salvar")}
        </Button>
        {ramal ? (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="outline" disabled={salvar.isPending || remover.isPending}>
                {t("Remover ramal")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("Remover este ramal do CRM?")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("O CRM para de atender e de ligar por ele, e a senha é apagada daqui. No PABX o ramal continua existindo.")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
                <AlertDialogAction onClick={() => remover.mutate()}>{t("Remover ramal")}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ) : null}
      </div>
    </form>
  );
}
