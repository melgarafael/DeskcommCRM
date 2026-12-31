"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useEnsaiar } from "@/hooks/trabalhadores/acoes";
import { PERGUNTAS_POR_ENSAIO, type CasoEscrito, type CriarEnsaio } from "@/lib/trabalhadores/respostas";

import { Detalhes, useFormato } from "./pecas";

/** Pede o teste e abre a página dele, onde as respostas aparecem lado a lado. */
function usePedirTeste() {
  const router = useRouter();
  const { mutate, isPending } = useEnsaiar();
  return {
    pedindo: isPending,
    pedir: (pedido: CriarEnsaio) => mutate(pedido, { onSuccess: ({ id }) => router.push(`/app/trabalhadores/ensaios/${id}`) }),
  };
}

/** Testar gasta crédito: o servidor só aceita de administrador. */
export const usePodeTestar = () => useAuth().activeOrg?.role === "admin";

interface Escrita {
  chave: number;
  pergunta: string;
  cliente: string;
  agente: string;
  esperado: string;
  protegida: boolean;
}
const caso = (e: Escrita): CasoEscrito => {
  const antes = [
    { direction: "inbound" as const, body: e.cliente.trim() },
    { direction: "outbound" as const, body: e.agente.trim() },
  ].filter((m) => m.body);
  return {
    pergunta: e.pergunta.trim(),
    ...(antes.length > 0 ? { historico: antes } : {}),
    ...(e.esperado.trim() ? { esperado: e.esperado.trim() } : {}),
    ...(e.protegida ? { nao_pode_piorar: true } : {}),
  };
};

export function PedirTeste({ propostaId, jaTestada }: { propostaId: string; jaTestada: boolean }) {
  const { t } = useFormato();
  const { pedir, pedindo } = usePedirTeste();
  const [escritas, setEscritas] = useState<Escrita[]>([]);
  const mudar = (chave: number, campos: Partial<Escrita>) =>
    setEscritas((antes) => antes.map((e) => (e.chave === chave ? { ...e, ...campos } : e)));
  const incompleta = escritas.some((e) => e.pergunta.trim().length < 3);
  return (
    <div className="space-y-4">
      <Detalhes titulo={t("Escrever perguntas para o teste")}>
        <div className="space-y-4">
          <p className="text-sm text-text-muted">
            {t("Elas entram junto com as conversas que o sistema escolhe. Use exemplos inventados, sem nome, telefone nem outro dado de cliente.")}
          </p>
          {escritas.map((e, i) => (
            <fieldset key={e.chave} className="space-y-3 rounded-md border border-border p-3">
              <legend className="px-1 text-sm font-medium">{t("Pergunta {n}").replace("{n}", String(i + 1))}</legend>
              <Field label={t("O que o cliente pergunta")}>
                <Textarea rows={2} maxLength={2000} value={e.pergunta} onChange={(x) => mudar(e.chave, { pergunta: x.target.value })} />
              </Field>
              <Field label={t("Antes disso, o cliente disse (opcional)")}>
                <Textarea rows={2} maxLength={2000} value={e.cliente} onChange={(x) => mudar(e.chave, { cliente: x.target.value })} />
              </Field>
              <Field label={t("E o agente respondeu (opcional)")}>
                <Textarea rows={2} maxLength={2000} value={e.agente} onChange={(x) => mudar(e.chave, { agente: x.target.value })} />
              </Field>
              <Field label={t("Resposta esperada (opcional)")}>
                <Textarea rows={2} maxLength={2000} value={e.esperado} onChange={(x) => mudar(e.chave, { esperado: x.target.value })} />
              </Field>
              <CheckboxField
                label={t("Esta não pode piorar")}
                description={t("Se a resposta nova for pior ou não vier, nenhuma proposta nem melhoria da IA entra neste agente até uma pessoa testar a proposta de novo ou um administrador liberar a pergunta. Publicar pela tela do agente e desfazer uma mudança continuam livres, e a versão nova começa sem esta trava.")}
                checked={e.protegida}
                onChange={(x) => mudar(e.chave, { protegida: x.target.checked })}
              />
              <Button type="button" size="sm" variant="ghost" onClick={() => setEscritas(escritas.filter((x) => x.chave !== e.chave))}>
                {t("Tirar esta pergunta")}
              </Button>
            </fieldset>
          ))}
          {escritas.length < PERGUNTAS_POR_ENSAIO ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                setEscritas([
                  ...escritas,
                  { chave: (escritas.at(-1)?.chave ?? 0) + 1, pergunta: "", cliente: "", agente: "", esperado: "", protegida: false },
                ])
              }
            >
              {t("Adicionar pergunta")}
            </Button>
          ) : (
            <p className="text-xs text-text-muted">{t("Este é o máximo de perguntas escritas por teste.")}</p>
          )}
        </div>
      </Detalhes>
      <Button
        variant="outline"
        disabled={pedindo || incompleta}
        onClick={() => pedir({ proposta_id: propostaId, ...(escritas.length > 0 ? { casos: escritas.map(caso) } : {}) })}
      >
        {jaTestada ? t("Testar de novo") : t("Testar antes de aprovar")}
      </Button>
      {incompleta ? <p className="text-xs text-text-muted">{t("Escreva a pergunta ou tire a que ficou vazia.")}</p> : null}
    </div>
  );
}

/** Só a conversa que provou o achado, com a resposta de hoje e a da versão nova. */
export function TestarNasConversas({
  propostaId,
  conversas,
}: {
  propostaId: string;
  conversas: { conversation_id: string | null; contato: string | null }[];
}) {
  const { t } = useFormato();
  const pode = usePodeTestar();
  const { pedir, pedindo } = usePedirTeste();
  const usaveis = conversas.flatMap(({ conversation_id: id, contato }) => (id && contato ? [{ id, contato }] : []));
  if (conversas.length === 0) return null;
  return (
    <div className="space-y-2 text-sm">
      {pode ? (
        usaveis.map((c) => (
          <Button
            key={c.id}
            size="sm"
            variant="outline"
            className="h-auto max-w-full whitespace-normal text-left"
            disabled={pedindo}
            onClick={() => pedir({ proposta_id: propostaId, conversa_id: c.id })}
          >
            {t("Testar correção nesta conversa")}
            {usaveis.length > 1 ? `: ${c.contato}` : null}
          </Button>
        ))
      ) : usaveis.length > 0 ? (
        <p className="text-text-muted">{t("Um administrador pode testar a correção nesta conversa.")}</p>
      ) : null}
      {pode && usaveis.length > 0 ? (
        <p className="text-xs text-text-muted">{t("Compara a resposta de hoje com a nova. Gasta crédito de IA e não fala com ninguém.")}</p>
      ) : null}
      {usaveis.length < conversas.length ? (
        <p className="text-text-muted">
          {t("Há conversa deste achado que não pode mais ser testada: foi apagada, os dados do cliente saíram ou o contato virou pessoal.")}
        </p>
      ) : null}
    </div>
  );
}
