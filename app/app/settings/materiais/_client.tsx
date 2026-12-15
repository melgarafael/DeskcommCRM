"use client";

/**
 * A TELA DO MATERIAL DA EMPRESA — cadastrar, ver a lista (#5326) e alterar o que
 * já está cadastrado (#6078).
 *
 * ── Por que a tela recusa ANTES do `fetch`, e com a régua do servidor ───────
 *
 * Um vídeo de 40 MB enviado para descobrir "não pode" gasta a banda de quem
 * está cadastrando e a memória do processo que recebe o corpo. A tela confere no
 * `onChange` — mas NÃO com uma cópia da regra: ela importa `tipoDeMaterial` e
 * `tamanhoDoMaterialAceito` de `lib/materiais/materiais.ts`, as mesmas funções
 * que a rota e o turno usam. Um segundo número de 16 MB aqui seria a divergência
 * que o PR #5486 evitou no servidor.
 *
 * ── Por que os agentes estão no formulário ─────────────────────────────────
 *
 * `listarMateriaisDoAgente` só oferece ao modelo o material que está em
 * `crm_materiais_do_agente`. Cadastrar sem escolher agente cria um material que
 * ninguém envia — a tela prometeria uma capacidade que não existe. O checklist é
 * o que liga o arquivo ao turno, e esta tela é o ÚNICO lugar onde essa ligação é
 * feita: no cadastro e, depois dele, em "Editar" no cartão do material.
 *
 * ── Por que o desativado continua na tela ──────────────────────────────────
 *
 * Desativar tira o material da oferta da IA sem apagar nada. Se ele sumisse
 * daqui também, só um SQL o traria de volta: por isso há a seção "Materiais
 * desativados", com "Reativar" em cada um.
 *
 * ── O que a lista mostra, e o que ela não mostra ───────────────────────────
 *
 * Nome, tipo, tamanho e a frase de `quando_enviar` (a mesma que o modelo lê na
 * descrição da ferramenta). A URL vem assinada do servidor e é só o atalho para
 * abrir o arquivo: o bucket é privado, e o navegador não tem como assinar nada.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import {
  tamanhoDoMaterialAceito,
  tamanhoLegivel,
  tipoDeMaterial,
  type TipoDeMaterial,
} from "@/lib/materiais/materiais";

/** Um material já cadastrado, como a página o entrega. */
export interface MaterialDaEmpresa {
  id: string;
  nome: string;
  mime: string;
  tamanho: number;
  quando_enviar: string;
  storage_path: string;
  /** URL assinada curta, ou `null` quando a assinatura falhou. */
  url: string | null;
  /** Ids dos agentes que podem enviar este material. */
  agentes: string[];
  /** Desativado, o material continua na tela e deixa de ser oferecido à IA. */
  ativo: boolean;
}

export interface AgenteDoMaterial {
  id: string;
  nome: string;
}

interface Props {
  materiais: MaterialDaEmpresa[];
  agentes: AgenteDoMaterial[];
}

const TIPO_DE_ARQUIVO =
  "application/pdf,image/jpeg,image/png,image/webp,image/gif,video/mp4,video/3gpp,video/quicktime";

/** O checklist de quem envia — o MESMO no cadastro e na edição. */
function EscolhaDeAgentes({
  prefixo,
  agentes,
  escolhidos,
  aoAlternar,
  desabilitado,
}: {
  /** Diferencia os ids: cadastro e edição podem estar abertos juntos. */
  prefixo: string;
  agentes: AgenteDoMaterial[];
  escolhidos: string[];
  aoAlternar: (id: string) => void;
  desabilitado: boolean;
}) {
  const t = useT();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{t("Quais agentes podem enviar")}</legend>
      {agentes.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("Nenhum agente cadastrado ainda — o material fica guardado e pode ser ligado depois.")}
        </p>
      ) : (
        <div className="flex flex-wrap gap-4">
          {agentes.map((agente) => (
            <label
              key={agente.id}
              className="flex items-center gap-2 text-sm"
              htmlFor={`${prefixo}-agente-${agente.id}`}
            >
              <input
                id={`${prefixo}-agente-${agente.id}`}
                type="checkbox"
                className="size-4"
                checked={escolhidos.includes(agente.id)}
                onChange={() => aoAlternar(agente.id)}
                disabled={desabilitado}
              />
              {agente.nome}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

function alternar(lista: string[], id: string): string[] {
  return lista.includes(id) ? lista.filter((a) => a !== id) : [...lista, id];
}

/** Um material da lista: os dados, "Editar" e "Desativar"/"Reativar". */
function CartaoDoMaterial({
  material,
  agentes,
}: {
  material: MaterialDaEmpresa;
  agentes: AgenteDoMaterial[];
}) {
  const t = useT();
  const router = useRouter();
  const [editando, setEditando] = React.useState(false);
  const [nome, setNome] = React.useState("");
  const [quandoEnviar, setQuandoEnviar] = React.useState("");
  const [escolhidos, setEscolhidos] = React.useState<string[]>([]);
  const [recusa, setRecusa] = React.useState<string | null>(null);
  const [gravando, setGravando] = React.useState(false);

  const prefixo = `material-${material.id}`;
  const tipo = tipoDeMaterial(material.storage_path, material.mime);
  const rotuloDoTipo: Record<TipoDeMaterial, string> = {
    document: t("Documento"),
    image: t("Imagem"),
    video: t("Vídeo"),
  };
  const agentesDoMaterial = agentes
    .filter((a) => material.agentes.includes(a.id))
    .map((a) => a.nome);

  /** Preenche a CADA abertura: o rascunho cancelado não pode voltar como se fosse o cadastrado. */
  function abrirEdicao() {
    setNome(material.nome);
    setQuandoEnviar(material.quando_enviar);
    setEscolhidos(material.agentes);
    setRecusa(null);
    setEditando(true);
  }

  async function gravar(mudanca: Record<string, unknown>, sucesso: string): Promise<void> {
    setGravando(true);
    setRecusa(null);
    try {
      const res = await fetch(`/api/v1/materiais/${material.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mudanca),
      });
      const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setRecusa(json?.error?.message ?? t("Não consegui salvar o material."));
        return;
      }
      toast.success(sucesso);
      setEditando(false);
      router.refresh();
    } catch {
      setRecusa(t("Não consegui salvar o material."));
    } finally {
      setGravando(false);
    }
  }

  function salvar(evento: React.FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    void gravar(
      { nome: nome.trim(), quando_enviar: quandoEnviar.trim(), agentes: escolhidos },
      t("Material atualizado"),
    );
  }

  const aviso = recusa && (
    <p role="alert" className="mt-2 text-sm text-destructive">
      {recusa}
    </p>
  );

  return (
    <li className="rounded-lg border p-3" data-testid={prefixo}>
      {editando ? (
        <form className="flex flex-col gap-4" onSubmit={salvar}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${prefixo}-nome`}>{t("Nome do material")}</Label>
            <Input
              id={`${prefixo}-nome`}
              value={nome}
              onChange={(e) => setNome(e.target.value)}
              maxLength={200}
              required
              disabled={gravando}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${prefixo}-quando`}>{t("Quando enviar")}</Label>
            <Textarea
              id={`${prefixo}-quando`}
              value={quandoEnviar}
              onChange={(e) => setQuandoEnviar(e.target.value)}
              maxLength={140}
              rows={2}
              disabled={gravando}
            />
            <p className="text-xs text-muted-foreground">
              {t("É a frase que a IA lê para decidir em que conversa este material serve.")}
            </p>
          </div>
          <EscolhaDeAgentes
            prefixo={prefixo}
            agentes={agentes}
            escolhidos={escolhidos}
            aoAlternar={(id) => setEscolhidos((atual) => alternar(atual, id))}
            desabilitado={gravando}
          />
          {aviso}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={gravando || nome.trim() === ""}>
              {gravando ? t("Salvando…") : t("Salvar")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditando(false)}
              disabled={gravando}
            >
              {t("Cancelar")}
            </Button>
          </div>
        </form>
      ) : (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-medium">{material.nome}</span>
            <span className="text-xs text-muted-foreground">
              {tipo.ok ? rotuloDoTipo[tipo.type] : t("Tipo não identificado")} ·{" "}
              {tamanhoLegivel(material.tamanho)}
            </span>
          </div>
          {material.quando_enviar.trim() !== "" && (
            <p className="mt-1 text-sm text-muted-foreground">{material.quando_enviar}</p>
          )}
          {/* No desativado a linha sai: "Enviado por" seria falso, e os agentes
              continuam marcados em "Editar" para quando ele voltar. */}
          {material.ativo && (
            <p className="mt-1 text-xs text-muted-foreground">
              {agentesDoMaterial.length > 0
                ? `${t("Enviado por")}: ${agentesDoMaterial.join(", ")}`
                : t("Não ligado a nenhum agente — a IA ainda não envia este material.")}
            </p>
          )}
          {aviso}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {material.url && (
              <a
                className="mr-2 text-sm underline"
                href={material.url}
                target="_blank"
                rel="noreferrer"
              >
                {t("Abrir arquivo")}
              </a>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={abrirEdicao}
              disabled={gravando}
            >
              {t("Editar")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                void gravar(
                  { ativo: !material.ativo },
                  material.ativo ? t("Material desativado") : t("Material reativado"),
                )
              }
              disabled={gravando}
            >
              {material.ativo ? t("Desativar") : t("Reativar")}
            </Button>
          </div>
        </>
      )}
    </li>
  );
}

export function MateriaisDaEmpresa({ materiais, agentes }: Props) {
  const t = useT();
  const router = useRouter();
  const [arquivo, setArquivo] = React.useState<File | null>(null);
  const [nome, setNome] = React.useState("");
  const [quandoEnviar, setQuandoEnviar] = React.useState("");
  const [escolhidos, setEscolhidos] = React.useState<string[]>([]);
  const [recusa, setRecusa] = React.useState<string | null>(null);
  const [enviando, setEnviando] = React.useState(false);
  const ativos = materiais.filter((m) => m.ativo);
  const desativados = materiais.filter((m) => !m.ativo);

  /**
   * A conferência do arquivo, com o texto da régua ÚNICA. Devolve a recusa ou
   * `null` — quem chama guarda o resultado, para o botão e para o aviso não
   * divergirem.
   */
  function conferirArquivo(escolhido: File): string | null {
    const tipo = tipoDeMaterial(escolhido.name, escolhido.type);
    if (!tipo.ok) return tipo.motivo;
    const tamanho = tamanhoDoMaterialAceito(tipo.type, escolhido.size);
    if (!tamanho.ok) return tamanho.motivo;
    return null;
  }

  function escolherArquivo(evento: React.ChangeEvent<HTMLInputElement>) {
    const escolhido = evento.target.files?.[0] ?? null;
    setArquivo(escolhido);
    setRecusa(escolhido ? conferirArquivo(escolhido) : null);
  }

  async function enviar(evento: React.FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (!arquivo) {
      setRecusa(t("Escolha o arquivo do material."));
      return;
    }
    const recusaDoArquivo = conferirArquivo(arquivo);
    if (recusaDoArquivo) {
      setRecusa(recusaDoArquivo);
      return;
    }

    setEnviando(true);
    try {
      const form = new FormData();
      form.append("file", arquivo);
      form.append("nome", nome.trim());
      form.append("quando_enviar", quandoEnviar.trim());
      form.append("agentes", JSON.stringify(escolhidos));

      const res = await fetch("/api/v1/materiais", { method: "POST", body: form });
      const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setRecusa(json?.error?.message ?? t("Não consegui cadastrar o material."));
        return;
      }
      toast.success(t("Material cadastrado"));
      setArquivo(null);
      setNome("");
      setQuandoEnviar("");
      setEscolhidos([]);
      setRecusa(null);
      const entrada = document.getElementById("material-arquivo") as HTMLInputElement | null;
      if (entrada) entrada.value = "";
      router.refresh();
    } catch {
      setRecusa(t("Não consegui cadastrar o material."));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="flex flex-col gap-6" data-testid="tela-materiais">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Materiais da empresa")}</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          {t(
            "O catálogo, a tabela de preços ou o depoimento em vídeo que a IA envia quando a conversa pede. Cada material fica ligado aos agentes que podem enviá-lo.",
          )}{" "}
          {t("O material não entra no conhecimento da IA: ele é enviado, não lido.")}
        </p>
      </header>

      <Card className="p-4">
        <form className="flex flex-col gap-4" onSubmit={enviar}>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="material-arquivo">{t("Arquivo")}</Label>
              <Input
                id="material-arquivo"
                type="file"
                accept={TIPO_DE_ARQUIVO}
                onChange={escolherArquivo}
                disabled={enviando}
              />
              <p className="text-xs text-muted-foreground">
                {t(
                  "PDF, imagem ou vídeo MP4. O vídeo tem o limite de 16 MB do WhatsApp; os outros, 50 MB.",
                )}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="material-nome">{t("Nome do material")}</Label>
              <Input
                id="material-nome"
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                placeholder={t("Catálogo de planos 2026")}
                maxLength={200}
                required
                disabled={enviando}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="material-quando">{t("Quando enviar")}</Label>
            <Textarea
              id="material-quando"
              value={quandoEnviar}
              onChange={(e) => setQuandoEnviar(e.target.value)}
              placeholder={t("Quando o cliente pedir a lista de planos e valores")}
              maxLength={140}
              rows={2}
              disabled={enviando}
            />
            <p className="text-xs text-muted-foreground">
              {t("É a frase que a IA lê para decidir em que conversa este material serve.")}
            </p>
          </div>

          <EscolhaDeAgentes
            prefixo="material"
            agentes={agentes}
            escolhidos={escolhidos}
            aoAlternar={(id) => setEscolhidos((atual) => alternar(atual, id))}
            desabilitado={enviando}
          />

          {recusa && (
            <p role="alert" className="text-sm text-destructive">
              {recusa}
            </p>
          )}

          <div>
            <Button type="submit" disabled={enviando || !arquivo || nome.trim() === ""}>
              {enviando ? t("Cadastrando…") : t("Cadastrar material")}
            </Button>
          </div>
        </form>
      </Card>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t("Materiais cadastrados")}</h2>
        {ativos.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {desativados.length === 0
              ? t("Nenhum material cadastrado ainda. O primeiro pode ser o catálogo em PDF.")
              : t("Nenhum material ativo. A IA não tem o que enviar.")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {ativos.map((material) => (
              <CartaoDoMaterial key={material.id} material={material} agentes={agentes} />
            ))}
          </ul>
        )}
      </section>

      {desativados.length > 0 && (
        <section className="flex flex-col gap-3" aria-labelledby="materiais-desativados">
          <h2 id="materiais-desativados" className="text-lg font-semibold">
            {t("Materiais desativados")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("A IA não envia estes materiais. Eles ficam guardados até você reativar.")}
          </p>
          <ul className="flex flex-col gap-2">
            {desativados.map((material) => (
              <CartaoDoMaterial key={material.id} material={material} agentes={agentes} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
