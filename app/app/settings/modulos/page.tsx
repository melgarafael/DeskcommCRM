import { redirect } from "next/navigation";

import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { modulosLigados } from "@/lib/instalacao/modulos";
import {
  CAPACIDADES_DE_MODULO_DE_TABELA,
  MODULO_DA_CAPACIDADE_DA_EMPRESA,
  capacidadesLigadas,
  empresaDesligouModulo,
  type CapacidadeDeModuloDeTabela,
} from "@/lib/organizacao/capacidades";
import { hotelariaAtivaNaEmpresa } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";

import { Modulos, type ModuloComTelaPropria, type ModuloDestaEmpresa } from "./Modulos";

export const dynamic = "force-dynamic";

/**
 * MÓDULOS DESTA EMPRESA (#5178) — a mesa de interruptores do administrador da
 * empresa, um nível abaixo de `/admin/modulos`.
 *
 * A tela mostra SÓ o que a instalação tem: módulo que o servidor não instalou
 * não aparece nem como "desligado", porque não há o que desligar. O que aparece
 * vem com o estado já resolvido (`empresaDesligouModulo`), e o interruptor grava
 * em `organizations.settings.<módulo>.ativa` pela server action.
 *
 * `admin`, e não `manager`: desligar Honorários esconde contratos e parcelas de
 * todo mundo na empresa — é decisão de quem responde pelos dados dela.
 */
export default async function Page() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (ROLE_RANK[org.role] < ROLE_RANK.admin) redirect("/403");

  const admin = createAdminClient();
  // O segundo argumento é a EMPRESA (#3868): sem ele `modulosLigados` responde
  // pela instalação inteira, e a tela mostraria um módulo que a empresa desligou.
  const [{ data, error }, modulos] = await Promise.all([
    admin.from("organizations").select("settings").eq("id", org.orgId).maybeSingle(),
    modulosLigados(admin, org.orgId),
  ]);
  // Ler e não conseguir dizer o estado seria pior que não abrir: o admin veria
  // todos os interruptores "ligados" e desligaria o que já estava desligado.
  if (error) throw new Error("modulos_da_empresa_read_failed");

  const settings = (data as { settings?: unknown } | null)?.settings;
  const instalados: ModuloDestaEmpresa[] = CAPACIDADES_DE_MODULO_DE_TABELA.filter((capacidade) =>
    modulos.includes(MODULO_DA_CAPACIDADE_DA_EMPRESA[capacidade].modulo),
  ).map((capacidade) => ({
    capacidade,
    ativa: !empresaDesligouModulo(settings, capacidade),
  }));

  // A hotelaria liga na tela dela (nasce desligada; ligar pede hotel e
  // tradutor): aqui só o estado e o caminho, e só se a instalação a tem.
  // Os trabalhadores seguem o mesmo desenho: ligar pede uma conta.
  const comTelaPropria: ModuloComTelaPropria[] = [];
  if (modulos.includes("hotelaria")) {
    comTelaPropria.push({ modulo: "hotelaria", ativa: hotelariaAtivaNaEmpresa(settings) });
  }
  if (modulos.includes("trabalhadores")) {
    comTelaPropria.push({
      modulo: "trabalhadores",
      ativa: capacidadesLigadas(settings, modulos).includes("trabalhadores"),
    });
  }

  return (
    <>
      {/* Caminho de volta ao índice, como nas irmãs. Sem `titulo`: o `<h1>` é
          do `Modulos`, que já o rende no seu próprio container. */}
      <div className="mx-auto w-full max-w-3xl px-6 pt-6">
        <CabecalhoDaSubTela idioma={user.idioma} />
      </div>
      <Modulos instalados={instalados} comTelaPropria={comTelaPropria} />
    </>
  );
}
