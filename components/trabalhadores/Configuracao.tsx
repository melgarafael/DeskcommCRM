"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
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
import { CheckboxField } from "@/components/ui/checkbox";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { useConectarConta, useDesconectarConta, useMudarConfiguracao } from "@/hooks/trabalhadores/acoes";
import { channelLabel, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { useConfiguracao, useContas } from "@/hooks/trabalhadores/consultas";
import { LIMITES } from "@/lib/trabalhadores/contratos";
import {
  configuracaoSchema,
  conectarContaSchema,
  type ConectarConta,
  type ConfiguracaoDosTrabalhadores,
  type ContaConectada,
  type ContasEExecutor,
} from "@/lib/trabalhadores/respostas";

import { custo, dataHora } from "./formatos";
import { Aviso, Comando, Consulta, Detalhes, Secao, useFormato } from "./pecas";
import { MODALIDADE, PROGRAMA, SITUACAO_DA_CONTA, TOM_DA_CONTA } from "./rotulos";

const COMANDO_LIGAR = "bash hostgator-setup-kit/trabalhadores.sh ligar";
const COMANDO_ENTRAR = "bash hostgator-setup-kit/trabalhadores.sh entrar";
const COMANDO_CODIGO = "bash hostgator-setup-kit/trabalhadores.sh codigo";
/** Como o comando do servidor chama cada programa. */
const NO_COMANDO = { claude_code: "claude", codex: "codex", simulado: "simulado" } as const;
const OS_DO_SERVIDOR = ["claude_code", "codex"] as const;

export function Configuracao() {
  const { t } = useFormato();
  const consulta = useConfiguracao();
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 p-6">
      <h1 className="text-xl font-semibold">{t("Trabalhadores")}</h1>
      <Consulta consulta={consulta}>
        {(c) => (
          <>
            <Ligar config={c} />
            {c.ativa ? (
              <>
                <Contas />
                <Limites
                  key={`${c.execucoes_por_dia}-${c.custo_por_mes_centavos}-${c.espera_longa_minutos}-${JSON.stringify(c.espera_longa_por_canal)}-${c.espera_so_no_horario}`}
                  config={c}
                />
              </>
            ) : null}
          </>
        )}
      </Consulta>
    </div>
  );
}

function Ligar({ config }: { config: ConfiguracaoDosTrabalhadores }) {
  const { t } = useFormato();
  const router = useRouter();
  const mudar = useMudarConfiguracao();
  const [desligando, setDesligando] = useState(false);
  const gravar = (ativa: boolean) =>
    mudar.mutate(
      { ativa },
      {
        onSuccess: () => {
          toast.success(ativa ? t("Trabalhadores ligados.") : t("Trabalhadores desligados."));
          router.refresh();
        },
      },
    );
  return (
    <Card className="space-y-4 p-6">
      <label className="flex items-center justify-between gap-4">
        <span className="font-medium">{t("Usar trabalhadores nesta empresa")}</span>
        <Switch
          checked={config.ativa}
          disabled={mudar.isPending}
          onCheckedChange={(nova) => (nova ? gravar(true) : setDesligando(true))}
        />
      </label>
      <p className="text-sm text-text-muted">
        {t(
          "Uma equipe de IA que lê conversas e números, mostra o que encontrou e prepara melhorias. Ela não conversa com clientes, e mudanças esperam a sua aprovação, a não ser as que couberem no limite que você autorizar antes.",
        )}
      </p>
      <p className="text-sm text-text-muted">
        {t("Para isso, trechos das conversas são enviados ao fornecedor da IA que você conectar.")}
      </p>
      {config.ativa ? (
        <Button asChild>
          <Link href="/app/trabalhadores">{t("Abrir Trabalhadores")}</Link>
        </Button>
      ) : null}
      <AlertDialog open={desligando} onOpenChange={setDesligando}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Desligar os trabalhadores desta empresa?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("O que está em andamento é interrompido e as rotinas param. Tarefas, entregas e equipe continuam guardadas.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Voltar")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => gravar(false)}>{t("Desligar trabalhadores")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function Contas() {
  const { t } = useFormato();
  const consulta = useContas();
  return (
    <Secao titulo={t("Conta conectada")}>
      <Consulta consulta={consulta}>{(c) => <ContasNaTela dados={c} />}</Consulta>
    </Secao>
  );
}

function ContasNaTela({ dados }: { dados: ContasEExecutor }) {
  const { t, tag, fuso } = useFormato();
  const respondendo = dados.executores.filter((e) => e.respondendo);
  if (dados.contas.length === 0 && respondendo.length === 0) {
    const visto = dados.executores.map((e) => e.visto_em).filter((v): v is string => v !== null).sort().at(-1);
    return (
      <Card className="space-y-4 p-6 text-sm">
        <p className="font-medium">
          {visto
            ? t("O programa parou de responder em {data}.").replace("{data}", dataHora(visto, tag, fuso))
            : t("O programa ainda não foi ligado no servidor.")}
        </p>
        <p className="text-text-muted">
          {t("Peça a quem cuida do servidor para rodar, na pasta da instalação, o comando do programa que você vai usar. Esta tela percebe sozinha quando ele estiver pronto.")}
        </p>
        <ComandosDeLigar executores={dados.executores} />
      </Card>
    );
  }
  return (
    <div className="space-y-4">
      {respondendo.length === 0 ? (
        <Aviso tom="erro" titulo={t("O programa que executa as tarefas não está respondendo.")}>
          <p className="mb-3">{t("Rode no servidor o comando do programa para ligar de novo.")}</p>
          <ComandosDeLigar executores={dados.executores} />
        </Aviso>
      ) : null}
      {dados.contas.length > 0 ? (
        <Card>
          <ul className="divide-y divide-border">
            {dados.contas.map((c) => (
              <Conta key={c.id} conta={c} />
            ))}
          </ul>
        </Card>
      ) : null}
      <Conectar dados={dados} />
    </div>
  );
}

/** Na primeira vez o servidor só aceita o comando com o nome do programa: quem já rodou aqui vem sozinho, senão a pessoa escolhe. */
function ComandosDeLigar({ executores }: { executores: ContasEExecutor["executores"] }) {
  const { t } = useFormato();
  const conhecidos = OS_DO_SERVIDOR.filter((p) => executores.some((e) => e.programa === p));
  return (
    <div className="space-y-3">
      {(conhecidos.length > 0 ? conhecidos : OS_DO_SERVIDOR).map((p) => (
        <div key={p} className="space-y-1">
          <p>{t(PROGRAMA[p])}</p>
          <Comando texto={`${COMANDO_LIGAR} ${NO_COMANDO[p]}`} />
        </div>
      ))}
      <p>{t("O passo a passo está no arquivo docs/runbooks/trabalhadores.md, na pasta da instalação.")}</p>
    </div>
  );
}

function Conta({ conta: c }: { conta: ContaConectada }) {
  const { t, tag, fuso } = useFormato();
  const desconectar = useDesconectarConta();
  const [saindo, setSaindo] = useState(false);
  const nome = `${t(PROGRAMA[c.programa])} · ${t(MODALIDADE[c.modalidade])}`;
  return (
    <li className="space-y-3 px-5 py-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <p className="font-medium">{nome}</p>
          <p className="text-text-muted">
            {[
              c.minha ? t("Sua conta") : c.titular.nome,
              !c.minha && c.modalidade === "conta" ? t("só faz as tarefas dessa pessoa") : null,
              c.valida_ate ? t("vale até {data}").replace("{data}", dataHora(c.valida_ate, tag, fuso)) : null,
              t("{n} trabalhadores usam").replace("{n}", c.trabalhadores.toLocaleString(tag)),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <Badge variant={TOM_DA_CONTA[c.situacao]}>{t(SITUACAO_DA_CONTA[c.situacao])}</Badge>
        {c.posso_desconectar ? (
          <Button size="sm" variant="outline" disabled={desconectar.isPending} onClick={() => setSaindo(true)}>
            {t("Desconectar")}
          </Button>
        ) : null}
      </div>
      {c.minha && c.modalidade === "conta" && (c.situacao === "vencida" || c.situacao === "desconectada") ? (
        <div className="space-y-2">
          <p>{t("O login no servidor venceu, saiu ou foi feito de novo. Nada roda nesta conta até você conectar outra vez.")}</p>
          <p>{t("Entre de novo no servidor com este comando:")}</p>
          <Comando texto={`${COMANDO_ENTRAR} ${NO_COMANDO[c.programa]}`} />
          <p>{t("Depois, escreva o código que ele mostrar em “Conectar uma conta”, logo abaixo.")}</p>
        </div>
      ) : null}
      <AlertDialog open={saindo} onOpenChange={setSaindo}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Desconectar {conta}?").replace("{conta}", nome)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Os trabalhadores que usam esta conta param até você escolher outra. Nada do que eles entregaram é apagado.")}
              {c.minha ? null : (
                <span className="mt-2 block">
                  {t("Esta conta é de {pessoa}. {n} trabalhadores usam: o que estiver rodando para agora, e as tarefas na fila esperam.")
                    .replace("{pessoa}", () => c.titular.nome ?? t("outra pessoa"))
                    .replace("{n}", c.trabalhadores.toLocaleString(tag))}
                  {c.modalidade === "conta" ? ` ${t("Só essa pessoa pode conectar de novo.")}` : null}
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Voltar")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => desconectar.mutate(c.id)}>{t("Desconectar conta")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

/**
 * As formas de conectar que existem agora. O servidor não conta a esta tela se há um login esperando:
 * por isso a conta aparece sempre que o programa responde, e quem prova o login é o código.
 */
function opcoesDeConexao(dados: ContasEExecutor): (Omit<ConectarConta, "ciente" | "codigo"> & { valor: string; rotulo: string | null })[] {
  const ligada = (programa: string, modalidade: string) =>
    dados.contas.some((c) => c.programa === programa && c.modalidade === modalidade && c.minha && c.situacao === "conectada");
  return [
    ...dados.executores
      .filter((e) => e.respondendo && e.modalidade !== "chave" && !ligada(e.programa, e.modalidade))
      .map((e) => ({ valor: `${e.programa}:${e.modalidade}`, programa: e.programa, modalidade: e.modalidade, rotulo: null })),
    ...dados.chaves.map((k) => ({
      valor: k.id,
      programa: k.fornecedor === "anthropic" ? ("claude_code" as const) : ("codex" as const),
      modalidade: "chave" as const,
      credential_id: k.id,
      rotulo: k.rotulo,
    })),
  ];
}

function Conectar({ dados }: { dados: ContasEExecutor }) {
  const { t } = useFormato();
  const conectar = useConectarConta();
  const opcoes = opcoesDeConexao(dados);
  const [escolhida, setEscolhida] = useState("");
  const [ciente, setCiente] = useState(false);
  const [codigo, setCodigo] = useState("");
  const [erro, setErro] = useState(false);
  const opcao = opcoes.find((o) => o.valor === escolhida) ?? opcoes[0];
  return (
    <Card className="space-y-4 p-6 text-sm">
      <p className="font-medium">{t("Conectar uma conta")}</p>
      {opcao ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ciente) return;
            const lido = conectarContaSchema.safeParse({
              programa: opcao.programa,
              modalidade: opcao.modalidade,
              ...(opcao.credential_id ? { credential_id: opcao.credential_id } : {}),
              ...(opcao.modalidade === "conta" ? { codigo } : {}),
              ciente: true,
            });
            setErro(!lido.success);
            if (!lido.success) return;
            conectar.mutate(
              lido.data,
              {
                onSuccess: () => {
                  setCiente(false);
                  setCodigo("");
                  toast.success(t("Conta conectada."));
                },
              },
            );
          }}
        >
          <Field label={t("Qual conta")}>
            <NativeSelect
              value={opcao.valor}
              onChange={(e) => {
                setEscolhida(e.target.value);
                setCiente(false);
                setCodigo("");
                setErro(false);
              }}
            >
              {opcoes.map((o) => (
                <option key={o.valor} value={o.valor}>
                  {[t(PROGRAMA[o.programa]), t(MODALIDADE[o.modalidade]), o.rotulo].filter(Boolean).join(" · ")}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {opcao.modalidade === "conta" ? (
            <div className="space-y-4 rounded-lg border border-border p-4">
              <p className="font-medium">{t("Como pegar o código")}</p>
              <ol className="list-decimal space-y-3 pl-5">
                <li className="space-y-2">
                  <p>{t("No servidor, na pasta do sistema, rode este comando:")}</p>
                  <Comando texto={`${COMANDO_ENTRAR} ${NO_COMANDO[opcao.programa]}`} />
                </li>
                <li>{t("Ele mostra um endereço. Abra no navegador, entre com a sua conta e autorize.")}</li>
                <li>{t("Quando terminar, o servidor mostra um código de 10 letras e números. Escreva o código aqui.")}</li>
              </ol>
              <Field
                label={t("Código do servidor")}
                description={t("Ele prova que a conta é de quem entrou nela. Vale por pelo menos 30 minutos.")}
                error={erro ? t("O código tem 10 letras e números. Confira se faltou algum.") : undefined}
              >
                <Input
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={20}
                  value={codigo}
                  onChange={(e) => setCodigo(e.target.value)}
                />
              </Field>
              <div className="space-y-2 text-text-muted">
                <p>{t("Já entrou antes ou o código venceu? Peça outro:")}</p>
                <Comando texto={`${COMANDO_CODIGO} ${NO_COMANDO[opcao.programa]}`} />
              </div>
            </div>
          ) : null}
          <CheckboxField
            checked={ciente}
            onChange={(e) => setCiente(e.target.checked)}
            label={
              opcao.modalidade === "chave"
                ? t("Entendo que o uso é cobrado nesta chave, pelo fornecedor da IA.")
                : opcao.modalidade === "conta"
                  ? t("Esta conta é minha, e entendo que só as minhas tarefas usam o limite dela.")
                  : t("Entendo que o modo de teste não usa IA de verdade.")
            }
          />
          <Button type="submit" disabled={!ciente || conectar.isPending || (opcao.modalidade === "conta" && !codigo.trim())}>
            {t("Conectar conta")}
          </Button>
        </form>
      ) : (
        <p className="text-text-muted">{t("Não há conta para conectar agora. Ligue o programa no servidor ou cadastre uma chave de API.")}</p>
      )}
      <div className="space-y-2 border-t border-border pt-4 text-text-muted">
        <p>
          {t("Para usar uma chave de API, cadastre a chave em")}{" "}
          <Link href="/app/ai/providers" className="underline underline-offset-4">
            {t("Provedores de IA")}
          </Link>
          .
        </p>
      </div>
    </Card>
  );
}

function Limites({ config }: { config: ConfiguracaoDosTrabalhadores }) {
  const { t, tag } = useFormato();
  const mudar = useMudarConfiguracao();
  const [porDia, setPorDia] = useState(String(config.execucoes_por_dia));
  const [porMes, setPorMes] = useState((config.custo_por_mes_centavos / 100).toFixed(2));
  const [espera, setEspera] = useState(String(config.espera_longa_minutos));
  const [porCanal, setPorCanal] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(config.espera_longa_por_canal).map(([id, minutos]) => [id, String(minutos)])),
  );
  const [soNoHorario, setSoNoHorario] = useState(config.espera_so_no_horario);
  const canais = useChannelSessions();
  const [erro, setErro] = useState(false);
  function salvar(e: FormEvent) {
    e.preventDefault();
    const lido = configuracaoSchema.safeParse({
      ativa: true,
      execucoes_por_dia: Number(porDia),
      custo_por_mes_centavos: Math.round(Number(porMes.replace(",", ".")) * 100),
      espera_longa_minutos: Number(espera),
      espera_longa_por_canal: Object.fromEntries(
        Object.entries(porCanal)
          .filter(([id, minutos]) => minutos.trim() !== "" && (!canais.data || canais.data.some((c) => c.id === id)))
          .map(([id, minutos]) => [id, Number(minutos)]),
      ),
      espera_so_no_horario: soNoHorario,
    });
    setErro(!lido.success);
    if (lido.success) mudar.mutate(lido.data, { onSuccess: () => toast.success(t("Limites salvos.")) });
  }
  return (
    <Secao titulo={t("Limites da empresa")}>
      <Card className="p-6">
        <form onSubmit={salvar} noValidate className="space-y-4">
          <FieldRow cols={3}>
            <Field
              label={t("Execuções por dia")}
              description={t("Hoje: {n}").replace("{n}", config.uso.execucoes_hoje.toLocaleString(tag))}
            >
              <Input
                type="number"
                inputMode="numeric"
                min={LIMITES.execucoesPorDia.min}
                max={LIMITES.execucoesPorDia.max}
                value={porDia}
                onChange={(e) => setPorDia(e.target.value)}
              />
            </Field>
            <Field
              label={t("Gasto por mês, em dólares")}
              description={t("Neste mês: {valor}").replace("{valor}", custo(config.uso.custo_no_mes_microdolares, t, tag))}
            >
              <Input
                type="number"
                inputMode="decimal"
                step="0.01"
                min={LIMITES.custoPorMes.min / 100}
                max={LIMITES.custoPorMes.max / 100}
                value={porMes}
                onChange={(e) => setPorMes(e.target.value)}
              />
            </Field>
            <Field label={t("Espera longa, em minutos")} description={t("A partir daqui, o cliente conta como esperando há muito tempo, nas análises e nas rotinas.")}>
              <Input
                type="number"
                inputMode="numeric"
                min={5}
                max={1440}
                value={espera}
                onChange={(e) => setEspera(e.target.value)}
              />
            </Field>
          </FieldRow>
          <CheckboxField
            label={t("Contar a espera só no horário de atendimento")}
            description={t("Usa os horários das filas e das pessoas da equipe, mesmo com o plantão desligado. O de quem atende a qualquer hora não conta. Se não houver horário definido, conta o dia inteiro.")}
            checked={soNoHorario}
            onChange={(e) => setSoNoHorario(e.target.checked)}
          />
          <Detalhes titulo={t("Ajustar a espera por canal")}>
            {canais.isError ? (
              <p className="text-sm text-text-muted">{t("Não foi possível carregar a lista. Recarregue a página para escolher.")}</p>
            ) : (
              <FieldRow cols={2}>
                {(canais.data ?? []).map((c) => (
                  <Field key={c.id} label={channelLabel(c, t)}>
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={5}
                      max={1440}
                      value={porCanal[c.id] ?? ""}
                      placeholder={espera}
                      onChange={(e) => setPorCanal((v) => ({ ...v, [c.id]: e.target.value }))}
                    />
                  </Field>
                ))}
              </FieldRow>
            )}
          </Detalhes>
          {erro ? (
            <p role="alert" className="text-sm text-error-fg">
              {t("Use de 1 a 24 execuções, de 1 a 1.000 dólares e de 5 a 1.440 minutos.")}
            </p>
          ) : null}
          <Button type="submit" disabled={mudar.isPending}>
            {t("Salvar limites")}
          </Button>
        </form>
      </Card>
    </Secao>
  );
}
