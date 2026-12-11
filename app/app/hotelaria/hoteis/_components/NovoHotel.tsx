"use client";

import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

import { QuadroDoSegredo } from "./QuadroDoSegredo";
import { SeletorDeNumero } from "./SeletorDeNumero";
import { mensagemDoErro, URL_DOS_HOTEIS } from "./tipos";

interface Criado {
  propriedade: { id: string; nome: string };
  segredo: string;
  caminho_da_entrada: string;
  aviso?: string;
}

/** Cadastro do hotel: nome, fuso e número. O segredo aparece uma vez, aqui. */
export function NovoHotel() {
  const t = useT();
  const [nome, setNome] = useState("");
  const [fuso, setFuso] = useState("America/Sao_Paulo");
  const [numero, setNumero] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [criado, setCriado] = useState<Criado | null>(null);

  async function cadastrar(e: React.FormEvent) {
    e.preventDefault();
    setSalvando(true);
    setErro(null);
    try {
      const r = await apiClient.post<{ data: Criado }>(URL_DOS_HOTEIS, {
        nome,
        fuso,
        channel_session_id: numero,
      });
      setCriado(r.data);
    } catch (falha) {
      setErro(mensagemDoErro(falha, t("Não foi possível cadastrar o hotel.")));
    } finally {
      setSalvando(false);
    }
  }

  if (criado) {
    const url = `${window.location.origin}${criado.caminho_da_entrada}`;
    return (
      <div className="mx-auto max-w-3xl space-y-6 p-6">
        <h1 className="text-xl font-semibold">{t("Hotel cadastrado")}</h1>
        <Card className="space-y-4 p-6">
          <p>
            {t("Endereço que o sistema do hotel chama:")} <code className="break-all text-sm">{url}</code>
          </p>
          <QuadroDoSegredo segredo={criado.segredo} />
          {criado.aviso && <p className="text-sm text-warning-fg">{criado.aviso}</p>}
          <Button asChild>
            <Link href={`/app/hotelaria/hoteis/${criado.propriedade.id}`}>{t("Abrir o hotel")}</Link>
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <h1 className="text-xl font-semibold">{t("Cadastrar hotel")}</h1>
      <Card className="p-6">
        <form className="space-y-4" onSubmit={(e) => void cadastrar(e)}>
          <div className="space-y-1">
            <Label htmlFor="nome-do-hotel">{t("Nome do hotel")}</Label>
            <Input id="nome-do-hotel" value={nome} maxLength={120} required onChange={(e) => setNome(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="fuso-do-hotel">{t("Fuso horário")}</Label>
            <Input id="fuso-do-hotel" value={fuso} onChange={(e) => setFuso(e.target.value)} />
            <p className="text-xs text-text-muted">{t("O horário da cidade do hotel, como America/Sao_Paulo.")}</p>
          </div>
          <div className="space-y-1">
            <Label>{t("Número de WhatsApp do hotel")}</Label>
            <SeletorDeNumero valor={numero} onChange={setNumero} />
            <p className="text-xs text-text-muted">{t("É por ele que saem as mensagens prontas da estadia. Dá para escolher depois.")}</p>
          </div>
          {erro && <p className="text-sm text-destructive">{erro}</p>}
          <Button type="submit" disabled={salvando || !nome.trim()}>
            {salvando ? t("Cadastrando…") : t("Cadastrar")}
          </Button>
        </form>
      </Card>
    </div>
  );
}
