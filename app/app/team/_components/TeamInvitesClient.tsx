"use client";

import { useMemo, useState } from "react";
import { Paginacao } from "@/components/ui/paginacao";
import { toast } from "sonner";

import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { channelLabel, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { useTeamInvites, type TeamInvite } from "@/hooks/team/useTeamInvites";
import { useResendInvite } from "@/hooks/team/useResendInvite";
import { useRevokeInvite } from "@/hooks/team/useRevokeInvite";
import { useSendInviteWhatsapp } from "@/hooks/team/useSendInviteWhatsapp";
import { useTelefoneExemplo } from "@/hooks/contacts/useTelefoneExemplo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ArrowsClockwise, Copy, DotsThree, Warning, WhatsappLogo } from "@/lib/ui/icons";
import { copyToClipboard } from "@/lib/clipboard";
import type { StatusConvite } from "@/lib/team/convite-status";
import { rotuloDoPapel } from "@/lib/auth/types";

interface Props {
  /** admin: mostra as ações de reenviar/revogar. Manager só lê. */
  canManage: boolean;
}

const BADGE_VARIANT: Record<StatusConvite, "default" | "outline" | "secondary" | "destructive"> = {
  aceito: "default",
  pendente: "outline",
  expirado: "secondary",
  revogado: "destructive",
};

export function TeamInvitesClient({ canManage }: Props) {
  const t = useT();
  const telefoneExemplo = useTelefoneExemplo();
  const tagDoIdioma = useTagDeIdioma();
  const { data, isLoading, isError } = useTeamInvites();
  const resend = useResendInvite();
  const revoke = useRevokeInvite();

  /**
   * #5714 — o convite pelo WhatsApp. O número conectado e o telefone do
   * convidado são escolhidos no diálogo; a rota recusa o que não sai e devolve a
   * frase pronta, então esta tela não repete nenhuma redação de motivo.
   */
  const canais = useChannelSessions({ enabled: canManage });
  const enviarNoWhatsapp = useSendInviteWhatsapp();
  const [whatsappDialog, setWhatsappDialog] = useState<TeamInvite | null>(null);
  const [canalEscolhido, setCanalEscolhido] = useState("");
  const [telefone, setTelefone] = useState("");

  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(20);
  const [ordemEmail, setOrdemEmail] = useState<"original" | "asc" | "desc">("original");
  const invites = useMemo(() => {
    const lista = data?.data ?? [];
    if (ordemEmail === "original") return lista;
    return [...lista].sort((a, b) => {
      const comparacao = a.email.localeCompare(b.email, undefined, { sensitivity: "base" });
      return ordemEmail === "asc" ? comparacao : -comparacao;
    });
  }, [data, ordemEmail]);
  const paginaAtual = Math.min(pagina, Math.max(1, Math.ceil(invites.length / tamanho)));
  const convitesVisiveis = invites.slice((paginaAtual - 1) * tamanho, paginaAtual * tamanho);
  const [revokeDialog, setRevokeDialog] = useState<TeamInvite | null>(null);

  const STATUS_LABEL: Record<StatusConvite, string> = {
    aceito: t("Aceito"),
    pendente: t("Pendente"),
    expirado: t("Expirado"),
    revogado: t("Revogado"),
  };

  async function copyLink(url: string) {
    // Helper do repo (funciona em http://IP, self-host sem TLS), nunca a API crua.
    if (await copyToClipboard(url)) toast.success(t("Link do convite copiado."));
    else toast.error(t("Não foi possível copiar. Copie da barra do navegador."));
  }

  if (isLoading) {
    return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;
  }
  if (isError) {
    return <p className="text-sm text-destructive">{t("Erro ao carregar convites.")}</p>;
  }

  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-sm font-semibold">{t("Convites")}</h2>
        <p className="text-xs text-muted-foreground">
          {t("Convites enviados e seu status. Um convite aceito vira membro na lista acima.")}
        </p>
      </div>

      {invites.length > 0 && (
        <label className="flex items-center gap-2 text-sm md:hidden">
          {t("Ordenar por")}
          <select
            className="rounded-md border bg-background px-2 py-1"
            value={ordemEmail}
            onChange={(event) => {
              setOrdemEmail(event.target.value as "original" | "asc" | "desc");
              setPagina(1);
            }}
          >
            <option value="original">{t("Enviado em")}</option>
            <option value="asc">{t("E-mail")} ↑</option>
            <option value="desc">{t("E-mail")} ↓</option>
          </select>
        </label>
      )}

      {invites.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("Nenhum convite enviado.")}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table className="max-md:block">
            <TableHeader className="max-md:hidden">
              <TableRow>
                <TableHead
                  aria-sort={
                    ordemEmail === "original"
                      ? "none"
                      : ordemEmail === "asc"
                        ? "ascending"
                        : "descending"
                  }
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOrdemEmail(ordemEmail === "asc" ? "desc" : "asc");
                      setPagina(1);
                    }}
                  >
                    {t("E-mail")} {ordemEmail === "asc" ? "↑" : ordemEmail === "desc" ? "↓" : "↕"}
                  </button>
                </TableHead>
                <TableHead>{t("Papel")}</TableHead>
                <TableHead>{t("Interface")}</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead>{t("E-mail enviado")}</TableHead>
                <TableHead>{t("Enviado em")}</TableHead>
                <TableHead>{t("Expira em")}</TableHead>
                <TableHead>{t("Convidado por")}</TableHead>
                {canManage ? <TableHead className="w-[60px]" /> : null}
              </TableRow>
            </TableHeader>
            <TableBody className="max-md:block">
              {convitesVisiveis.map((inv) => {
                const emAberto = inv.status === "pendente" || inv.status === "expirado";
                return (
                  <TableRow
                    key={inv.id}
                    className="max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:px-4 max-md:py-2"
                  >
                    <TableCell className="font-medium max-md:basis-full max-md:p-0 max-md:wrap-anywhere">
                      {inv.email}
                    </TableCell>
                    <TableCell className="max-md:p-0">
                      <Badge variant="secondary">{t(rotuloDoPapel(inv.role))}</Badge>
                    </TableCell>
                    <TableCell className="text-sm max-md:hidden">
                      {inv.interface_settings?.destinos
                        ? t("Personalizada")
                        : inv.interface_settings?.preset === "simplificada"
                          ? t("Simplificada")
                          : t("Completa")}
                    </TableCell>
                    <TableCell className="max-md:p-0">
                      <Badge variant={BADGE_VARIANT[inv.status]}>{STATUS_LABEL[inv.status]}</Badge>
                    </TableCell>
                    {/* No celular o cabeçalho some: o rótulo vem do atributo,
                        senão o «Sim» fica solto sem dizer do quê. */}
                    <TableCell
                      data-rotulo={t("E-mail enviado")}
                      className="max-md:basis-full max-md:p-0 max-md:before:mr-1.5 max-md:before:text-muted-foreground max-md:before:content-[attr(data-rotulo)]"
                    >
                      {inv.email_dispatched ? (
                        <span className="text-sm text-muted-foreground">{t("Sim")}</span>
                      ) : (
                        <div className="flex flex-col gap-1">
                          <span className="flex items-center gap-1 text-sm text-destructive">
                            <Warning size={14} weight="fill" />
                            {t("Não saiu")}
                          </span>
                          {emAberto && inv.accept_url ? (
                            <Button
                              variant="outline"
                              size="sm"
                              className="w-fit gap-1 text-xs md:h-7"
                              onClick={() => copyLink(inv.accept_url!)}
                            >
                              <Copy size={13} />
                              {t("Copiar link")}
                            </Button>
                          ) : null}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground max-md:hidden">
                      {new Date(inv.last_sent_at).toLocaleString(tagDoIdioma)}
                      {inv.resend_count > 0 ? (
                        <span className="ml-1 text-xs">
                          ({t("reenviado")} {inv.resend_count}×)
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell
                      data-rotulo={t("Expira em")}
                      className="text-sm text-muted-foreground max-md:flex-auto max-md:p-0 max-md:text-xs max-md:before:mr-1.5 max-md:before:text-muted-foreground max-md:before:content-[attr(data-rotulo)]"
                    >
                      {inv.status === "aceito"
                        ? "—"
                        : new Date(inv.expires_at).toLocaleString(tagDoIdioma)}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground max-md:hidden">
                      {inv.inviter_name ?? "—"}
                    </TableCell>
                    {canManage ? (
                      <TableCell className="max-md:ml-auto max-md:p-0">
                        {emAberto ? (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" aria-label={t("Ações")}>
                                <DotsThree size={20} />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                disabled={resend.isPending}
                                onClick={async () => {
                                  try {
                                    await resend.mutateAsync(inv.id);
                                    toast.success(t("Convite reenviado."));
                                  } catch {
                                    /* showApiError já disparou */
                                  }
                                }}
                              >
                                <ArrowsClockwise size={16} />
                                {t("Reenviar")}
                              </DropdownMenuItem>
                              {inv.accept_url ? (
                                <DropdownMenuItem onClick={() => copyLink(inv.accept_url!)}>
                                  <Copy size={16} />
                                  {t("Copiar link")}
                                </DropdownMenuItem>
                              ) : null}
                              {inv.accept_url ? (
                                <DropdownMenuItem
                                  onClick={() => {
                                    setWhatsappDialog(inv);
                                    setCanalEscolhido("");
                                    setTelefone("");
                                  }}
                                >
                                  <WhatsappLogo size={16} />
                                  {t("Enviar pelo WhatsApp")}
                                </DropdownMenuItem>
                              ) : null}
                              <DropdownMenuItem
                                className="text-destructive focus:text-destructive"
                                onClick={() => setRevokeDialog(inv)}
                              >
                                {t("Revogar")}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : null}
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {invites.length > 20 && (
        <Paginacao
          pagina={paginaAtual}
          totalDePaginas={Math.max(1, Math.ceil(invites.length / tamanho))}
          total={invites.length}
          tamanho={tamanho}
          onPagina={setPagina}
          onTamanho={(n) => {
            setTamanho(n);
            setPagina(1);
          }}
        />
      )}

      <Dialog open={!!revokeDialog} onOpenChange={(o) => !o && setRevokeDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Revogar convite")}</DialogTitle>
            <DialogDescription>
              {revokeDialog?.email}{" "}
              {t("não poderá mais usar este convite para entrar. Você pode enviar um novo depois.")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRevokeDialog(null)}>
              {t("Cancelar")}
            </Button>
            <Button
              variant="destructive"
              disabled={revoke.isPending}
              onClick={async () => {
                if (!revokeDialog) return;
                try {
                  await revoke.mutateAsync(revokeDialog.id);
                  toast.success(t("Convite revogado."));
                  setRevokeDialog(null);
                } catch {
                  /* showApiError já disparou */
                }
              }}
            >
              {t("Revogar")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* #5714 — o convite em aberto pelo WhatsApp do número conectado. */}
      <Dialog open={!!whatsappDialog} onOpenChange={(o) => !o && setWhatsappDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Enviar convite pelo WhatsApp")}</DialogTitle>
            <DialogDescription>
              {whatsappDialog?.email}{" "}
              {t("vai receber o link do convite numa mensagem de WhatsApp.")}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="convite-whatsapp-canal">{t("Número conectado")}</Label>
              <Select value={canalEscolhido} onValueChange={setCanalEscolhido}>
                <SelectTrigger id="convite-whatsapp-canal">
                  <SelectValue placeholder={t("Escolha o número")} />
                </SelectTrigger>
                <SelectContent>
                  {(canais.data ?? []).map((canal) => (
                    <SelectItem key={canal.id} value={canal.id}>
                      {channelLabel(canal, t)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {canais.data?.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("Nenhum número de WhatsApp conectado. Conecte um número em Conexões.")}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="convite-whatsapp-telefone">{t("Telefone do convidado")}</Label>
              <Input
                id="convite-whatsapp-telefone"
                inputMode="tel"
                autoComplete="off"
                placeholder={telefoneExemplo}
                value={telefone}
                onChange={(evento) => setTelefone(evento.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {t("Comece pelo código do país, por exemplo {exemplo}.").replace("{exemplo}", () => telefoneExemplo)}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setWhatsappDialog(null)}>
              {t("Cancelar")}
            </Button>
            <Button
              disabled={
                enviarNoWhatsapp.isPending || !canalEscolhido || telefone.trim() === ""
              }
              onClick={async () => {
                if (!whatsappDialog) return;
                const destino = telefone.replace(/[^\d+]/g, "").replace(/^\+?/, "+");
                try {
                  const resposta = await enviarNoWhatsapp.mutateAsync({
                    id: whatsappDialog.id,
                    channel_session_id: canalEscolhido,
                    telefone: destino,
                  });
                  const desfecho = resposta?.data;
                  if (desfecho?.enviado) {
                    toast.success(desfecho.mensagem);
                    setWhatsappDialog(null);
                  } else {
                    // O motivo vem em frase da rota ("conexão desconectada", "o
                    // convite expirou"): a tela não reescreve nenhum deles.
                    toast.error(desfecho?.mensagem ?? t("Não foi possível enviar."));
                  }
                } catch {
                  /* showApiError já disparou */
                }
              }}
            >
              <WhatsappLogo size={16} />
              {t("Enviar")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
