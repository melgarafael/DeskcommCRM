"use client";

/**
 * A TELA DO MATERIAL DA EMPRESA — cadastrar e ver a lista (#5326).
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
 * o que liga o arquivo ao turno, e é o ÚNICO lugar onde essa ligação é feita.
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

export function MateriaisDaEmpresa({ materiais, agentes }: Props) {
  const t = useT();
  const router = useRouter();
  const [arquivo, setArquivo] = React.useState<File | null>(null);
  const [nome, setNome] = React.useState("");
  const [quandoEnviar, setQuandoEnviar] = React.useState("");
  const [escolhidos, setEscolhidos] = React.useState<string[]>([]);
  const [recusa, setRecusa] = React.useState<string | null>(null);
  const [enviando, setEnviando] = React.useState(false);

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

  function alternarAgente(id: string) {
    setEscolhidos((atual) => (atual.includes(id) ? atual.filter((a) => a !== id) : [...atual, id]));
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

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t("Quais agentes podem enviar")}</legend>
            {agentes.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t(
                  "Nenhum agente cadastrado ainda — o material fica guardado e pode ser ligado depois.",
                )}
              </p>
            ) : (
              <div className="flex flex-wrap gap-4">
                {agentes.map((agente) => (
                  <label
                    key={agente.id}
                    className="flex items-center gap-2 text-sm"
                    htmlFor={`material-agente-${agente.id}`}
                  >
                    <input
                      id={`material-agente-${agente.id}`}
                      type="checkbox"
                      className="size-4"
                      checked={escolhidos.includes(agente.id)}
                      onChange={() => alternarAgente(agente.id)}
                      disabled={enviando}
                    />
                    {agente.nome}
                  </label>
                ))}
              </div>
            )}
          </fieldset>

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
        {materiais.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("Nenhum material cadastrado ainda. O primeiro pode ser o catálogo em PDF.")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {materiais.map((material) => {
              const tipo = tipoDeMaterial(material.storage_path, material.mime);
              const rotuloDoTipo: Record<TipoDeMaterial, string> = {
                document: t("Documento"),
                image: t("Imagem"),
                video: t("Vídeo"),
              };
              const agentesDoMaterial = agentes
                .filter((a) => material.agentes.includes(a.id))
                .map((a) => a.nome);
              return (
                <li
                  key={material.id}
                  className="rounded-lg border p-3"
                  data-testid={`material-${material.id}`}
                >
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
                  <p className="mt-1 text-xs text-muted-foreground">
                    {agentesDoMaterial.length > 0
                      ? `${t("Enviado por")}: ${agentesDoMaterial.join(", ")}`
                      : t("Não ligado a nenhum agente — a IA ainda não envia este material.")}
                  </p>
                  {material.url && (
                    <a
                      className="mt-2 inline-block text-sm underline"
                      href={material.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {t("Abrir arquivo")}
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
