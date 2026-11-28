"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { usePessoasDaAgenda } from "@/hooks/agenda/usePessoasDaAgenda";
import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

type Props = { tipoId: string; nome: string; orgId: string };

export function DefinirResponsavelDaAgenda(props: Props & { aoConcluir?: (relato: string) => void }) {
  const t = useT();
  const org = useActiveOrg();
  const router = useRouter();
  const [aberto, abrir] = useState(false);
  const [salvando, salvar] = useState(false);
  const [resultado, concluir] = useState<string>();
  if (org?.orgId !== props.orgId) return null;
  if (resultado)
    return (
      <p role="status">
        {props.nome} · {t(resultado)}
      </p>
    );
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => abrir(true)}>
        {t("Definir responsável")} · {props.nome}
      </Button>
      <Dialog
        open={aberto}
        onOpenChange={(valor) => {
          if (!salvando) abrir(valor);
        }}
      >
        {aberto && (
          <DialogContent>
            <DialogTitle>{t("Definir responsável")}</DialogTitle>
            <DialogDescription>{props.nome}</DialogDescription>
            <Escolha
              {...props}
              salvando={salvando}
              salvar={salvar}
              cancelar={() => abrir(false)}
              concluir={(confirmado) => {
                const relato = confirmado
                    ? "Responsável salvo e conferido."
                    : "Alteração gravada. Consulte a agenda para conferir o responsável.";
                concluir(relato);
                props.aoConcluir?.(`${props.nome} · ${t(relato)}`);
                abrir(false);
                router.refresh();
              }}
            />
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function Escolha({
  tipoId,
  orgId,
  salvando,
  salvar,
  cancelar,
  concluir,
}: Props & {
  salvando: boolean;
  salvar: (valor: boolean) => void;
  cancelar: () => void;
  concluir: (valor: boolean) => void;
}) {
  const t = useT();
  const pessoas = usePessoasDaAgenda(orgId);
  const [id, escolher] = useState("");
  const [erro, falhou] = useState("");
  async function confirmar() {
    if (salvando || !id) return;
    salvar(true);
    falhou("");
    try {
      const resposta = await apiClient.post<{ data: { confirmado: boolean } }>(
        "/api/v1/assistente-gerencial/agenda/responsavel",
        {
          organizacao_da_proposta: orgId,
          tipo_id: tipoId,
          responsavel_id: id,
        },
      );
      concluir(resposta.data.confirmado);
    } catch (e) {
      falhou(e instanceof Error ? e.message : t("Consulte a agenda novamente."));
    } finally {
      salvar(false);
    }
  }
  return (
    <>
      <label>
        {t("Responsável")}
        <select
          className="block w-full rounded-md border bg-background p-2"
          value={id}
          disabled={salvando}
          onChange={(e) => escolher(e.target.value)}
        >
          <option value="">{t("Selecione uma pessoa")}</option>
          {pessoas.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.nome}
            </option>
          ))}
        </select>
      </label>
      {pessoas.isPending && <p role="status">{t("Carregando equipe…")}</p>}
      {pessoas.isError && <p role="alert">{t("Não foi possível carregar a equipe.")}</p>}
      {pessoas.isSuccess && !pessoas.data.length && <p>{t("Nenhum membro ativo.")}</p>}
      {erro && <p role="alert">{erro}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={salvando} onClick={cancelar}>
          {t("Cancelar")}
        </Button>
        <Button disabled={salvando || !id || !pessoas.isSuccess} onClick={confirmar}>
          {t("Salvar")}
        </Button>
      </DialogFooter>
    </>
  );
}
