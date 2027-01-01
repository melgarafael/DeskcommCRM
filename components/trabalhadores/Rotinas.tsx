"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/empty/EmptyState";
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
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { rotinaMudou, useCriarRotina, useExcluirRotina, useMudarRotina, useSimularRotina } from "@/hooks/trabalhadores/acoes";
import { useDisparos, useEquipe, useRotinas } from "@/hooks/trabalhadores/consultas";
import { MODOS_DE_LEITURA, type ModoDeLeitura, type TipoDeTarefa } from "@/lib/trabalhadores/contratos";
import { LIMIAR_DO_EVENTO, criarRotinaSchema, olharCurto, olharSugerido, type Gatilho, type Rotina } from "@/lib/trabalhadores/respostas";
import { ArrowsClockwise, Plus } from "@/lib/ui/icons";

import { CamposDoGatilho, gatilhoInicial, gatilhoPronto, nomeDoDia } from "./CamposDoGatilho";
import { CamposDoRecorte } from "./CamposDoRecorte";
import { useContaDoTrabalhador } from "./contas";
import { enderecoDaEntrega } from "./DetalheDaTarefa";
import { dataHora, numero } from "./formatos";
import { Aviso, CarregarMais, Casca, Consulta, Detalhes, Lista, apagado, useFormato, useMotivo, useTitulo } from "./pecas";
import { DISPARO, EVENTO_DE_ROTINA, MODO, TIPO_DE_TAREFA, comoRetomarARotina } from "./rotulos";

export function Rotinas() {
  const { t } = useFormato();
  const consulta = useRotinas();
  const [aberta, setAberta] = useState<Rotina | "nova" | null>(null);
  return (
    <Casca aba="/app/trabalhadores/rotinas">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-text-muted">
          {t("A equipe trabalha sozinha nos horários ou nos acontecimentos que você escolher.")}
        </p>
        <Button variant="outline" onClick={() => setAberta("nova")}>
          <Plus aria-hidden />
          {t("Nova rotina")}
        </Button>
      </div>
      <Consulta
        consulta={consulta}
        estaVazio={(l) => l.length === 0}
        vazio={
          <EmptyState
            icon={ArrowsClockwise}
            headline="Nenhuma rotina ainda"
            subcopy="Comece com uma revisão por semana das conversas que a IA não soube responder."
            primary={{ label: t("Criar a primeira rotina"), onClick: () => setAberta("nova") }}
          />
        }
      >
        {(rotinas) => (
          <Lista rotulo={t("Rotinas")}>
            {rotinas.map((r) => (
              <LinhaDaRotina key={r.id} rotina={r} aoEditar={() => setAberta(r)} />
            ))}
          </Lista>
        )}
      </Consulta>
      {aberta ? (
        <FormularioDaRotina rotina={aberta === "nova" ? null : aberta} aoFechar={() => setAberta(null)} />
      ) : null}
    </Casca>
  );
}

function useQuando(): (r: Rotina) => string {
  const { t, tag } = useFormato();
  return ({ gatilho: g }) => {
    if (g.gatilho === "horario") {
      return g.periodicidade === "diaria"
        ? t("Todos os dias, às {hora}").replace("{hora}", g.hora)
        : t("Toda semana, {dia}, às {hora}")
            .replace("{dia}", nomeDoDia(g.dia_semana ?? 1, tag))
            .replace("{hora}", g.hora);
    }
    const limiar = LIMIAR_DO_EVENTO[g.evento];
    const valor = limiar ? g.parametros[limiar.chave] : undefined;
    const base = t(EVENTO_DE_ROTINA[g.evento]);
    if (limiar?.daEmpresa && valor === undefined) return `${base} (${t("espera longa da configuração")})`;
    if (!limiar || typeof valor !== "number") return base;
    const medida = { dias: t("{n} dias"), minutos: t("{n} min"), percentual: "{n}%" }[limiar.chave];
    return `${base} (${medida.replace("{n}", String(valor))})`;
  };
}

function LinhaDaRotina({ rotina: r, aoEditar }: { rotina: Rotina; aoEditar: () => void }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  const motivo = useMotivo();
  const quando = useQuando();
  const mudar = useMudarRotina();
  const excluir = useExcluirRotina();
  const simular = useSimularRotina();
  const [excluindo, setExcluindo] = useState(false);
  const [historico, setHistorico] = useState(false);
  const nome = titulo(r.titulo);
  const s = simular.data;
  const ancora = `rotina-${r.id}`;
  // O aviso da Central traz até aqui, e a lista só aparece depois que o navegador já procurou a âncora.
  useEffect(() => {
    if (window.location.hash === `#${ancora}`) document.getElementById(ancora)?.scrollIntoView({ block: "center" });
  }, [ancora]);
  return (
    <li id={ancora} className="space-y-3 px-4 py-4 sm:px-5">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium [overflow-wrap:anywhere]">{nome}</p>
          <p className="text-sm text-text-muted">
            {quando(r)}
            {` · ${r.trabalhador?.nome ?? t("A equipe decide quem faz")}`}
          </p>
          {r.canal || r.funil ? (
            <p className="text-sm text-text-muted">
              {[
                r.canal ? `${t("Só do canal")}: ${r.canal.nome ?? t("não está mais disponível")}` : null,
                r.funil ? `${t("Só do funil")}: ${r.funil.nome ?? t("não está mais disponível")}` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}
          <p className="text-sm text-text-muted">
            {r.ativa && r.proxima_em
              ? `${t("Próxima vez")}: ${dataHora(r.proxima_em, tag, fuso)}`
              : r.ativa
                ? t("Ligada. Roda quando acontecer.")
                : t("Pausada")}
          </p>
        </div>
        <Switch
          checked={r.ativa}
          disabled={mudar.isPending}
          aria-label={t("Rotina {nome} ligada").replace("{nome}", nome)}
          onCheckedChange={(ativa) => mudar.mutate({ id: r.id, ativa })}
        />
      </div>
      {r.motivo_pausa ? (
        <Aviso tom="atencao" titulo={r.ativa ? t("A rotina está esperando a conta.") : t("A rotina foi pausada sozinha.")}>
          {`${motivo(r.motivo_pausa)} ${t(comoRetomarARotina(r.motivo_pausa))}`}
        </Aviso>
      ) : null}
      {r.ultimo_disparo?.situacao === "pulou" ? (
        <p className="text-sm text-warning-fg">
          {t("Da última vez, foi pulada:")} {motivo(r.ultimo_disparo.motivo)}
        </p>
      ) : null}
      {r.ultima_entrega ? (
        <p className="text-sm">
          <span className="text-text-muted">{t("Última entrega")}: </span>
          <Link href={enderecoDaEntrega(r.ultima_entrega)} className="underline underline-offset-4">
            {titulo(r.ultima_entrega.titulo)}
          </Link>
          <span className="text-text-muted">{` · ${dataHora(r.ultima_entrega.criada_em, tag, fuso)}`}</span>
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={aoEditar}>
          {t("Editar")}
        </Button>
        <Button variant="outline" size="sm" disabled={simular.isPending} onClick={() => simular.mutate(r.id)}>
          {t("Simular agora")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setExcluindo(true)}>
          {t("Excluir")}
        </Button>
      </div>
      {s ? (
        <div role="status">
          <Aviso
            titulo={
              s.dispararia
                ? s.quantidade === null
                  ? t("Se rodasse agora, criaria uma tarefa. Há conversas demais no período para contar as deste funil.")
                  : (s.cortada
                      ? t("Se rodasse agora, criaria uma tarefa com mais de {n} itens.")
                      : s.quantidade === 1
                        ? t("Se rodasse agora, criaria uma tarefa com 1 item.")
                        : t("Se rodasse agora, criaria uma tarefa com {n} itens.")
                    ).replace("{n}", numero(s.quantidade, t, tag))
                : t("Se rodasse agora, não criaria nada.")
            }
          >
            {!s.dispararia ? <p>{motivo(s.motivo)}</p> : null}
            {s.exemplos.length > 0 ? (
              <p>{s.exemplos.map((e) => e.rotulo ?? t("sem nome")).join(", ")}</p>
            ) : null}
            <p>{t("Foi só uma simulação: nada foi criado.")}</p>
          </Aviso>
        </div>
      ) : null}
      <Detalhes titulo={t("Histórico")} aoAbrir={setHistorico}>
        <Historico rotinaId={r.id} aberto={historico} />
      </Detalhes>
      <AlertDialog open={excluindo} onOpenChange={setExcluindo}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Excluir a rotina “{nome}”?").replace("{nome}", nome)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Ela para de rodar e o histórico dela some. As tarefas que já criou continuam na lista.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Voltar")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => excluir.mutate(r.id)}>{t("Excluir rotina")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

function Historico({ rotinaId, aberto }: { rotinaId: string; aberto: boolean }) {
  const { t, tag, fuso } = useFormato();
  const motivo = useMotivo();
  const consulta = useDisparos(rotinaId, aberto);
  if (!aberto) return null;
  return (
    <div className="space-y-3">
      <Consulta
        consulta={{ ...consulta, data: consulta.data?.pages.flatMap((p) => p.data) }}
        estaVazio={(l) => l.length === 0}
        vazio={<p className="text-sm text-text-muted">{t("Ainda não rodou. Use “Simular agora” para ver o que ela faria.")}</p>}
      >
        {(disparos) => (
          <ul className="space-y-3 text-sm">
            {disparos.map((d) => (
              <li key={d.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <time dateTime={d.em} className="text-xs text-text-muted">
                  {dataHora(d.em, tag, fuso)}
                </time>
                <Badge variant={d.situacao === "pulou" ? "warning" : "neutral"}>{t(DISPARO[d.situacao])}</Badge>
                {d.situacao === "pulou" ? <span className="text-text-muted">{motivo(d.motivo)}</span> : null}
                {d.tarefa_id ? (
                  <Link href={`/app/trabalhadores/tarefas/${d.tarefa_id}`} className="underline underline-offset-4">
                    {t("Ver a tarefa")}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Consulta>
      <CarregarMais consulta={consulta} />
    </div>
  );
}

const TIPOS = ["investigar", "preparar"] as const satisfies readonly TipoDeTarefa[];

interface Campos {
  titulo: string;
  pedido: string;
  tipo: TipoDeTarefa;
  trabalhador: string;
  gatilho: Gatilho;
  /** Nulo: a pessoa ainda não escolheu, e o olhar acompanha o acontecimento. */
  dias: string | null;
  modo: ModoDeLeitura;
  maximo: string;
  canal: string;
  funil: string;
}
const legivel = (texto: string | null): string => (texto === null || apagado(texto) ? "" : texto);
const camposDe = (r: Rotina | null, fuso: string): Campos => ({
  titulo: legivel(r?.titulo ?? null),
  pedido: legivel(r?.pedido ?? null),
  tipo: r?.tipo ?? "investigar",
  trabalhador: r?.trabalhador?.id ?? "",
  gatilho: r?.gatilho ?? gatilhoInicial(fuso),
  dias: r ? String(r.dias) : null,
  modo: r?.modo_de_leitura ?? "rapida",
  maximo: r?.max_alvos ? String(r.max_alvos) : "",
  canal: r?.canal?.id ?? "",
  funil: r?.funil?.id ?? "",
});

/** Uma palavra com a pontuação colada nela. Com hífen é uma só. */
const PALAVRA = /[^\p{L}\p{M}\p{N}\s]*([\p{L}\p{M}\p{N}]+(?:-[\p{L}\p{M}\p{N}]+)*)[^\p{L}\p{M}\p{N}\s]*/gu;
/** "sexta-feira" é o dia "sexta": trocar o dia não repete palavra antiga. */
const DIA_DA_SEMANA = /^(segunda|terca|quarta|quinta|sexta|[2-6]ª)(s?)-feiras?$/i;
/** As partes que o hífen, o número ou a maiúscula no meio separam: "MarinaPrado", "Ana1". */
const partesDe = (palavra: string): string[] =>
  (palavra.normalize("NFD").replace(/\p{M}/gu, "").replace(DIA_DA_SEMANA, "$1$2").match(/\p{N}+|\p{Lu}*[^\p{Lu}\p{N}-]+|\p{Lu}+/gu) ?? []).map((p) =>
    p.toLowerCase(),
  );
const semAcento = (palavra: string): string => palavra.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** Menor que isto, a parte só sai junto com as outras: o "h" de "10h" não é pedaço de nome. */
const PEDACO = 3;
/** Palavra antiga menor que isto cabe por acaso dentro de outra: "para" em "parabéns". */
const EMENDA = 5;
/** No começo da palavra basta isto: "Joãozinho". A exceção é a preposição, por causa de "parabéns". */
const COMECO = 4;

/**
 * O que a pessoa escreveu por cima de um texto que depois foi apagado: só as palavras inteiras que não vêm dele. Na
 * dúvida a palavra sai, e o aviso junto do campo pede para conferir.
 */
function soODigitado(antigo: string, agora: string): string {
  const emOrdem = [...antigo.matchAll(PALAVRA)].flatMap((m) => partesDe(m[1]!));
  const [antigas, emendadas] = [[...new Set(emOrdem)], emOrdem.join("")];
  const inteiras = [...new Set([...antigo.matchAll(PALAVRA)].map((m) => semAcento(m[1]!)))];
  // A palavra toda, seja qual for a mistura de maiúsculas.
  const repete = (palavra: string) =>
    inteiras.some((a) => palavra === a || (a.length >= COMECO && a !== "para" && palavra.startsWith(a)));
  const veioDele = (p: string) =>
    (p.length >= PEDACO && antigas.some((a) => a.includes(p) || (a.length >= EMENDA && p.includes(a)))) ||
    (p.length >= EMENDA && emendadas.includes(p));
  const sai = (partes: string[]) => partes.every((p) => antigas.includes(p)) || partes.some(veioDele);
  return agora
    .replace(PALAVRA, (trecho, palavra: string) => (repete(semAcento(palavra)) || sai(partesDe(palavra)) ? " " : trecho))
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .trim();
}

/**
 * A rotina mudou com o formulário aberto: fica o que a pessoa mexeu, e o resto passa a ser o de agora. `vistas`: todas
 * as versões que passaram por este formulário, da primeira à última. O que foi apagado não volta de nenhuma delas.
 */
function juntar(tela: Campos, vistas: readonly Rotina[], nova: Rotina, fuso: string): Campos {
  const [antes, agora] = [camposDe(vistas.at(-1)!, fuso), camposDe(nova, fuso)];
  const mexeu = (c: keyof Campos) => JSON.stringify(tela[c]) !== JSON.stringify(antes[c]);
  const junto = Object.fromEntries((Object.keys(tela) as (keyof Campos)[]).map((c) => [c, mexeu(c) ? tela[c] : agora[c]])) as unknown as Campos;
  const TEXTOS = ["titulo", "pedido"] as const;
  // Só na recarga que traz o apagamento: o que a pessoa escreve depois dela é dela, e fica inteiro.
  const antigo = TEXTOS.filter((c) => apagado(nova[c]) && !apagado(vistas.at(-1)![c])).flatMap((c) => vistas.map((v) => legivel(v[c]))).join(" ");
  for (const c of TEXTOS) if (mexeu(c) && antigo.trim()) junto[c] = soODigitado(antigo, tela[c]);
  return junto;
}

function FormularioDaRotina({ rotina, aoFechar }: { rotina: Rotina | null; aoFechar: () => void }) {
  const { t, fuso } = useFormato();
  const equipe = useEquipe();
  const conta = useContaDoTrabalhador();
  const rotinas = useRotinas();
  const criar = useCriarRotina();
  const mudar = useMudarRotina();
  /** A rotina como a pessoa a viu: é a versão dela que vai ao salvar. */
  const [vistas, setVistas] = useState<readonly Rotina[]>(rotina ? [rotina] : []);
  const vista = vistas.at(-1) ?? null;
  const [campos, setCampos] = useState(() => camposDe(rotina, fuso));
  const trocar = (mudou: Partial<Campos>) => setCampos((c) => ({ ...c, ...mudou }));
  const { titulo, pedido, tipo, trabalhador, gatilho, modo, maximo, canal, funil } = campos;
  const dias = campos.dias ?? String(olharSugerido(gatilho));
  const [erro, setErro] = useState<string | null>(null);

  // Rotina de tipo que o formulário não oferece (veio de outro caminho) conserva o tipo dela.
  const tipos: readonly TipoDeTarefa[] = (TIPOS as readonly TipoDeTarefa[]).includes(tipo) ? TIPOS : [...TIPOS, tipo];
  const salvando = criar.isPending || mudar.isPending;

  async function recarregar() {
    const { data, isError } = await rotinas.refetch();
    const nova = data?.find((r) => r.id === vista?.id);
    if (isError || !vista || !nova) {
      setErro(isError ? t("Não foi possível carregar.") : t("Esta rotina não existe mais."));
      return;
    }
    setCampos((tela) => juntar(tela, vistas, nova, fuso));
    setVistas([...vistas, nova]);
    setErro(null);
    mudar.reset();
  }

  const avisoDeApagado = (campo: "titulo" | "pedido") =>
    vista && apagado(vista[campo]) ? (
      <span role="status" className="block text-warning-fg">
        {t("O texto anterior foi apagado por privacidade. Confira o que está escrito aqui antes de salvar.")}
      </span>
    ) : null;

  function salvar(e: FormEvent) {
    e.preventDefault();
    const lido = criarRotinaSchema.safeParse({
      titulo,
      pedido,
      tipo,
      trabalhador_id: trabalhador || null,
      gatilho,
      dias: Number(dias),
      modo_de_leitura: tipo === "investigar" ? modo : null,
      max_alvos: maximo ? Number(maximo) : null,
      autonomia: vista?.autonomia ?? 2,
      canal_id: canal || null,
      pipeline_id: funil || null,
    });
    if (!lido.success || !gatilhoPronto(gatilho)) {
      const campo = lido.success ? "gatilho" : lido.error.issues[0]?.path[0];
      setErro(
        campo === "titulo"
          ? t("Dê um nome para a rotina.")
          : campo === "pedido"
            ? t("Escreva o que a equipe deve fazer.")
            : t("Confira os números, o dia e o horário."),
      );
      return;
    }
    setErro(null);
    const aoSalvar = {
      onSuccess: () => {
        toast.success(rotina ? t("Rotina salva.") : t("Rotina criada."));
        aoFechar();
      },
    };
    if (!vista) return criar.mutate(lido.data, aoSalvar);
    // Texto que a pessoa não trocou não vai: o servidor confere pela versão que ela viu.
    const { titulo: nome, pedido: oQue, ...resto } = lido.data;
    mudar.mutate(
      {
        id: vista.id,
        versao: vista.versao,
        ...resto,
        ...(nome === vista.titulo ? {} : { titulo: nome }),
        ...(oQue === vista.pedido ? {} : { pedido: oQue }),
      },
      aoSalvar,
    );
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && aoFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{rotina ? t("Editar rotina") : t("Nova rotina")}</DialogTitle>
          <DialogDescription>{t("Rotina prepara e informa. Mudança continua esperando a sua aprovação.")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={salvar} className="space-y-4" noValidate>
          <Field label={t("Nome da rotina")} description={avisoDeApagado("titulo")}>
            <Input maxLength={140} value={titulo} onChange={(e) => trocar({ titulo: e.target.value })} />
          </Field>
          <Field
            label={t("O que a equipe deve fazer?")}
            description={
              <>
                {avisoDeApagado("pedido")}
                {t("Não escreva nome, telefone nem outros dados de clientes.")}
              </>
            }
          >
            <Textarea rows={3} maxLength={8000} value={pedido} onChange={(e) => trocar({ pedido: e.target.value })} />
          </Field>
          <CamposDoGatilho valor={gatilho} aoMudar={(g) => trocar({ gatilho: g })} />
          <FieldRow cols={2}>
            <Field label={t("O que pode fazer")}>
              <NativeSelect value={tipo} onChange={(e) => trocar({ tipo: e.target.value as TipoDeTarefa })}>
                {tipos.map((x) => (
                  <option key={x} value={x}>
                    {t(TIPO_DE_TAREFA[x])}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label={t("Quem faz")}>
              <NativeSelect value={trabalhador} onChange={(e) => trocar({ trabalhador: e.target.value })}>
                <option value="">{t("A equipe decide")}</option>
                {(equipe.data ?? [])
                  .filter((x) => (x.ativo && !x.arquivado_em) || x.id === trabalhador)
                  .map((x) => (
                    <option key={x.id} value={x.id} disabled={conta.deOutraPessoa(x)}>
                      {conta.rotulo(x)}
                    </option>
                  ))}
              </NativeSelect>
            </Field>
          </FieldRow>
          <FieldRow cols={3}>
            <Field
              label={t("Quantos dias para trás")}
              description={
                olharCurto(gatilho, Number(dias))
                  ? t("Olhe mais dias do que o tempo parado, ou a equipe não vai ver a última conversa.")
                  : undefined
              }
            >
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={90}
                value={dias}
                onChange={(e) => trocar({ dias: e.target.value })}
              />
            </Field>
            {tipo === "investigar" ? (
              <Field label={t("Leitura")}>
                <NativeSelect value={modo} onChange={(e) => trocar({ modo: e.target.value as ModoDeLeitura })}>
                  {MODOS_DE_LEITURA.map((m) => (
                    <option key={m} value={m}>
                      {t(MODO[m])}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            ) : null}
            <Field label={t("Máximo de itens por vez")}>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={200}
                value={maximo}
                placeholder={t("Sem escolha")}
                onChange={(e) => trocar({ maximo: e.target.value })}
              />
            </Field>
          </FieldRow>
          {tipo === "contribuir" ? null : (
            <Detalhes titulo={t("Mais opções")}>
              <CamposDoRecorte valor={{ canal, funil }} aoMudar={trocar} atuais={[vista?.canal ?? null, vista?.funil ?? null]} />
            </Detalhes>
          )}
          {rotinaMudou(mudar.error) ? (
            <div role="alert">
              <Aviso
                tom="atencao"
                titulo={t("A rotina mudou depois que você abriu esta tela. Nada foi salvo.")}
                acao={
                  <Button type="button" variant="outline" disabled={rotinas.isFetching} onClick={() => void recarregar()}>
                    {t("Recarregar")}
                  </Button>
                }
              >
                {t("Ao recarregar, o que você digitou continua aqui, e o resto passa a mostrar a rotina como ela está agora.")}
              </Aviso>
            </div>
          ) : null}
          {erro ? (
            <p role="alert" className="text-sm text-error-fg">
              {erro}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={aoFechar}>
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={salvando || rotinaMudou(mudar.error)}>
              {salvando ? t("Salvando.") : t("Salvar rotina")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
