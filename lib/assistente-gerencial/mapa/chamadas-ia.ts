import { chamadasDaFerramenta, type ChamadaDeFerramenta } from "../chamadas-ia";

/** Coleta propostas de edição sem executá-las nem modificar o mapa. */
export function chamadasDeEdicaoDoMapa(resultado: {
  steps?: ReadonlyArray<{ toolCalls?: ReadonlyArray<ChamadaDeFerramenta> }>;
  toolCalls?: ReadonlyArray<ChamadaDeFerramenta>;
}): ChamadaDeFerramenta[] {
  return chamadasDaFerramenta(resultado, "editar_mapa");
}
