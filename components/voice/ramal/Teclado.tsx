"use client";
import { Button } from "@/components/ui/button";

const TECLAS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"] as const;

export function Teclado({ aoTeclar }: { aoTeclar: (tecla: string) => void }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {TECLAS.map((tecla) => (
        <Button key={tecla} type="button" variant="outline" className="tabular-nums" onClick={() => aoTeclar(tecla)}>
          {tecla}
        </Button>
      ))}
    </div>
  );
}
