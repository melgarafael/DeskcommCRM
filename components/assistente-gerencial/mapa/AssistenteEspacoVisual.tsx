"use client";
import { projetarMapa } from "@/lib/assistente-gerencial/mapa/projecao";
import { ChatDoEditor, type SessaoDoEditor } from "../ChatDoEditor";
import { CanvasMapaMental } from "./CanvasMapaMental";
import { MapaFerramentas } from "./MapaFerramentas";
import { MapaSessaoProvider, useMapaSessao, type EspacoInicial } from "./MapaSessao";

export function AssistenteEspacoVisual({
  podePlanejar = false,
  espaco,
  sessao,
}: {
  podePlanejar?: boolean;
  espaco: EspacoInicial;
  sessao: SessaoDoEditor;
}) {
  return (
    <MapaSessaoProvider
      key={[sessao.organizacao, sessao.usuario, espaco?.id].join(":")}
      espaco={espaco}
      sessao={sessao}
    >
      <Editor sessao={sessao} podePlanejar={podePlanejar} />
    </MapaSessaoProvider>
  );
}

function Editor({ sessao, podePlanejar }: { sessao: SessaoDoEditor; podePlanejar: boolean }) {
  const mapa = useMapaSessao();
  const base = projetarMapa({ nodes: mapa.nodes, edges: mapa.edges });
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      <CanvasMapaMental />
      <MapaFerramentas podePlanejar={podePlanejar} />
      <ChatDoEditor
        superficie="studio"
        id={mapa.idStudio}
        sessao={sessao}
        rascunho={base}
        aplicar={(novo) => mapa.aplicarEdicaoIa(base, novo, mapa.revisaoGrafo.current)}
        desfazerEdicao={mapa.desfazerEdicaoIa}
        aoFlutuar={mapa.setFlutuante}
      />
    </div>
  );
}
