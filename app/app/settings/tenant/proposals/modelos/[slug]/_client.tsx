"use client";
import { CheckboxField } from "@/components/ui/checkbox";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { ApiSuccess } from "@/lib/api/wrappers";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import type { NegocioParaProposta } from "@/lib/propostas/buscar-negocios";
import { MAXIMO_HTML_LAYOUT, MAXIMO_RECURSOS_LAYOUT } from "@/lib/propostas/html/recursos-identidade";
import { camposMapeaveisDoHtml, mapearCampoDoHtml } from "@/lib/propostas/html/mapear-campos";
import {
  ondePreencher,
  rotuloDaVariavel,
  rotulosDoNegocio,
  ROTULO_DA_VARIAVEL,
  type CampoDoFunilParaRotulo,
} from "@/lib/propostas/documento/rotulos-das-variaveis";
import { extrairVariaveis } from "@/lib/propostas/documento/variaveis";
import { CHAVE_DO_MODELO_IMPORTADO } from "../_client";

interface Secao { id: string; title: string; body: string; required: boolean; conditional: boolean }
interface Modelo { nome: string; descricao: string | null; sections: Secao[]; sectionOrder: string[]; origem?: string; mostrarItens?: boolean; mostrarCondicoes?: boolean; layoutHtml?: string | null }

/**
 * O nome legível de uma variável na tela.
 *
 * Rótulo de campo do funil é TEXTO QUE A EMPRESA DIGITOU: passa direto, sem
 * `t()` — traduzir dado do operador mudaria o dado na tela. Só o rótulo que o
 * produto define (`ROTULO_DA_VARIAVEL`) é traduzido.
 */
function RotuloDaVariavel({ caminho, rotulos }: { caminho: string; rotulos: Record<string, string> }) {
  const t = useT();
  const doFunil = rotulos[caminho];
  if (doFunil !== undefined) return <>{doFunil}</>;
  return <>{t(rotuloDaVariavel(caminho))}</>;
}

/** Variável que o sistema preenche sozinho — nunca é pergunta ao cliente. */
function ehCalculadaPeloSistema(caminho: string): boolean {
  return (
    caminho.startsWith("investment.") ||
    caminho.startsWith("proposta.") ||
    caminho.startsWith("commercial_terms.") ||
    caminho.startsWith("approval.") ||
    // `{{lead.<chave>}}` vem do CARD do negócio (#4533), não da conversa.
    caminho === "lead" ||
    caminho.startsWith("lead.") ||
    caminho === "client.name" ||
    caminho === "client.company_or_name"
  );
}

function idLivre(secoes: Secao[]): string {
  let n = secoes.length + 1;
  while (secoes.some((s) => s.id === `secao_${n}`)) n++;
  return `secao_${n}`;
}

export function EditorDeModelo({
  slug,
  camposDoFunil = [],
}: {
  slug: string;
  /** Os campos do negócio com o rótulo da empresa (#4533) — lidos no servidor. */
  camposDoFunil?: CampoDoFunilParaRotulo[];
}) {
  const t = useT();
  const router = useRouter();
  const [modelo, setModelo] = useState<Modelo | null>(null);
  const [erros, setErros] = useState<Array<{ campo: string; mensagem: string }>>([]);
  const [ocupado, setOcupado] = useState(false);
  const [negocios, setNegocios] = useState<NegocioParaProposta[] | null>(null);
  const [buscaNegocio, setBuscaNegocio] = useState("");
  const [negocioPrevia, setNegocioPrevia] = useState("");
  const [pdfPrevia, setPdfPrevia] = useState<string | null>(null);
  const [gerandoPrevia, setGerandoPrevia] = useState(false);
  const [imagens, setImagens] = useState<File[]>([]);
  const [enviandoImagens, setEnviandoImagens] = useState(false);
  const importado = slug === "novo";

  const rotulosDoNegocioDoFunil = useMemo(() => rotulosDoNegocio(camposDoFunil), [camposDoFunil]);

  useEffect(() => () => { if (pdfPrevia) URL.revokeObjectURL(pdfPrevia); }, [pdfPrevia]);

  useEffect(() => {
    if (importado) {
      try {
        const bruto = window.sessionStorage.getItem(CHAVE_DO_MODELO_IMPORTADO);
        if (bruto) {
          const m = JSON.parse(bruto) as Modelo;
          setModelo({ ...m, descricao: m.descricao ?? null, sections: m.sections.map((s) => ({ ...s })), sectionOrder: m.sectionOrder });
          return;
        }
      } catch {
        /* sem armazenamento: cai no aviso abaixo */
      }
      setModelo({ nome: "", descricao: null, sections: [], sectionOrder: [] });
      return;
    }
    const controller = new AbortController();
    apiClient
      .get<ApiSuccess<Modelo>>(`/api/v1/settings/proposal-templates/${slug}`, { signal: controller.signal })
      .then((res) => !controller.signal.aborted && setModelo(res.data))
      .catch((e: unknown) => !controller.signal.aborted && showApiError(e));
    return () => controller.abort();
  }, [slug, importado]);

  const variaveisUsadas = useMemo(() => {
    if (modelo?.layoutHtml) return extrairVariaveis(modelo.layoutHtml);
    return [...new Set((modelo?.sections ?? []).flatMap((s) => extrairVariaveis(s.body)))];
  }, [modelo]);

  const htmlAtual = modelo?.layoutHtml ?? "";
  const camposDoHtml = useMemo(() => {
    try { return { campos: camposMapeaveisDoHtml(htmlAtual), erro: null }; }
    catch (erro) { return { campos: [], erro: erro instanceof Error ? erro.message : "Não foi possível identificar os campos do HTML." }; }
  }, [htmlAtual]);

  /**
   * C4 — o que o sistema calcula sozinho não é pergunta ao cliente: sai do
   * quadro "Este modelo vai pedir ao cliente:". O resto (briefing, prazo,
   * itens, contato) é o que a IA vai precisar perguntar.
   */
  const pedidasAoCliente = useMemo(
    () => variaveisUsadas.filter((v) => modelo?.layoutHtml
      ? ["briefing", "campo_prazo"].includes(ondePreencher(v))
      : !ehCalculadaPeloSistema(v)),
    [variaveisUsadas, modelo?.layoutHtml],
  );

  if (!modelo) return <div className="p-6">{t("Carregando…")}</div>;
  const somenteLeitura = modelo.origem === "plataforma";
  const variaveisDisponiveis = [...new Set([...Object.keys(ROTULO_DA_VARIAVEL), ...Object.keys(rotulosDoNegocioDoFunil)])];

  const mudarSecao = (i: number, patch: Partial<Secao>) =>
    setModelo((m) => m && { ...m, sections: m.sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const mover = (i: number, delta: -1 | 1) =>
    setModelo((m) => {
      if (!m) return m;
      const j = i + delta;
      if (j < 0 || j >= m.sections.length) return m;
      const s = [...m.sections];
      [s[i], s[j]] = [s[j]!, s[i]!];
      return { ...m, sections: s };
    });

  async function salvar() {
    if (!modelo) return;
    setOcupado(true);
    setErros([]);
    const corpo = {
      nome: modelo.nome,
      descricao: modelo.descricao,
      sections: modelo.sections,
      section_order: modelo.sections.map((s) => s.id),
      mostrar_itens: modelo.mostrarItens ?? true,
      mostrar_condicoes: modelo.mostrarCondicoes ?? true,
      layout_html: modelo.layoutHtml ?? null,
    };
    try {
      if (importado) {
        await apiClient.post<ApiSuccess<{ slug: string }>>("/api/v1/settings/proposal-templates", { acao: "novo", ...corpo });
        try { window.sessionStorage.removeItem(CHAVE_DO_MODELO_IMPORTADO); } catch { /* ignore */ }
        router.push(`/app/settings/tenant/proposals/modelos?salvo=${encodeURIComponent(modelo.nome)}`);
      } else {
        await apiClient.patch(`/api/v1/settings/proposal-templates/${slug}`, corpo);
        router.push(`/app/settings/tenant/proposals/modelos?salvo=${encodeURIComponent(modelo.nome)}`);
      }
    } catch (e) {
      const detalhes = (e as { details?: { erros?: Array<{ campo: string; mensagem: string }> } }).details;
      if (detalhes?.erros) setErros(detalhes.erros);
      showApiError(e);
    } finally {
      setOcupado(false);
    }
  }

  async function buscarNegocios() {
    try {
      const res = await apiClient.get<ApiSuccess<NegocioParaProposta[]>>(`/api/v1/proposals/negocios?q=${encodeURIComponent(buscaNegocio)}`);
      setNegocios(res.data);
    } catch (erro) { showApiError(erro); }
  }

  async function gerarPrevia() {
    if (!modelo?.layoutHtml || !negocioPrevia) return;
    setGerandoPrevia(true);
    setPdfPrevia(null);
    try {
      const resposta = await fetch("/api/v1/proposals/previa-html", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lead_id: negocioPrevia, layout_html: modelo.layoutHtml }),
      });
      if (!resposta.ok) {
        const erro = await resposta.json().catch(() => null) as { error?: { message?: string } } | null;
        setErros([{ campo: "layout_html", mensagem: erro?.error?.message ?? "Não foi possível gerar a prévia do PDF." }]);
        return;
      }
      setPdfPrevia(URL.createObjectURL(await resposta.blob()));
    } catch {
      setErros([{ campo: "layout_html", mensagem: "Não foi possível gerar a prévia do PDF." }]);
    } finally { setGerandoPrevia(false); }
  }

  async function enviarImagens() {
    if (!modelo?.layoutHtml || !imagens.length) return;
    setEnviandoImagens(true);
    setErros([]);
    const corpo = new FormData();
    corpo.set("layout_html", modelo.layoutHtml);
    for (const imagem of imagens) corpo.append("imagens", imagem);
    try {
      const resposta = await fetch("/api/v1/settings/proposal-templates/recursos", { method: "POST", body: corpo });
      const json = await resposta.json() as { data?: { layout_html: string }; error?: { message: string } };
      if (!resposta.ok || !json.data) {
        setErros([{ campo: "layout_html", mensagem: json.error?.message ?? "Não foi possível guardar as imagens do layout." }]);
        return;
      }
      const html = json.data.layout_html;
      setModelo((atual) => atual && { ...atual, layoutHtml: html });
      setPdfPrevia(null);
      setImagens([]);
    } catch {
      setErros([{ campo: "layout_html", mensagem: "Não foi possível guardar as imagens do layout." }]);
    } finally { setEnviandoImagens(false); }
  }

  return (
    <div className="mx-auto grid w-full max-w-5xl gap-6 p-6 lg:grid-cols-[1fr_16rem]">
      <div className="space-y-4">
        {importado && modelo.sections.length === 0 && !modelo.layoutHtml ? (
          <p role="alert" className="text-sm text-amber-800">{t("O modelo importado não está mais disponível. Envie o arquivo de novo.")}</p>
        ) : null}
        {somenteLeitura ? (
          <p className="text-sm text-muted-foreground">{t("Este é um modelo da plataforma. Personalize-o na lista para editar.")}</p>
        ) : null}
        <label className="block space-y-1">
          <span className="text-sm font-medium">{t("Nome do modelo")}</span>
          <Input value={modelo.nome} disabled={somenteLeitura} onChange={(e) => setModelo({ ...modelo, nome: e.target.value })} />
        </label>

        <CheckboxField
          checked={modelo.mostrarItens ?? true}
          disabled={somenteLeitura}
          onChange={(e) => setModelo({ ...modelo, mostrarItens: e.target.checked })}
          label={t("Mostrar tabela de itens e total na proposta")}
        />
        <CheckboxField
          checked={modelo.mostrarCondicoes ?? true}
          disabled={somenteLeitura}
          onChange={(e) => setModelo({ ...modelo, mostrarCondicoes: e.target.checked })}
          label={t("Mostrar condições da proposta no PDF")}
        />
        <div className="space-y-2 rounded-lg border p-4">
          <label htmlFor="layout-html" className="text-sm font-medium">{t("Layout HTML personalizado")}</label>
          <p className="text-sm text-muted-foreground">{t("Cole o HTML ou escolha um arquivo de até 2 MB. Sem HTML, o PDF usa o layout padrão. Imagens podem estar incorporadas ou ser enviadas abaixo.")}</p>
          <Input type="file" accept=".html,text/html" disabled={somenteLeitura || gerandoPrevia} aria-label={t("Escolher arquivo HTML")} onChange={(e) => {
            const arquivo = e.target.files?.[0];
            if (!arquivo) return;
            if (arquivo.size > MAXIMO_HTML_LAYOUT) {
              setErros([{ campo: "layout_html", mensagem: "O HTML ultrapassa 2 MB." }]);
              return;
            }
            void arquivo.text().then((texto) => { setPdfPrevia(null); setModelo((atual) => atual && { ...atual, layoutHtml: texto }); })
              .catch(() => setErros([{ campo: "layout_html", mensagem: "Não foi possível ler o arquivo HTML." }]));
          }} />
          <Textarea id="layout-html" rows={10} disabled={somenteLeitura || gerandoPrevia || enviandoImagens} value={modelo.layoutHtml ?? ""} onChange={(e) => { setPdfPrevia(null); setModelo({ ...modelo, layoutHtml: e.target.value || null }); }} />
          <label className="block space-y-1 text-sm">
            <span>{t("Imagens do layout")}</span>
            <Input type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml" disabled={somenteLeitura || enviandoImagens || gerandoPrevia} onChange={(e) => {
              const arquivos = Array.from(e.target.files ?? []);
              if (arquivos.length > 20 || arquivos.reduce((n, f) => n + f.size, 0) > MAXIMO_RECURSOS_LAYOUT) {
                setImagens([]);
                setErros([{ campo: "layout_html", mensagem: "Envie até 20 imagens, com no máximo 5 MB no total." }]);
                return;
              }
              setImagens(arquivos);
            }} />
          </label>
          <p className="text-xs text-muted-foreground">{t("No HTML, use o nome do arquivo, como logo.png. Envie as imagens para vinculá-las ao layout. O total de imagens e fontes pode ter até 5 MB.")}</p>
          <Button type="button" variant="outline" disabled={somenteLeitura || !modelo.layoutHtml || !imagens.length || enviandoImagens || gerandoPrevia} onClick={() => void enviarImagens()}>
            {enviandoImagens ? t("Enviando…") : t("Vincular imagens ao layout")}
          </Button>
          {camposDoHtml.erro ? <p role="alert" className="text-sm text-destructive">{t(camposDoHtml.erro)}</p> : null}
          {camposDoHtml.campos.length ? (
            <section aria-label={t("Mapear campos do HTML")} className="space-y-3 border-t pt-3">
              <h2 className="text-sm font-medium">{t("Mapear campos do HTML")}</h2>
              <p className="text-xs text-muted-foreground">{t("Escolha qual dado do CRM preenche cada campo. O vínculo fica salvo no modelo e vale para a prévia e para o envio.")}</p>
              {camposDoHtml.campos.map((campo) => (
                <label key={`${campo.tipo}:${campo.chave}`} className="grid gap-1 text-sm sm:grid-cols-[minmax(8rem,1fr)_2fr] sm:items-center">
                  <span>{campo.chave.replaceAll("_", " ")}</span>
                  <select aria-label={`${t("Preencher campo")} ${campo.chave}`} className="min-w-0 rounded-md border bg-background p-2 text-sm" value={campo.variavel ?? ""} disabled={somenteLeitura || gerandoPrevia || enviandoImagens} onChange={(e) => {
                    try {
                      const html = mapearCampoDoHtml(modelo.layoutHtml ?? "", campo, e.target.value);
                      setModelo({ ...modelo, layoutHtml: html });
                      setPdfPrevia(null);
                    } catch (erro) { setErros([{ campo: "layout_html", mensagem: erro instanceof Error ? erro.message : "Não foi possível identificar os campos do HTML." }]); }
                  }}>
                    <option value="" disabled>{t("Escolha um campo do CRM")}</option>
                    {campo.variavel && !variaveisDisponiveis.includes(campo.variavel) ? <option value={campo.variavel} disabled>{t("Escolha um campo do CRM")}</option> : null}
                    {variaveisDisponiveis.map((v) => <option key={v} value={v}>{rotulosDoNegocioDoFunil[v] ?? t(rotuloDaVariavel(v))} — {`{{${v}}}`}</option>)}
                  </select>
                </label>
              ))}
            </section>
          ) : modelo.layoutHtml ? <p className="text-xs text-muted-foreground">{t("Não encontrei campos no HTML. Use marcadores como {{nome}} ou elementos com data-field para mapear os dados.")}</p> : null}
          {modelo.layoutHtml ? (
            <div className="space-y-2 border-t pt-3">
              <p className="text-sm font-medium">{t("Prévia com um negócio")}</p>
              <p className="text-xs text-muted-foreground">{t("A prévia usa a proposta mais recente do negócio, quando existir. Valores ausentes aparecem como [a definir].")}</p>
              <div className="flex gap-2"><Input aria-label={t("Buscar negócio para prévia")} value={buscaNegocio} onChange={(e) => setBuscaNegocio(e.target.value)} /><Button type="button" variant="outline" onClick={() => void buscarNegocios()}>{t("Buscar")}</Button></div>
              {negocios ? <select className="w-full rounded-md border bg-background p-2 text-sm" aria-label={t("Negócio para prévia")} disabled={gerandoPrevia} value={negocioPrevia} onChange={(e) => { setNegocioPrevia(e.target.value); setPdfPrevia(null); }}>
                <option value="">{t("Selecione o negócio")}</option>
                {negocios.map((n) => <option key={n.id} value={n.id}>{n.title ?? nomeDoContato(n.contact) ?? t("Negócio sem nome")}</option>)}
              </select> : null}
              <Button type="button" variant="outline" disabled={!negocioPrevia || gerandoPrevia || enviandoImagens} onClick={() => void gerarPrevia()}>{gerandoPrevia ? t("Gerando…") : t("Gerar prévia em PDF")}</Button>
              {pdfPrevia ? <a className="ml-3 text-sm underline" href={pdfPrevia} target="_blank" rel="noreferrer">{t("Abrir prévia em PDF")}</a> : null}
            </div>
          ) : null}
        </div>
        <label className="block space-y-1">
          <span className="text-sm font-medium">{t("Para que serve (opcional)")}</span>
          <Input value={modelo.descricao ?? ""} disabled={somenteLeitura} onChange={(e) => setModelo({ ...modelo, descricao: e.target.value || null })} />
        </label>

        {erros.length > 0 ? (
          <ul role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            {erros.map((e, i) => <li key={i}>{t(e.mensagem)}</li>)}
          </ul>
        ) : null}

        {pedidasAoCliente.length > 1 ? (
          <div className="rounded-md border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
            <p className="font-medium">{t("Este modelo vai pedir ao cliente:")}</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {pedidasAoCliente.map((v) => (
                <li key={v}><code className="text-xs">{`{{${v}}}`}</code> — <RotuloDaVariavel caminho={v} rotulos={rotulosDoNegocioDoFunil} /></li>
              ))}
            </ul>
          </div>
        ) : modelo.layoutHtml ? (
          <p className="text-sm text-muted-foreground">{t("Confira na prévia se todos os campos necessários foram preenchidos.")}</p>
        ) : (
          <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            {t("Este modelo quase não pede nada ao cliente: a IA não saberá o que perguntar. Troque por {{campo}} o que muda de um projeto para outro.")}
          </p>
        )}

        {modelo.layoutHtml && modelo.sections.length > 0 ? (
          <p className="text-sm text-muted-foreground">{t("As seções abaixo são usadas no PDF padrão, caso você remova o HTML.")}</p>
        ) : null}
        {modelo.sections.map((s, i) => (
          <div key={`${s.id}-${i}`} className="space-y-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input aria-label={t("Título da seção")} value={s.title} disabled={somenteLeitura} onChange={(e) => mudarSecao(i, { title: e.target.value })} className="flex-1" />
              {!somenteLeitura ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => mover(i, -1)} aria-label={t("Subir seção")}>↑</Button>
                  <Button size="sm" variant="ghost" onClick={() => mover(i, 1)} aria-label={t("Descer seção")}>↓</Button>
                  <Button size="sm" variant="ghost" onClick={() => setModelo({ ...modelo, sections: modelo.sections.filter((_, j) => j !== i) })}>{t("Remover")}</Button>
                </>
              ) : null}
            </div>
            <Textarea aria-label={t("Texto da seção")} value={s.body} disabled={somenteLeitura} rows={4} onChange={(e) => mudarSecao(i, { body: e.target.value })} />
            <div className="flex gap-4 text-sm">
              <label className="flex items-center gap-1 max-md:min-h-11">
                <input type="checkbox" checked={s.required} disabled={somenteLeitura} onChange={(e) => mudarSecao(i, { required: e.target.checked, conditional: e.target.checked ? false : s.conditional })} />
                {t("Obrigatória")}
              </label>
              <label className="flex items-center gap-1 max-md:min-h-11">
                <input type="checkbox" checked={s.conditional} disabled={somenteLeitura} onChange={(e) => mudarSecao(i, { conditional: e.target.checked, required: e.target.checked ? false : s.required })} />
                {t("Só aparece se tiver dado")}
              </label>
            </div>
          </div>
        ))}

        {!somenteLeitura ? (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setModelo({ ...modelo, sections: [...modelo.sections, { id: idLivre(modelo.sections), title: "", body: "", required: true, conditional: false }] })}>
              {t("+ Seção")}
            </Button>
            <Button onClick={salvar} disabled={ocupado || enviandoImagens || imagens.length > 0}>{ocupado ? t("Salvando…") : t("Salvar modelo")}</Button>
          </div>
        ) : null}
      </div>

      <aside className="space-y-2 text-sm">
        <h2 className="font-medium">{t("Variáveis disponíveis")}</h2>
        <ul className="space-y-1">
          {variaveisDisponiveis.map((variavel) => (
            <li key={variavel} className="flex items-center justify-between gap-1">
              <span><code className="text-xs">{`{{${variavel}}}`}</code> — <RotuloDaVariavel caminho={variavel} rotulos={rotulosDoNegocioDoFunil} /></span>
              <Button type="button" size="sm" variant="ghost" aria-label={`${t("Copiar variável")} ${variavel}`} onClick={() => {
                if (!navigator.clipboard) {
                  setErros([{ campo: "clipboard", mensagem: "Não foi possível copiar a variável." }]);
                  return;
                }
                void navigator.clipboard.writeText(`{{${variavel}}}`).catch(() => setErros([{ campo: "clipboard", mensagem: "Não foi possível copiar a variável." }]));
              }}>{t("Copiar")}</Button>
            </li>
          ))}
        </ul>
        <h2 className="font-medium">{t("Campos usados")}</h2>
        <p className="text-xs text-muted-foreground">{t("Escreva {{campo}} no texto; a proposta troca pelo valor de cada cliente.")}</p>
        <ul className="space-y-1">
          {variaveisUsadas.map((v) => (
            <li key={v}><code className="text-xs">{`{{${v}}}`}</code> — <RotuloDaVariavel caminho={v} rotulos={rotulosDoNegocioDoFunil} /></li>
          ))}
        </ul>
        {camposDoFunil.length > 0 ? (
          <div className="space-y-1 pt-2">
            <h2 className="font-medium">{t("Campos do negócio")}</h2>
            <p className="text-xs text-muted-foreground">
              {t("Vêm do card do negócio: quem preenche é o funil, não a proposta.")}
            </p>
            <ul className="space-y-1">
              {Object.keys(rotulosDoNegocioDoFunil).map((variavel) => (
                <li key={variavel}>
                  <code className="text-xs">{`{{${variavel}}}`}</code> — <RotuloDaVariavel caminho={variavel} rotulos={rotulosDoNegocioDoFunil} />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </aside>
    </div>
  );
}
