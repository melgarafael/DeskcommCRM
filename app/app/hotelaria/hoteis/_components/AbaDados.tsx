"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

import { SeletorDeNumero } from "./SeletorDeNumero";
import { mensagemDoErro, URL_DOS_HOTEIS, type HotelDetalhado } from "./tipos";

const hora = (h: string | null) => (h ? h.slice(0, 5) : "");

/** Aba Dados: nome, fuso, horários, link de avaliação e o número de WhatsApp. */
export function AbaDados({ hotel, aoSalvar }: { hotel: HotelDetalhado; aoSalvar: () => Promise<void> }) {
  const t = useT();
  const [nome, setNome] = useState(hotel.nome);
  const [fuso, setFuso] = useState(hotel.fuso);
  const [checkin, setCheckin] = useState(hora(hotel.horario_checkin));
  const [checkout, setCheckout] = useState(hora(hotel.horario_checkout));
  const [link, setLink] = useState(hotel.link_de_avaliacao ?? "");
  const [numero, setNumero] = useState(hotel.channel_session_id);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    setSalvando(true);
    setErro(null);
    try {
      await apiClient.patch(`${URL_DOS_HOTEIS}/${hotel.id}`, {
        nome,
        fuso,
        horario_checkin: checkin || null,
        horario_checkout: checkout || null,
        link_de_avaliacao: link.trim() || null,
        channel_session_id: numero,
      });
      toast.success(t("Dados do hotel salvos."));
      await aoSalvar();
    } catch (falha) {
      setErro(mensagemDoErro(falha, t("Não foi possível salvar os dados do hotel.")));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Card className="p-6">
      <form className="space-y-4" onSubmit={(e) => void salvar(e)}>
        <div className="space-y-1">
          <Label htmlFor="dados-nome">{t("Nome do hotel")}</Label>
          <Input id="dados-nome" value={nome} maxLength={120} required onChange={(e) => setNome(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="dados-fuso">{t("Fuso horário")}</Label>
          <Input id="dados-fuso" value={fuso} onChange={(e) => setFuso(e.target.value)} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="dados-checkin">{t("Check-in a partir de")}</Label>
            <Input id="dados-checkin" type="time" value={checkin} onChange={(e) => setCheckin(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="dados-checkout">{t("Check-out até")}</Label>
            <Input id="dados-checkout" type="time" value={checkout} onChange={(e) => setCheckout(e.target.value)} />
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="dados-link">{t("Link de avaliação")}</Label>
          <Input id="dados-link" type="url" placeholder="https://" value={link} onChange={(e) => setLink(e.target.value)} />
          <p className="text-xs text-text-muted">{t("Onde o hóspede satisfeito deixa a avaliação pública (Google, TripAdvisor, Booking).")}</p>
        </div>
        <div className="space-y-1">
          <Label>{t("Número de WhatsApp do hotel")}</Label>
          <SeletorDeNumero valor={numero} onChange={setNumero} />
        </div>
        {erro && <p className="text-sm text-destructive">{erro}</p>}
        <Button type="submit" disabled={salvando || !nome.trim()}>
          {salvando ? t("Salvando…") : t("Salvar")}
        </Button>
      </form>
    </Card>
  );
}
