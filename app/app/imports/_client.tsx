"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Paginacao } from "@/components/ui/paginacao";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { InputAction } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useActiveOrg, useUser } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { neutralizarFormula } from "@/lib/csv/neutralizar-formula";
import { roleAtLeast } from "@/lib/auth/types";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

interface BatchRow {
  id: string;
  filename: string;
  status: string;
  total_rows: number;
  successful_rows: number;
  failed_rows: number;
  conflict_rows: number;
  created_at: string;
  completed_at: string | null;
}

/** A prévia que a rota devolve com `previa=true` (A23, #4888). */
export interface Previa {
  previa: {
    total: number;
    novas: number;
    anexadas: number;
    ja_existem: number;
    conflitos: number;
    repetidas: number;
    sem_telefone: number;
    invalidas: number;
    invalidas_por_causa?: { cnpj: number; telefone: number; vazia: number };
  };
  headers: string[];
  linhas_fora: Array<{
    linha: number;
    status: string;
    motivo: string | null;
    existente_nome: string | null;
    de_quem: string | null;
    valores: string[];
  }>;
}

/**
 * CSV (com BOM, para o Excel abrir o acento) das linhas que ficaram de fora.
 * Cada célula passa por `neutralizarFormula`, como todo export do produto: o
 * nome do cadastro existente e as células da planilha são texto de terceiro.
 */
export function csvDasLinhasDeFora(p: Previa, t: (s: string) => string): string {
  const aspas = (v: string) => `"${neutralizarFormula(v).replace(/"/g, '""')}"`;
  const cabecalho = [
    t("Linha"),
    t("Situação"),
    t("Motivo"),
    t("Já cadastrado como"),
    t("De quem é"),
    ...p.headers,
  ];
  const linhas = p.linhas_fora.map((l) =>
    [
      String(l.linha),
      l.status,
      l.motivo ?? "",
      l.existente_nome ?? "",
      l.de_quem ?? "",
      ...l.valores,
    ]
      .map(aspas)
      .join(","),
  );
  return "\uFEFF" + [cabecalho.map(aspas).join(","), ...linhas].join("\r\n");
}

interface Membro {
  user_id: string;
  role: string;
  full_name: string | null;
}

export function ImportsListClient() {
  const t = useT();
  const usuario = useUser();
  const podeEscolherODono = roleAtLeast(useActiveOrg()?.role, "manager");
  // A23 parte 2: o dono da carteira dos contatos criados. Padrão: quem importa.
  // O Atendente só é dono dele mesmo (o servidor também confere); gerente e admin escolhem.
  const [membros, setMembros] = useState<Membro[]>([]);
  const [donoId, setDonoId] = useState<string>(usuario.id);
  const [rows, setRows] = useState<BatchRow[]>([]);
  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(20);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [erroLista, setErroLista] = useState(false);
  const [ordem, setOrdem] = useState<"created_at" | "filename" | "status">("created_at");
  const [direcao, setDirecao] = useState<"asc" | "desc">("desc");
  const sequencia = useRef(0);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // A23: a prévia vem ANTES de gravar. `null` = ainda não conferiu o arquivo.
  const [previa, setPrevia] = useState<Previa | null>(null);

  const load = useCallback(async () => {
    const id = ++sequencia.current;
    await Promise.resolve();
    if (id !== sequencia.current) return;
    setLoading(true);
    setErroLista(false);
    const qs = new URLSearchParams({
      page: String(pagina),
      limit: String(tamanho),
      order_by: ordem,
      order_dir: direcao,
    });
    try {
      const res = await fetch(`/api/v1/imports?${qs.toString()}`);
      if (!res.ok) throw new Error("Falha na lista");
      const json = await res.json();
      if (id !== sequencia.current) return;
      const n = Number(json.meta?.total ?? 0);
      const ultima = Math.max(1, Math.ceil(n / tamanho));
      if (pagina > ultima) {
        setPagina(ultima);
        return;
      }
      setTotal(n);
      setRows(Array.isArray(json.data) ? json.data : []);
    } catch {
      if (id === sequencia.current) setErroLista(true);
    } finally {
      if (id === sequencia.current) setLoading(false);
    }
  }, [pagina, tamanho, ordem, direcao]);

  function ordenar(coluna: "created_at" | "filename" | "status") {
    setDirecao(ordem === coluna && direcao === "asc" ? "desc" : "asc");
    setOrdem(coluna);
    setPagina(1);
  }

  useEffect(() => {
    void Promise.resolve().then(load);
    return () => {
      sequencia.current += 1;
    };
  }, [load]);

  useEffect(() => {
    if (!podeEscolherODono) return;
    void fetch("/api/v1/team/assignable")
      .then((r) => r.json())
      .then((j) => setMembros(Array.isArray(j.data) ? (j.data as Membro[]) : []))
      .catch(() => setMembros([]));
  }, [podeEscolherODono]);

  async function enviar(modo: "previa" | "importar") {
    if (!file || uploading) return;
    setUploading(true);
    setMessage(null);
    const fd = new FormData();
    fd.set("file", file);
    if (modo === "previa") {
      setPrevia(null);
      fd.set("previa", "true");
    } else {
      fd.set("dono_user_id", donoId);
    }
    const resposta = await fetch("/api/v1/imports", { method: "POST", body: fd })
      .then(async (res) => ({ res, json: await res.json() }))
      .catch(() => null);
    setUploading(false);
    if (!resposta) {
      setMessage(t("Falha na importação."));
      return;
    }
    const { res, json } = resposta;
    if (!res.ok) {
      setMessage(json.error?.message ?? t("Falha na importação."));
      return;
    }
    if (modo === "previa") {
      setPrevia(json.data as Previa);
      return;
    }
    // A carteira é best-effort: o lote grava mesmo se ela falhar. Quem importou precisa
    // saber quantos contatos ficaram sem dono (-1 = nem a leitura do lote funcionou).
    const carteira = json.data.carteira as { definidos: number; falhas: number } | undefined;
    const avisoDaCarteira =
      !carteira || carteira.falhas === 0
        ? ""
        : carteira.falhas < 0
          ? ` ${t("Não foi possível conferir a carteira: confira o dono dos contatos do lote.")}`
          : ` ${carteira.falhas} ${t("contatos ficaram sem dono na carteira.")}`;
    setMessage(
      t("Lote processado") +
        `: ${json.data.successful_rows} ok, ${json.data.conflict_rows} conflitos, ${json.data.failed_rows} falhas.` +
        avisoDaCarteira,
    );
    setFile(null);
    setPrevia(null);
    if (pagina === 1) void load();
    else setPagina(1);
  }

  function baixarCsvDoQueFicouDeFora() {
    if (!previa) return;
    const blob = new Blob([csvDasLinhasDeFora(previa, t)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(file?.name ?? "importacao").replace(/\.[^.]+$/, "")}-ficaram-de-fora.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold">{t("Importações")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("CSV ou XLSX com empresa, CNPJ, pessoa, cargo, telefone e e-mail.")}
        </p>
      </div>

      <Card className="flex flex-wrap gap-3 p-4">
        <InputAction
          className="w-full max-w-xl"
          label={t("Arquivo")}
          action={
            <Button disabled={!file || uploading} onClick={() => void enviar("previa")} data-testid="conferir-importacao">
              {uploading && !previa ? t("Conferindo…") : t("Conferir arquivo")}
            </Button>
          }
        >
          <Input
            type="file"
            disabled={uploading}
            accept=".csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setPrevia(null); // outro arquivo, outra conferência
            }}
          />
        </InputAction>
        {message ? <p className="w-full text-sm text-muted-foreground">{message}</p> : null}
      </Card>

      {/* A23: a prévia antes de gravar. Só duas saídas — importar as novas, ou baixar o resto. */}
      {previa ? (
        <Card className="space-y-3 p-4" data-testid="previa-da-importacao">
          <p className="text-sm font-medium">
            {previa.previa.total} {t("linhas")}: {previa.previa.novas} {t("novas")},{" "}
            {previa.previa.anexadas} {t("anexadas à empresa que já existe")},{" "}
            {previa.previa.ja_existem} {t("já existem")},{" "}
            {previa.previa.conflitos + previa.previa.repetidas} {t("conflitos ou repetidas")},{" "}
            {previa.previa.sem_telefone} {t("sem telefone")}, {previa.previa.invalidas}{" "}
            {t("inválidas")}.
          </p>
          {previa.previa.invalidas > 0 && previa.previa.invalidas_por_causa ? (
            <p className="text-sm text-muted-foreground" data-testid="invalidas-por-causa">
              {t("Das inválidas:")} {previa.previa.invalidas_por_causa.cnpj} {t("com CNPJ inválido")},{" "}
              {previa.previa.invalidas_por_causa.telefone} {t("com telefone inválido")},{" "}
              {previa.previa.invalidas_por_causa.vazia} {t("linhas em branco")}.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={uploading || previa.previa.novas + previa.previa.anexadas === 0}
              onClick={() => void enviar("importar")}
              data-testid="importar-so-as-novas"
            >
              {uploading
                ? t("Importando…")
                : `${t("Importar só as")} ${previa.previa.novas + previa.previa.anexadas} ${t("novas")}`}
            </Button>
            <Button
              variant="outline"
              disabled={previa.linhas_fora.length === 0}
              onClick={baixarCsvDoQueFicouDeFora}
              data-testid="baixar-csv-de-fora"
            >
              {t("Baixar o CSV do que ficou de fora")} ({previa.linhas_fora.length})
            </Button>
          </div>
          {/* A23 parte 2: de quem ficam os contatos criados. */}
          <div className="grid max-w-sm gap-1.5">
            <label className="text-sm font-medium" htmlFor="dono-da-carteira">
              {t("Dono da carteira dos contatos criados")}
            </label>
            {podeEscolherODono ? (
              <select
                id="dono-da-carteira"
                data-testid="dono-da-carteira"
                className="h-9 rounded-md border bg-background px-2 text-sm"
                value={donoId}
                onChange={(e) => setDonoId(e.target.value)}
              >
                <option value={usuario.id}>{t("Eu (quem importa)")}</option>
                {membros
                  .filter((m) => m.user_id !== usuario.id)
                  .map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {rotuloDoMembro(m, t)}
                    </option>
                  ))}
              </select>
            ) : (
              <p className="text-sm text-muted-foreground" data-testid="dono-da-carteira">
                {t("Eu (quem importa)")}
              </p>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              "O que já existe não é duplicado nem sobrescrito: o CSV diz de quem é, para você resolver com o responsável.",
            )}
          </p>
        </Card>
      ) : null}

      <Card className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead
                aria-sort={
                  ordem === "filename" ? (direcao === "asc" ? "ascending" : "descending") : "none"
                }
              >
                <button type="button" onClick={() => ordenar("filename")}>
                  {t("Arquivo")} {ordem === "filename" ? (direcao === "asc" ? "↑" : "↓") : "↕"}
                </button>
              </TableHead>
              <TableHead
                aria-sort={
                  ordem === "status" ? (direcao === "asc" ? "ascending" : "descending") : "none"
                }
              >
                <button type="button" onClick={() => ordenar("status")}>
                  {t("Status")} {ordem === "status" ? (direcao === "asc" ? "↑" : "↓") : "↕"}
                </button>
              </TableHead>
              <TableHead>{t("Linhas")}</TableHead>
              <TableHead>{t("Sucesso")}</TableHead>
              <TableHead>{t("Conflitos")}</TableHead>
              <TableHead>{t("Falhas")}</TableHead>
              <TableHead
                aria-sort={
                  ordem === "created_at" ? (direcao === "asc" ? "ascending" : "descending") : "none"
                }
              >
                <button type="button" onClick={() => ordenar("created_at")}>
                  {t("Data")} {ordem === "created_at" ? (direcao === "asc" ? "↑" : "↓") : "↕"}
                </button>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={7}>{t("Carregando…")}</TableCell>
              </TableRow>
            ) : erroLista ? (
              <TableRow>
                <TableCell colSpan={7}>
                  <span role="alert">{t("Não foi possível carregar as importações.")}</span>{" "}
                  <Button variant="outline" size="sm" onClick={() => void load()}>
                    {t("Tentar novamente")}
                  </Button>
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="text-muted-foreground">
                  {t("Nenhuma importação ainda.")}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((b) => (
                <TableRow key={b.id}>
                  <TableCell>
                    <Link className="hover:underline" href={`/app/imports/${b.id}`}>
                      {b.filename}
                    </Link>
                  </TableCell>
                  <TableCell>{b.status}</TableCell>
                  <TableCell>{b.total_rows}</TableCell>
                  <TableCell>{b.successful_rows}</TableCell>
                  <TableCell>{b.conflict_rows}</TableCell>
                  <TableCell>{b.failed_rows}</TableCell>
                  <TableCell className="text-xs">
                    {new Date(b.created_at).toLocaleString()}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Card>
      {!erroLista && (total > 0 || loading) && (
        <Paginacao
          pagina={pagina}
          totalDePaginas={Math.max(1, Math.ceil(total / tamanho))}
          total={total}
          tamanho={tamanho}
          onPagina={setPagina}
          onTamanho={(n) => {
            setTamanho(n);
            setPagina(1);
          }}
          carregando={loading}
        />
      )}
    </div>
  );
}
