"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { MagnifyingGlass, Plus, UserCircle } from "@/lib/ui/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { usePaisDaOrgAtiva } from "@/hooks/auth/AuthProvider";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";
import { CamposDoVinculo, VINCULO_VAZIO, type Vinculo } from "@/components/crm-b2b/CamposDoVinculo";

interface EmpresaEscolhida {
  id: string;
  nome: string;
}

/**
 * Campo Empresa da "Nova pessoa" (issue #3198): busca curta, sem diálogo por
 * cima do diálogo. Opcional — a pessoa pode nascer sem empresa e ser ligada
 * depois pela ficha.
 */
function CampoEmpresa({
  valor,
  onChange,
}: {
  valor: EmpresaEscolhida | null;
  onChange: (v: EmpresaEscolhida | null) => void;
}) {
  const t = useT();
  const registro = perfilDoPais(usePaisDaOrgAtiva()).empresa.registro;
  const [busca, setBusca] = useState("");
  const [opcoes, setOpcoes] = useState<EmpresaEscolhida[]>([]);

  useEffect(() => {
    if (valor || !busca.trim()) {
      setOpcoes([]);
      return;
    }
    let cancelado = false;
    const timer = setTimeout(() => {
      void fetch(`/api/v1/companies?limit=5&search=${encodeURIComponent(busca.trim())}`)
        .then((res) => res.json())
        .then((json) => {
          if (cancelado) return;
          const linhas = Array.isArray(json?.data) ? (json.data as Record<string, unknown>[]) : [];
          setOpcoes(
            linhas.map((l) => ({
              id: l.id as string,
              nome: (l.trade_name as string) || (l.legal_name as string) || (l.id as string),
            })),
          );
        })
        .catch(() => {
          if (!cancelado) setOpcoes([]);
        });
    }, 250);
    return () => {
      cancelado = true;
      clearTimeout(timer);
    };
  }, [busca, valor]);

  if (valor) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
        <span className="font-medium">{valor.nome}</span>
        <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
          {t("Trocar")}
        </Button>
      </div>
    );
  }
  return (
    <div className="grid gap-1">
      <Input
        value={busca}
        onChange={(e) => setBusca(e.target.value)}
        placeholder={
          registro ? t("Buscar empresa por nome ou ЄДРПОУ") : t("Buscar empresa por nome ou CNPJ")
        }
        autoComplete="new-password"
      />
      {opcoes.length > 0 ? (
        <ul className="rounded-md border text-sm">
          {opcoes.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left hover:bg-muted"
                onClick={() => {
                  onChange(o);
                  setBusca("");
                }}
              >
                {o.nome}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

interface PersonRow {
  id: string;
  full_name: string;
  email: string | null;
  /** O da ficha e os dos contatos ligados (issue #3198). */
  emails?: string[];
  updated_at: string;
}

export function PeopleListClient() {
  const t = useT();
  const [rows, setRows] = useState<PersonRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(20);
  const [total, setTotal] = useState(0);
  const [ordem, setOrdem] = useState<"updated_at" | "full_name">("updated_at");
  const [direcao, setDirecao] = useState<"asc" | "desc">("desc");
  const [erroLista, setErroLista] = useState(false);
  const sequencia = useRef(0);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [empresa, setEmpresa] = useState<EmpresaEscolhida | null>(null);
  const [vinculo, setVinculo] = useState<Vinculo>(VINCULO_VAZIO);
  const [erroAoCriar, setErroAoCriar] = useState<string | null>(null);

  useEffect(() => {
    if (searchInput === search) return;
    const timer = setTimeout(() => {
      setPagina(1);
      setSearch(searchInput);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput, search]);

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
    if (search) qs.set("search", search);
    try {
      const res = await fetch(`/api/v1/people?${qs.toString()}`);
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
  }, [search, pagina, tamanho, ordem, direcao]);

  function ordenar(coluna: "updated_at" | "full_name") {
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

  async function create() {
    setSaving(true);
    setErroAoCriar(null);
    const res = await fetch("/api/v1/people", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: fullName,
        email: email || null,
        ...(empresa
          ? {
              company_id: empresa.id,
              job_title: vinculo.job_title.trim() || null,
              is_decision_maker: vinculo.is_decision_maker,
            }
          : {}),
      }),
    });
    setSaving(false);
    if (res.ok) {
      setCreateOpen(false);
      setFullName("");
      setEmail("");
      setEmpresa(null);
      setVinculo(VINCULO_VAZIO);
      void load();
    } else {
      const json = await res.json().catch(() => null);
      setErroAoCriar((json?.error?.message as string | undefined) || t("Não foi possível salvar."));
    }
  }

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{t("Pessoas")}</h1>
          <p className="text-sm text-muted-foreground">
            {t("Decisores e contatos — telefones ficam em Contatos.")}
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus className="mr-2 size-4" />
          {t("Nova pessoa")}
        </Button>
      </div>

      <div className="relative max-w-sm">
        <MagnifyingGlass className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
        <Input
          className="pl-8"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder={t("Buscar por nome ou e-mail")}
          autoComplete="new-password"
        />
      </div>

      <Card className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead
                aria-sort={
                  ordem === "full_name" ? (direcao === "asc" ? "ascending" : "descending") : "none"
                }
              >
                <button type="button" onClick={() => ordenar("full_name")}>
                  {t("Nome")} {ordem === "full_name" ? (direcao === "asc" ? "↑" : "↓") : "↕"}
                </button>
              </TableHead>
              <TableHead>{t("E-mail")}</TableHead>
              <TableHead
                aria-sort={
                  ordem === "updated_at" ? (direcao === "asc" ? "ascending" : "descending") : "none"
                }
              >
                <button type="button" onClick={() => ordenar("updated_at")}>
                  {t("Atualizado")} {ordem === "updated_at" ? (direcao === "asc" ? "↑" : "↓") : "↕"}
                </button>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={3}>{t("Carregando…")}</TableCell>
              </TableRow>
            ) : erroLista ? (
              <TableRow>
                <TableCell colSpan={3}>
                  <span role="alert">{t("Não foi possível carregar as pessoas.")}</span>{" "}
                  <Button variant="outline" size="sm" onClick={() => void load()}>
                    {t("Tentar novamente")}
                  </Button>
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={3} className="py-10 text-center text-muted-foreground">
                  <UserCircle className="mx-auto mb-2 size-8 opacity-40" />
                  {t("Nenhuma pessoa ainda.")}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    <Link className="font-medium hover:underline" href={`/app/people/${p.id}`}>
                      {p.full_name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    {(p.emails ?? (p.email ? [p.email] : [])).join(" · ") || "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {new Date(p.updated_at).toLocaleString()}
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

      <Dialog
        open={createOpen}
        onOpenChange={(aberto) => {
          setCreateOpen(aberto);
          if (!aberto) {
            setEmpresa(null);
            setVinculo(VINCULO_VAZIO);
            setErroAoCriar(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Nova pessoa")}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="nova-pessoa-nome">{t("Nome completo")}</Label>
              <Input
                id="nova-pessoa-nome"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="nova-pessoa-email">{t("E-mail")}</Label>
              <Input
                id="nova-pessoa-email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label>{t("Empresa (opcional)")}</Label>
              <CampoEmpresa valor={empresa} onChange={setEmpresa} />
            </div>
            {empresa ? <CamposDoVinculo valor={vinculo} onChange={setVinculo} /> : null}
            {erroAoCriar ? (
              <p className="text-sm text-destructive" role="alert">
                {erroAoCriar}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setCreateOpen(false);
                setEmpresa(null);
                setVinculo(VINCULO_VAZIO);
                setErroAoCriar(null);
              }}
            >
              {t("Cancelar")}
            </Button>
            <Button disabled={!fullName.trim() || saving} onClick={() => void create()}>
              {t("Criar")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
