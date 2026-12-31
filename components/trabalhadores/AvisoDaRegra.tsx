"use client";

import Link from "next/link";

import { Button } from "@/components/ui/button";
import type { Trabalhador } from "@/lib/trabalhadores/respostas";

import { Aviso, useFormato } from "./pecas";
import { AUTONOMIA, FUNCAO } from "./rotulos";

/**
 * A regra da tarefa só vale para quem também pode executar sozinho. Sem isso a mudança vira proposta, e a
 * pessoa precisa saber antes de criar. Com "A equipe decide", olha todos os que podem receber o pedido. Quem só
 * coordena passa a mudança a um operador, então os operadores contam junto.
 */
export function AvisoDaRegra({ equipe, escolhido }: { equipe: Trabalhador[]; escolhido: string }) {
  const { t } = useFormato();
  const recebe = (x: Trabalhador) => x.funcoes.includes("operador") || x.funcoes.includes("coordenador");
  const dono = equipe.find((x) => x.id === escolhido);
  const soCoordena = !!dono && dono.funcoes.includes("coordenador") && !dono.funcoes.includes("operador");
  const faltam = equipe
    .filter((x) => (escolhido ? x.id === escolhido || (soCoordena && x.funcoes.includes("operador")) : recebe(x)))
    .filter((x) => x.autonomia !== 4 || !recebe(x));
  if (faltam.length === 0) return null;
  return (
    <Aviso
      tom="atencao"
      titulo={t("Mesmo dentro da regra, esta tarefa pode esperar a sua aprovação.")}
      acao={
        // Noutra aba: aqui a pessoa já escreveu o pedido e a regra.
        <Button asChild variant="outline">
          <Link href="/app/trabalhadores/equipe" target="_blank">
            {t("Abrir a equipe em outra aba")}
          </Link>
        </Button>
      }
    >
      <p>
        {t("Para aplicar sozinho, quem faz precisa da função {funcao} e da opção “{opcao}”. As duas ficam em “Editar”, na equipe.")
          .replace("{funcao}", t(FUNCAO.operador))
          .replace("{opcao}", t(AUTONOMIA[4]))}
      </p>
      <p>{t("Falta para: {nomes}").replace("{nomes}", () => faltam.map((x) => x.nome).join(", "))}</p>
    </Aviso>
  );
}
