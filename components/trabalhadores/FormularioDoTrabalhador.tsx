"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { CheckboxField, RadioField } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useCriarTrabalhador, useMudarTrabalhador } from "@/hooks/trabalhadores/acoes";
import { useContas } from "@/hooks/trabalhadores/consultas";
import { AUTONOMIAS, FUNCOES, LIMITES, type Autonomia, type Funcao } from "@/lib/trabalhadores/contratos";
import { criarTrabalhadorSchema, type Trabalhador } from "@/lib/trabalhadores/respostas";

import { Aviso, Detalhes, useFormato } from "./pecas";
import { AUTONOMIA, FUNCAO, FUNCAO_FAZ, MODALIDADE, PROGRAMA } from "./rotulos";

const texto = (v: number) => String(v);
const dolares = (centavos: number) => (centavos / 100).toFixed(2);
const centavos = (v: string) => Math.round(Number(v.replace(",", ".")) * 100);

/** Criar e editar. A edição manda a revisão que a pessoa viu: outra no servidor é recusada, não sobrescrita. */
export function FormularioDoTrabalhador({ inicial, aoFechar }: { inicial: Trabalhador | null; aoFechar: () => void }) {
  const { t } = useFormato();
  const contas = useContas();
  const criar = useCriarTrabalhador();
  const mudar = useMudarTrabalhador();
  const [nome, setNome] = useState(inicial?.nome ?? "");
  const [funcoes, setFuncoes] = useState<Funcao[]>(inicial?.funcoes ?? ["analista"]);
  const [missao, setMissao] = useState(inicial?.missao ?? "");
  const [instrucoes, setInstrucoes] = useState(inicial?.instrucoes ?? "");
  const [autonomia, setAutonomia] = useState<Autonomia>(inicial?.autonomia ?? 2);
  const [contaId, setContaId] = useState(inicial?.conta_id ?? "");
  const [modelo, setModelo] = useState(inicial?.modelo ?? "");
  const [ferramentas, setFerramentas] = useState<string[] | null>(inicial?.ferramentas ?? null);
  const [porDia, setPorDia] = useState(texto(inicial?.limite_por_dia ?? LIMITES.execucoesPorDia.padrao));
  const [minutos, setMinutos] = useState(texto(inicial?.minutos_por_execucao ?? LIMITES.minutosPorExecucao.padrao));
  const [chamadas, setChamadas] = useState(
    texto(inicial?.chamadas_por_execucao ?? LIMITES.chamadasPorExecucao.padrao),
  );
  const [custoExecucao, setCustoExecucao] = useState(
    dolares(inicial?.custo_por_execucao_centavos ?? LIMITES.custoPorExecucao.padrao),
  );
  const [custoMes, setCustoMes] = useState(dolares(inicial?.custo_por_mes_centavos ?? LIMITES.custoPorMes.padrao));
  const [erro, setErro] = useState<string | null>(null);

  const conta = contas.data?.contas.find((c) => c.id === contaId);
  const disponiveis = contas.data?.contas ?? [];
  // As ferramentas vêm do perfil salvo: mudou de função, só dá para escolher depois de salvar.
  const mesmasFuncoes =
    inicial !== null && inicial.funcoes.length === funcoes.length && inicial.funcoes.every((f) => funcoes.includes(f));

  function salvar(e: FormEvent) {
    e.preventDefault();
    const lido = criarTrabalhadorSchema.safeParse({
      nome,
      funcoes,
      missao: missao.trim() || null,
      instrucoes: instrucoes.trim() || null,
      autonomia,
      modelo: modelo.trim() || null,
      ferramentas: mesmasFuncoes ? ferramentas : null,
      conta_id: contaId || null,
      ...(conta ? { programa: conta.programa, modalidade: conta.modalidade } : {}),
      limite_por_dia: Number(porDia),
      minutos_por_execucao: Number(minutos),
      chamadas_por_execucao: Number(chamadas),
      custo_por_execucao_centavos: centavos(custoExecucao),
      custo_por_mes_centavos: centavos(custoMes),
    });
    if (!lido.success) {
      const campo = lido.error.issues[0]?.path[0];
      setErro(
        campo === "nome"
          ? t("Dê um nome com pelo menos 2 letras.")
          : campo === "funcoes"
            ? t("Escolha pelo menos uma função.")
            : t("Confira os limites: algum está fora do permitido."),
      );
      return;
    }
    setErro(null);
    const aoSalvar = {
      onSuccess: () => {
        toast.success(inicial ? t("Trabalhador salvo.") : t("Trabalhador criado."));
        aoFechar();
      },
    };
    if (inicial) mudar.mutate({ id: inicial.id, revisao: inicial.revisao, ...lido.data }, aoSalvar);
    else criar.mutate(lido.data, aoSalvar);
  }

  const limite = (
    rotulo: string,
    valor: string,
    mudarValor: (v: string) => void,
    faixa: { min: number; max: number },
    emDolar = false,
  ) => (
    <Field label={rotulo}>
      <Input
        type="number"
        inputMode={emDolar ? "decimal" : "numeric"}
        step={emDolar ? "0.01" : "1"}
        min={emDolar ? faixa.min / 100 : faixa.min}
        max={emDolar ? faixa.max / 100 : faixa.max}
        value={valor}
        onChange={(e) => mudarValor(e.target.value)}
      />
    </Field>
  );

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && aoFechar()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{inicial ? t("Editar trabalhador") : t("Criar trabalhador")}</DialogTitle>
          <DialogDescription>
            {t("Trabalhador ajuda a sua equipe por dentro. Ele não conversa com clientes.")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={salvar} noValidate className="space-y-6">
          <Field label={t("Nome")}>
            <Input maxLength={60} value={nome} onChange={(e) => setNome(e.target.value)} />
          </Field>
          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-medium">{t("O que ele faz")}</legend>
            {FUNCOES.map((f) => (
              <CheckboxField
                key={f}
                label={t(FUNCAO[f])}
                description={t(FUNCAO_FAZ[f])}
                checked={funcoes.includes(f)}
                onChange={(e) =>
                  setFuncoes((antes) => (e.target.checked ? [...antes, f] : antes.filter((x) => x !== f)))
                }
              />
            ))}
          </fieldset>
          <Field label={t("Missão")} description={t("Uma frase sobre o que você espera dele.")}>
            <Textarea rows={2} maxLength={500} value={missao} onChange={(e) => setMissao(e.target.value)} />
          </Field>
          <Field
            label={t("Instruções")}
            description={t("Como ele deve trabalhar na sua empresa. Não escreva dados de clientes.")}
          >
            <Textarea rows={4} maxLength={8000} value={instrucoes} onChange={(e) => setInstrucoes(e.target.value)} />
          </Field>
          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-medium">{t("Até onde ele pode ir")}</legend>
            {AUTONOMIAS.map((a) => (
              <RadioField
                key={a}
                name="autonomia"
                label={t(AUTONOMIA[a])}
                checked={autonomia === a}
                onChange={() => setAutonomia(a)}
              />
            ))}
          </fieldset>
          {contas.isError ? (
            <Aviso
              tom="erro"
              titulo={t("Não foi possível carregar as contas.")}
              acao={
                <Button type="button" variant="outline" onClick={() => void contas.refetch()}>
                  {t("Tentar novamente")}
                </Button>
              }
            />
          ) : null}
          <FieldRow cols={2}>
            <Field
              label={t("Com qual conta ele trabalha")}
              description={
                disponiveis.some((c) => c.modalidade === "conta" && !c.minha)
                  ? t("A conta de outra pessoa não pode ser escolhida: só quem conectou a conta pede tarefas com ela.")
                  : undefined
              }
            >
              <NativeSelect value={contaId} onChange={(e) => setContaId(e.target.value)}>
                <option value="">{t("Nenhuma por enquanto")}</option>
                {contaId && !conta ? <option value={contaId}>{t("A conta de agora")}</option> : null}
                {disponiveis.map((c) => (
                  <option key={c.id} value={c.id} disabled={c.modalidade === "conta" && !c.minha}>
                    {`${t(PROGRAMA[c.programa])} · ${t(MODALIDADE[c.modalidade])} · ${c.titular.nome ?? ""}`}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label={t("Modelo de IA")} description={t("Em branco, usa o padrão do programa.")}>
              <Input maxLength={80} value={modelo} onChange={(e) => setModelo(e.target.value)} />
            </Field>
          </FieldRow>
          <Detalhes titulo={t("Limites")}>
            <div className="space-y-4">
              <FieldRow cols={3}>
                {limite(t("Execuções por dia"), porDia, setPorDia, LIMITES.execucoesPorDia)}
                {limite(t("Minutos por execução"), minutos, setMinutos, LIMITES.minutosPorExecucao)}
                {limite(t("Consultas por execução"), chamadas, setChamadas, LIMITES.chamadasPorExecucao)}
              </FieldRow>
              <FieldRow cols={2}>
                {limite(t("Gasto por execução, em dólares"), custoExecucao, setCustoExecucao, LIMITES.custoPorExecucao, true)}
                {limite(t("Gasto por mês, em dólares"), custoMes, setCustoMes, LIMITES.custoPorMes, true)}
              </FieldRow>
              <p className="text-xs text-text-muted">
                {t("Os limites em dólares valem para quem usa chave de API. Na conta conectada valem o tempo e as quantidades.")}
              </p>
            </div>
          </Detalhes>
          <Detalhes titulo={t("O que ele pode consultar e preparar")}>
            {mesmasFuncoes && inicial.ferramentas_do_perfil.length > 0 ? (
              <div className="space-y-3">
                <CheckboxField
                  label={t("Tudo o que as funções dele permitem")}
                  checked={ferramentas === null}
                  onChange={(e) =>
                    setFerramentas(e.target.checked ? null : inicial.ferramentas_do_perfil.map((f) => f.nome))
                  }
                />
                {ferramentas !== null
                  ? inicial.ferramentas_do_perfil.map((f) => (
                      <CheckboxField
                        key={f.nome}
                        label={f.rotulo}
                        checked={ferramentas.includes(f.nome)}
                        onChange={(e) =>
                          setFerramentas((antes) =>
                            e.target.checked ? [...(antes ?? []), f.nome] : (antes ?? []).filter((n) => n !== f.nome),
                          )
                        }
                      />
                    ))
                  : null}
              </div>
            ) : (
              <p className="text-sm text-text-muted">
                {t("Ele poderá tudo o que as funções escolhidas permitem. Depois de salvar, dá para tirar item por item.")}
              </p>
            )}
          </Detalhes>
          {erro ? (
            <p role="alert" className="text-sm text-error-fg">
              {erro}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={aoFechar}>
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={criar.isPending || mudar.isPending}>
              {inicial ? t("Salvar trabalhador") : t("Criar trabalhador")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
