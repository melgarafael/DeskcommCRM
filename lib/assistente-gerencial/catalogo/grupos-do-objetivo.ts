import "server-only";
import { Impedimento } from "../preparar-plano";
import type { Plano } from "./plano";

const sobreposicao =
  "O mesmo contato aparece em mais de um grupo. Reúna as ações dele em uma revisão.";
const separar = "Separe as ações que dependem de outra revisão antes de continuar.";

// Chamadas paralelas podem terminar em qualquer ordem. Nunca misturar os índices locais
// dos cartões, os filtros ou os recibos de duas revisões independentes.
export function reunirGrupos(pedidos: ReadonlyMap<number, Plano[]>) {
  const grupos = [...pedidos].sort(([a], [b]) => a - b).flatMap(([, planos]) => planos);
  if (pedidos.size <= 1) return grupos;
  if (grupos.length > 8) throw new Impedimento(separar);
  const vistos = new Set<string>();
  const primeiro = grupos[0]?.dados;
  for (const { dados } of grupos) {
    if (
      dados.org !== primeiro?.org ||
      dados.usuario !== primeiro.usuario ||
      dados.conferidos.length
    )
      throw new Impedimento(separar);
    const alvos = new Set<string>();
    for (const p of dados.passos) {
      if (p.tipo === "ficha") {
        alvos.add(p.id);
        if (p.email) alvos.add("email/" + p.email.toLowerCase());
        if (p.telefone) alvos.add("telefone/" + p.telefone);
      } else if (p.tipo === "negocio" || p.tipo === "tratamento" || p.tipo === "tarefa") {
        alvos.add(p.contato.id);
      } else throw new Impedimento(separar);
    }
    for (const chave of alvos) {
      if (vistos.has(chave)) throw new Impedimento(sobreposicao);
      vistos.add(chave);
    }
  }
  return grupos;
}
