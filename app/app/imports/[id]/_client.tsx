"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Paginacao } from "@/components/ui/paginacao";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DesfazerImportacao } from "@/components/crm-b2b/DesfazerImportacao";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { ROLE_RANK } from "@/lib/auth/types";

export function ImportDetailClient({ id }: { id: string }) {
  const t = useT();
  const { user, activeOrg } = useAuth();
  const souAdmin =
    Boolean(user.is_platform_admin && !user.support) ||
    Boolean(activeOrg && ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin);
  const [batch, setBatch] = useState<Record<string, unknown> | null>(null);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [onlyConflicts, setOnlyConflicts] = useState(false);
  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(20);
  const [total, setTotal] = useState(0);
  const [ordem, setOrdem] = useState<"row_number" | "status">("row_number");
  const [direcao, setDirecao] = useState<"asc" | "desc">("asc");
  const [erro, setErro] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [chaveConcluida, setChaveConcluida] = useState("");
  const chaveAtual = JSON.stringify([id, onlyConflicts, pagina, tamanho, ordem, direcao]);
  const atualizando = chaveConcluida !== chaveAtual;

  useEffect(() => {
    const controller = new AbortController();
    const qs = new URLSearchParams({
      page: String(pagina),
      limit: String(tamanho),
      order_by: ordem,
      order_dir: direcao,
    });
    if (onlyConflicts) qs.set("status", "conflict");
    fetch(`/api/v1/imports/${id}?${qs.toString()}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error("fetch failed");
        return res.json();
      })
      .then((json) => {
        if (controller.signal.aborted) return;
        const novoTotal = json.meta?.total ?? 0;
        const ultimaPagina = Math.max(1, Math.ceil(novoTotal / tamanho));
        setBatch(json.data.batch);
        setTotal(novoTotal);
        if (pagina > ultimaPagina) {
          setPagina(ultimaPagina);
          return;
        }
        setRows(json.data.rows ?? []);
        setChaveConcluida(chaveAtual);
        setErro(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setErro(true);
      });
    return () => controller.abort();
  }, [id, onlyConflicts, pagina, tamanho, ordem, direcao, chaveAtual, tentativa]);

  const ordenar = (campo: "row_number" | "status") => {
    setDirecao(ordem === campo && direcao === "asc" ? "desc" : "asc");
    setOrdem(campo);
    setPagina(1);
  };

  if (erro && !batch)
    return (
      <div role="alert" className="p-6 text-destructive">
        {t("Erro ao carregar importação.")}
        <Button variant="outline" onClick={() => setTentativa((n) => n + 1)}>
          {t("Tentar novamente")}
        </Button>
      </div>
    );
  if (!batch) return <div className="p-6 text-muted-foreground">{t("Carregando…")}</div>;

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <div>
        <Link href="/app/imports" className="text-sm text-muted-foreground hover:underline">
          ← {t("Importações")}
        </Link>
        <h1 className="text-xl font-semibold">{batch.filename as string}</h1>
        <p className="text-sm text-muted-foreground">
          {batch.status as string} · {batch.successful_rows as number} {t("certas")} ·{" "}
          {batch.conflict_rows as number} {t("conflitos")} · {batch.failed_rows as number}{" "}
          {t("falhas")}
        </p>
        {batch.undone_at ? (
          <p className="text-sm font-medium text-destructive">{t("Importação desfeita")}</p>
        ) : (
          souAdmin &&
          batch.status === "completed" && (
            <div className="mt-2">
              <DesfazerImportacao batchId={id} onDesfeita={() => setTentativa((n) => n + 1)} />
            </div>
          )
        )}
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={onlyConflicts}
          onChange={(e) => {
            setOnlyConflicts(e.target.checked);
            setPagina(1);
          }}
        />
        {t("Só conflitos")}
      </label>

      {erro && (
        <div role="alert" className="text-sm text-destructive">
          {t("Erro ao carregar importação.")}
          {pagina > 1 && (
            <Button variant="outline" onClick={() => setPagina((p) => p - 1)}>
              {t("Página anterior")}
            </Button>
          )}
          <Button variant="outline" onClick={() => setTentativa((n) => n + 1)}>
            {t("Tentar novamente")}
          </Button>
        </div>
      )}
      <Card className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead
                aria-sort={
                  ordem === "row_number" ? (direcao === "asc" ? "ascending" : "descending") : "none"
                }
              >
                <button type="button" onClick={() => ordenar("row_number")}>
                  # {ordem === "row_number" ? (direcao === "asc" ? "↑" : "↓") : "↕"}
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
              <TableHead>{t("Erro")}</TableHead>
              <TableHead>{t("Empresa")}</TableHead>
              <TableHead>{t("Pessoa")}</TableHead>
              <TableHead>{t("Contato")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!atualizando &&
              rows.map((r) => (
                <TableRow key={r.id as string}>
                  <TableCell>{r.row_number as number}</TableCell>
                  <TableCell>{r.status as string}</TableCell>
                  <TableCell className="max-w-xs truncate text-xs">
                    {(r.error as string) || "—"}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {(r.company_id as string)?.slice(0, 8) || "—"}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {(r.person_id as string)?.slice(0, 8) || "—"}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {(r.contact_id as string)?.slice(0, 8) || "—"}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </Card>
      <Paginacao
        pagina={pagina}
        totalDePaginas={Math.max(1, Math.ceil(total / tamanho))}
        total={total}
        tamanho={tamanho}
        carregando={atualizando}
        onPagina={setPagina}
        onTamanho={(n) => {
          setTamanho(n);
          setPagina(1);
        }}
      />
    </div>
  );
}
