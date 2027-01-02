"use client";
/**
 * Conectar o número oficial por um serviço que é Tech Provider da Meta.
 *
 * Para quem não tem app na Meta: a empresa conecta o número lá (podendo mantê-lo no
 * app WhatsApp Business do celular) e cola aqui a chave da conta dela. O nome do
 * serviço vem do servidor: tela não nomeia provedor (`lint:channels`).
 *
 * A chave vive só no estado desta tela, entre buscar os números e conectar, e sai
 * dela assim que conecta. O servidor também não a guarda.
 */
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  entregaEmOutroSistema,
  useConectarPeloServico,
  useNumerosDoServico,
} from "@/hooks/channels/useOfficialChannel";
import { useT } from "@/hooks/i18n/useT";

export function ConectarPorServico({
  rotulo,
  urlDeCadastro,
  conectado,
  phoneNumberIdAtual = null,
}: {
  rotulo: string;
  urlDeCadastro: string;
  conectado: boolean;
  /** O número em produção, se há um: conectar outro o substitui, e a pessoa precisa saber antes. */
  phoneNumberIdAtual?: string | null;
}) {
  const t = useT();
  const buscar = useNumerosDoServico();
  const conectar = useConectarPeloServico();
  const [chave, setChave] = useState("");
  const [numero, setNumero] = useState("");
  /** O servidor que recebe as mensagens hoje, quando não é este. */
  const [entregaAtual, setEntregaAtual] = useState<string | null>(null);

  const numeros = buscar.data?.data.numeros ?? null;
  const prontos = numeros?.filter((n) => n.pronto) ?? [];
  const escolhido = numeros?.find((n) => n.id === numero);
  const trocaDeNumero = Boolean(
    conectado && phoneNumberIdAtual && escolhido && escolhido.phoneNumberId !== phoneNumberIdAtual,
  );
  const ocupado = buscar.isPending || conectar.isPending;

  function trocarChave(valor: string) {
    setChave(valor);
    // A lista é da chave anterior: outra chave é outra conta.
    buscar.reset();
    setNumero("");
    setEntregaAtual(null);
  }

  function buscarNumeros(e: React.FormEvent) {
    e.preventDefault();
    setEntregaAtual(null);
    buscar.mutate(chave.trim(), {
      onSuccess: (r) => setNumero(r.data.numeros.find((n) => n.pronto)?.id ?? ""),
    });
  }

  function conectarNumero(substituir: boolean) {
    conectar.mutate(
      { chave: chave.trim(), numero, substituir_entrega: substituir },
      {
        onSuccess: (r) => {
          const nome = `${r.data.displayName} ${r.data.phoneNumber ?? ""}`.trim();
          if (r.data.webhookRegistro?.registrado) toast.success(`${t("Conectado:")} ${nome}`);
          else toast.warning(`${nome}: ${t("o número envia, mas ainda não recebe. Veja o motivo nesta tela.")}`);
          trocarChave("");
        },
        onError: (err) => setEntregaAtual(entregaEmOutroSistema(err)),
      },
    );
  }

  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="conectar-por-servico">
      <div>
        <h2 className="font-medium">
          {conectado ? t("Trocar o número pelo") : t("Conectar pelo")} {rotulo}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("Para quem não tem um app na Meta. Conecte o número no serviço, que é Tech Provider da Meta, e cole aqui a chave da sua conta. O número pode continuar no app WhatsApp Business do celular.")}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("É um serviço de terceiro e pago. As mensagens recebidas passam pelos servidores dele antes de chegar aqui; as enviadas vão direto para a Meta.")}{" "}
          <a
            href={urlDeCadastro}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium underline underline-offset-2"
          >
            {t("Criar conta no serviço")}
          </a>
        </p>
      </div>

      <form onSubmit={buscarNumeros} className="flex flex-col gap-1.5">
        <Label htmlFor="chave-do-servico">{t("Chave da sua conta no serviço")}</Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="chave-do-servico"
            type="password"
            autoComplete="off"
            value={chave}
            onChange={(e) => trocarChave(e.target.value)}
            placeholder="ec_live_…"
            disabled={conectar.isPending}
            required
          />
          <Button type="submit" variant="outline" disabled={ocupado || !chave.trim()} data-testid="btn-buscar-numeros">
            {buscar.isPending ? t("Buscando…") : t("Buscar números")}
          </Button>
        </div>
        <span className="text-xs text-muted-foreground">
          {t("Fica no painel do serviço, em Developers. É usada só para conectar e não é guardada. Se outro sistema já usa uma chave desta conta, cole a mesma: criar outra cancela a anterior.")}
        </span>
      </form>

      {numeros && prontos.length === 0 ? (
        <p className="text-sm text-destructive" role="status" data-testid="sem-numero-pronto">
          {t("Nenhum número desta conta está pronto para conectar. Termine a conexão dele no serviço e busque de novo.")}
        </p>
      ) : null}

      {numeros && prontos.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="numero-do-servico">{t("Número")}</Label>
          <NativeSelect
            id="numero-do-servico"
            value={numero}
            onChange={(e) => {
              setNumero(e.target.value);
              setEntregaAtual(null);
            }}
            disabled={conectar.isPending}
          >
            {numeros.map((n) => (
              <option key={n.id} value={n.id} disabled={!n.pronto}>
                {[n.telefone, n.nome].filter(Boolean).join(" · ") || n.id}
                {n.pronto ? "" : ` (${t("ainda não está pronto no serviço")})`}
              </option>
            ))}
          </NativeSelect>

          {trocaDeNumero ? (
            <p className="text-sm text-amber-700 dark:text-amber-400" data-testid="aviso-troca-pelo-servico">
              {t("Este número substitui o que está em produção nesta empresa.")}
            </p>
          ) : null}
          {entregaAtual ? (
            <div
              className="flex flex-col items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
              role="alert"
              data-testid="entrega-em-outro-sistema"
            >
              <span>
                {t("As mensagens deste número já chegam em outro sistema:")} <strong>{entregaAtual}</strong>.{" "}
                {t("Se você continuar, elas passam a chegar só aqui.")}
              </span>
              <Button type="button" variant="outline" onClick={() => conectarNumero(true)} disabled={ocupado}>
                {conectar.isPending ? t("Conectando…") : t("Trazer as mensagens para cá")}
              </Button>
            </div>
          ) : (
            <div>
              <Button
                type="button"
                onClick={() => conectarNumero(false)}
                disabled={ocupado || !numero}
                data-testid="btn-conectar-pelo-servico"
              >
                {conectar.isPending
                  ? t("Conectando…")
                  : trocaDeNumero
                    ? t("Substituir o número em produção")
                    : t("Conectar este número")}
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </Card>
  );
}
