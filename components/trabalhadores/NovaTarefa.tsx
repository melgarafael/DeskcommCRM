"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CheckboxField, RadioField } from "@/components/ui/checkbox";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { usePipelinesDaPaleta } from "@/hooks/pipelines/usePipelinesDaPaleta";
import { useCriarTarefa } from "@/hooks/trabalhadores/acoes";
import { useEquipe } from "@/hooks/trabalhadores/consultas";
import { randomId } from "@/lib/random-id";
import { pedirTarefaSchema, type PedirTarefa } from "@/lib/trabalhadores/respostas";
import {
  LIMITES,
  MODOS_DE_LEITURA,
  PRIORIDADES,
  type CriarTarefa,
  type Mandato,
  type ModoDeLeitura,
  type Prioridade,
  type TipoDeTarefa,
} from "@/lib/trabalhadores/contratos";

import { AvisoDaRegra } from "./AvisoDaRegra";
import { CamposDoRecorte } from "./CamposDoRecorte";
import { useContaDoTrabalhador } from "./contas";
import { diaCivil, instanteNoFuso } from "./formatos";
import { Aviso, CascaDeDetalhe, Detalhes, useFormato } from "./pecas";
import { pedidoEmMaos } from "./pedidoEmMaos";
import { MODO, MODO_EXPLICA, PRIORIDADE } from "./rotulos";

type Intencao = Extract<TipoDeTarefa, "investigar" | "preparar" | "executar" | "contribuir">;
const INTENCOES: { valor: Intencao; rotulo: string; explica: string; so_admin?: true }[] = [
  {
    valor: "investigar",
    rotulo: "Investigar",
    explica: "A equipe lê e responde com provas. Nada é alterado.",
  },
  {
    valor: "preparar",
    rotulo: "Preparar mudanças",
    explica: "A equipe deixa a mudança pronta. Só vale depois que você ver o antes e o depois e aprovar.",
  },
  {
    valor: "executar",
    rotulo: "Executar dentro de uma regra",
    explica: "A equipe faz sozinha só o que couber na regra que você definir aqui. O resto vira proposta.",
  },
  {
    valor: "contribuir",
    rotulo: "Melhorar o próprio sistema",
    explica:
      "Para um defeito ou uma melhoria do sistema em si. Você baixa o pedido, um programa separado prepara a mudança no servidor e você traz o resultado. Nada é enviado sem você.",
    so_admin: true,
  },
];

const SUGESTOES: { tipo: Intencao; texto: string }[] = [
  { tipo: "investigar", texto: "O que a IA não está sabendo responder?" },
  { tipo: "investigar", texto: "Quem ficou esperando resposta?" },
  { tipo: "investigar", texto: "Por que estamos perdendo negócios?" },
  { tipo: "preparar", texto: "Melhore as respostas do agente sobre preço." },
  { tipo: "preparar", texto: "Monte um funil para orçamentos." },
  { tipo: "preparar", texto: "Prepare um retorno para quem não respondeu ao orçamento." },
  { tipo: "contribuir", texto: "Deixe a lista de tarefas ordenar por prazo." },
  { tipo: "executar", texto: "Crie uma tarefa para a equipe em cada negócio parado há mais de 5 dias." },
];

export interface TarefaInicial {
  pedido?: string;
  tipo?: Intencao;
  depende_de?: string;
  /** Dias civis, os dois inclusivos: quem vem de outra tela chega com o mesmo período. */
  de?: string;
  ate?: string;
  vinculo?: CriarTarefa["vinculos"][number];
  /** Quem faz, já escolhido: o trabalhador que a pessoa acabou de criar. */
  trabalhador?: string;
}

/** O título nasce da primeira linha do pedido; quem quiser escreve outro. */
function tituloDoPedido(pedido: string): string {
  const linha = pedido.trim().split("\n")[0]!.trim();
  return linha.length > 100 ? `${linha.slice(0, 99).trimEnd()}…` : linha;
}

export function NovaTarefa({ inicial = {} }: { inicial?: TarefaInicial }) {
  const { t, fuso } = useFormato();
  const router = useRouter();
  const criar = useCriarTarefa();
  const equipe = useEquipe();
  const conta = useContaDoTrabalhador();
  const administra = useAuth().activeOrg?.role === "admin";
  const [tipo, setTipo] = useState<Intencao>(inicial.tipo ?? "investigar");
  const [pedido, setPedido] = useState(() => inicial.pedido ?? pedidoEmMaos.texto);
  const [assistente] = useState(() => pedidoEmMaos.assistente);
  useEffect(() => {
    pedidoEmMaos.texto = "";
    pedidoEmMaos.assistente = null;
  }, []);
  const [periodo, setPeriodo] = useState<"1" | "7" | "30" | "datas">(inicial.de && inicial.ate ? "datas" : "7");
  const [de, setDe] = useState(inicial.de ?? "");
  const [ate, setAte] = useState(inicial.ate ?? "");
  const [modo, setModo] = useState<ModoDeLeitura>("rapida");
  const [escolhido, setEscolhido] = useState(inicial.trabalhador ?? "");
  const [titulo, setTitulo] = useState("");
  const [objetivo, setObjetivo] = useState("");
  const [criterio, setCriterio] = useState("");
  const [prioridade, setPrioridade] = useState<Prioridade>("normal");
  const [prazo, setPrazo] = useState("");
  const [verba, setVerba] = useState("");
  const [operacoes, setOperacoes] = useState<Mandato["operacoes"]>(["negocios.tarefa"]);
  const [maximo, setMaximo] = useState("20");
  const [validoAte, setValidoAte] = useState(() => diaCivil(fuso, -7));
  const [canal, setCanal] = useState("");
  const [funil, setFunil] = useState("");
  const [erro, setErro] = useState<{ campo: string; frase: string } | null>(null);
  const envio = useRef({ corpo: "", chave: "" });
  const funis = usePipelinesDaPaleta(tipo === "executar");

  const ativos = (equipe.data ?? []).filter((x) => x.ativo && !x.arquivado_em);
  // Quem veio no endereço e não pode receber tarefa não segue escondido no pedido.
  const trabalhador = equipe.data && !ativos.some((x) => x.id === escolhido) ? "" : escolhido;

  function montar(): PedirTarefa {
    const corpo: PedirTarefa = {
      titulo: titulo.trim() || tituloDoPedido(pedido),
      pedido: pedido.trim(),
      tipo,
      prioridade,
      trabalhador_id: (tipo !== "contribuir" && trabalhador) || null,
    };
    if (objetivo.trim()) corpo.objetivo = objetivo.trim();
    if (criterio.trim()) corpo.criterio = criterio.trim();
    if (prazo) corpo.prazo_em = instanteNoFuso(prazo, fuso);
    if (verba) corpo.verba_centavos = Math.round(Number(verba.replace(",", ".")) * 100);
    // O pedido de melhoria do sistema sai da empresa: vai sem ligação com tarefa nem com registro.
    if (tipo !== "contribuir" && inicial.depende_de) corpo.depende_de = [inicial.depende_de];
    if (tipo !== "contribuir" && inicial.vinculo) corpo.vinculos = [inicial.vinculo];
    if (tipo !== "contribuir" && assistente) corpo.assistente = assistente;
    if (tipo !== "contribuir" && canal) corpo.canal_id = canal;
    if (tipo !== "contribuir" && funil) corpo.pipeline_id = funil;
    if (tipo === "investigar") {
      corpo.modo_de_leitura = modo;
      if (periodo === "datas") {
        corpo.de = de;
        corpo.ate = ate;
      } else if (periodo === "1") {
        corpo.de = corpo.ate = diaCivil(fuso, 1);
      } else {
        corpo.de = diaCivil(fuso, Number(periodo) - 1);
        corpo.ate = diaCivil(fuso);
      }
    }
    if (tipo === "executar") {
      corpo.autonomia = 4;
      corpo.mandato = {
        operacoes,
        max_itens: Number(maximo),
        valido_ate: instanteNoFuso(`${validoAte}T23:59:59`, fuso),
        ...(funil ? { pipeline_id: funil } : {}),
      };
    }
    return corpo;
  }

  function problema(corpo: PedirTarefa): { campo: string; frase: string } | null {
    if (corpo.pedido.length < 3) return { campo: "pedido", frase: t("Escreva o que você quer que a equipe faça.") };
    if (tipo === "investigar" && periodo === "datas" && (!de || !ate || de > ate)) {
      return { campo: "periodo", frase: t("Escolha as duas datas, com a primeira antes da segunda.") };
    }
    if (tipo === "executar" && operacoes.length === 0) {
      return { campo: "regra", frase: t("Escolha pelo menos uma coisa que a equipe pode fazer sozinha.") };
    }
    const lido = pedirTarefaSchema.safeParse(corpo);
    if (lido.success) return null;
    const campo = String(lido.error.issues[0]?.path[0] ?? "");
    return campo === "mandato"
      ? { campo: "regra", frase: t("Confira a quantidade e a data da regra.") }
      : campo === "verba_centavos"
        ? { campo, frase: t("Escreva um valor entre 0 e 1.000 dólares.") }
        : { campo: campo === "titulo" ? "titulo" : "pedido", frase: t("Confira o tamanho dos textos: algum passou do limite.") };
  }

  function enviar(e: FormEvent) {
    e.preventDefault();
    const corpo = montar();
    const falha = problema(corpo);
    setErro(falha);
    if (falha) {
      document.getElementById(`nova-${falha.campo}`)?.focus();
      return;
    }
    const texto = JSON.stringify(corpo);
    if (envio.current.corpo !== texto) envio.current = { corpo: texto, chave: randomId() };
    criar.mutate(
      { ...corpo, chave: envio.current.chave },
      {
        onSuccess: ({ id }) => {
          toast.success(t("Tarefa criada."));
          router.push(`/app/trabalhadores/tarefas/${id}`);
        },
      },
    );
  }

  const erroDe = (campo: string) => (erro?.campo === campo ? erro.frase : undefined);

  return (
    <CascaDeDetalhe voltar="/app/trabalhadores" rotuloDeVoltar={t("Trabalhadores")}>
      <h1 className="text-xl font-semibold">{t("Nova tarefa")}</h1>
      {equipe.data && ativos.length === 0 && tipo !== "contribuir" ? (
        <Aviso
          tom="atencao"
          titulo={t("Sua equipe ainda não tem ninguém ligado.")}
          acao={
            <Button asChild variant="outline">
              <Link href="/app/trabalhadores/equipe">{t("Montar a equipe")}</Link>
            </Button>
          }
        >
          {t("A tarefa só começa quando houver um trabalhador para fazê-la.")}
        </Aviso>
      ) : null}
      {inicial.depende_de && tipo !== "contribuir" ? (
        <Aviso titulo={t("Esta tarefa só começa quando a tarefa de onde você veio for concluída.")} />
      ) : null}
      <form onSubmit={enviar} noValidate>
        <Card className="space-y-6 p-4 sm:p-6">
          <Field
            id="nova-pedido"
            label={t("O que você quer que a equipe faça?")}
            description={t("Não escreva nome, telefone nem outros dados de clientes.")}
            error={erroDe("pedido")}
          >
            <Textarea rows={4} maxLength={8000} value={pedido} onChange={(e) => setPedido(e.target.value)} />
          </Field>

          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-medium">{t("O que ela pode fazer com isso?")}</legend>
            {INTENCOES.filter((i) => administra || !i.so_admin).map((i) => (
              <RadioField
                key={i.valor}
                name="intencao"
                value={i.valor}
                checked={tipo === i.valor}
                onChange={() => setTipo(i.valor)}
                label={t(i.rotulo)}
                description={t(i.explica)}
              />
            ))}
          </fieldset>

          <div className="space-y-2">
            <p className="text-xs text-text-muted">{t("Ideias para começar")}</p>
            <div className="flex flex-wrap gap-2">
              {SUGESTOES.map((s) =>
                s.tipo === tipo ? (
                  <Button
                    key={s.texto}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-auto min-h-11 whitespace-normal py-1 text-left lg:h-auto lg:min-h-8"
                    onClick={() => setPedido(t(s.texto))}
                  >
                    {t(s.texto)}
                  </Button>
                ) : null,
              )}
            </div>
          </div>

          {tipo === "investigar" ? (
            <>
              <FieldRow cols={2}>
                <Field label={t("Período")} error={erroDe("periodo")} id="nova-periodo">
                  <NativeSelect value={periodo} onChange={(e) => setPeriodo(e.target.value as typeof periodo)}>
                    <option value="1">{t("Ontem")}</option>
                    <option value="7">{t("Últimos 7 dias")}</option>
                    <option value="30">{t("Últimos 30 dias")}</option>
                    <option value="datas">{t("Escolher datas")}</option>
                  </NativeSelect>
                </Field>
                <Field label={t("Leitura")} description={t(MODO_EXPLICA[modo])}>
                  <NativeSelect value={modo} onChange={(e) => setModo(e.target.value as ModoDeLeitura)}>
                    {MODOS_DE_LEITURA.map((m) => (
                      <option key={m} value={m}>
                        {t(MODO[m])}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              </FieldRow>
              {periodo === "datas" ? (
                <FieldRow cols={2}>
                  <Field label={t("De")}>
                    <Input type="date" value={de} max={ate || undefined} onChange={(e) => setDe(e.target.value)} />
                  </Field>
                  <Field label={t("Até")}>
                    <Input type="date" value={ate} min={de || undefined} onChange={(e) => setAte(e.target.value)} />
                  </Field>
                </FieldRow>
              ) : null}
            </>
          ) : null}

          {tipo === "executar" ? (
            <fieldset id="nova-regra" tabIndex={-1} className="space-y-4 rounded-lg border border-border p-4">
              <legend className="px-1 text-sm font-medium">{t("A regra")}</legend>
              {(
                [
                  ["negocios.tarefa", t("Criar tarefas para a equipe")],
                  ["negocios.mover", t("Mover negócios de etapa")],
                ] as const
              ).map(([chave, rotulo]) => (
                <CheckboxField
                  key={chave}
                  label={rotulo}
                  checked={operacoes.includes(chave)}
                  onChange={(e) =>
                    setOperacoes((o) => (e.target.checked ? [...o, chave] : o.filter((x) => x !== chave)))
                  }
                />
              ))}
              <FieldRow cols={3}>
                <Field label={t("No máximo, quantos negócios")}>
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={LIMITES.itensPorLote}
                    value={maximo}
                    onChange={(e) => setMaximo(e.target.value)}
                  />
                </Field>
                <Field label={t("A regra vale até")}>
                  <Input
                    type="date"
                    min={diaCivil(fuso)}
                    value={validoAte}
                    onChange={(e) => setValidoAte(e.target.value)}
                  />
                </Field>
                <Field
                  label={t("Só neste funil")}
                  description={funis.isError ? t("Não foi possível carregar os funis. Recarregue a página para escolher um.") : undefined}
                >
                  <NativeSelect value={funil} onChange={(e) => setFunil(e.target.value)}>
                    <option value="">{t("Todos os funis")}</option>
                    {(funis.data ?? []).map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              </FieldRow>
              {erroDe("regra") ? (
                <p role="alert" className="text-xs text-error-fg">
                  {erroDe("regra")}
                </p>
              ) : null}
              <p className="text-xs text-text-muted">
                {t("Nenhuma mensagem é enviada a clientes por esta regra.")}
              </p>
            </fieldset>
          ) : null}

          {tipo === "contribuir" ? null : (
            <Field
              label={t("Quem faz")}
              description={
                equipe.isError ? t("Não foi possível carregar a equipe. A tarefa pode ser criada assim mesmo.") : undefined
              }
            >
              <NativeSelect value={trabalhador} onChange={(e) => setEscolhido(e.target.value)}>
                <option value="">{t("A equipe decide")}</option>
                {ativos.map((x) => (
                  <option key={x.id} value={x.id} disabled={conta.deOutraPessoa(x)}>
                    {conta.rotulo(x)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}

          {tipo === "executar" ? <AvisoDaRegra equipe={ativos} escolhido={trabalhador} /> : null}

          <Detalhes titulo={t("Mais opções")}>
            <div className="space-y-4">
              {/* Na regra, o funil é escolhido junto dela. */}
              {tipo === "contribuir" ? null : (
                <CamposDoRecorte
                  valor={{ canal, funil }}
                  semFunil={tipo === "executar"}
                  aoMudar={(r) => {
                    if (r.canal !== undefined) setCanal(r.canal);
                    if (r.funil !== undefined) setFunil(r.funil);
                  }}
                />
              )}
              <Field id="nova-titulo" label={t("Título")} description={t("Em branco, usamos a primeira linha do pedido.")} error={erroDe("titulo")}>
                <Input maxLength={140} value={titulo} onChange={(e) => setTitulo(e.target.value)} />
              </Field>
              <FieldRow cols={2}>
                <Field label={t("Objetivo")}>
                  <Textarea rows={2} maxLength={1000} value={objetivo} onChange={(e) => setObjetivo(e.target.value)} />
                </Field>
                <Field label={t("Como saber que ficou pronto")}>
                  <Textarea rows={2} maxLength={1000} value={criterio} onChange={(e) => setCriterio(e.target.value)} />
                </Field>
              </FieldRow>
              <FieldRow cols={3}>
                <Field label={t("Prioridade")}>
                  <NativeSelect value={prioridade} onChange={(e) => setPrioridade(e.target.value as Prioridade)}>
                    {PRIORIDADES.map((p) => (
                      <option key={p} value={p}>
                        {t(PRIORIDADE[p])}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
                <Field label={t("Prazo")}>
                  <Input type="datetime-local" value={prazo} onChange={(e) => setPrazo(e.target.value)} />
                </Field>
                <Field
                  id="nova-verba_centavos"
                  label={t("Gasto máximo em dólares")}
                  description={t("Vale para quem usa chave de API.")}
                  error={erroDe("verba_centavos")}
                >
                  <Input inputMode="decimal" value={verba} onChange={(e) => setVerba(e.target.value)} />
                </Field>
              </FieldRow>
            </div>
          </Detalhes>

          <div className="flex justify-end gap-2">
            <Button asChild variant="ghost">
              <Link href="/app/trabalhadores">{t("Cancelar")}</Link>
            </Button>
            <Button type="submit" disabled={criar.isPending}>
              {criar.isPending ? t("Criando.") : t("Criar tarefa")}
            </Button>
          </div>
        </Card>
      </form>
    </CascaDeDetalhe>
  );
}
