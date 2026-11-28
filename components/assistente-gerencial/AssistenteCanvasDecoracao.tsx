import { Background, Controls } from "@xyflow/react";

/** Fundo e controles visuais comuns aos três canvases. */
export function AssistenteCanvasDecoracao({
  controlesInterativos = false,
  mostrarControles = true,
}: {
  controlesInterativos?: boolean;
  mostrarControles?: boolean;
}) {
  return (
    <>
      <Background />
      {mostrarControles && (
        <Controls
          position="bottom-left"
          showInteractive={controlesInterativos}
          className="!bottom-5 !left-5 max-sm:!bottom-[11rem]"
        />
      )}
    </>
  );
}
