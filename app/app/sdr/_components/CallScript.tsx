"use client";

import { useState } from "react";
import { Note, Phone } from "@/lib/ui/icons";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";

interface CallScriptProps {
  instructions: string | null;
  templateBody: string | null;
  templateInstructions: string | null;
  leadName: string;
  companyName: string | null;
}

export function CallScript({
  instructions,
  templateBody,
  templateInstructions,
  leadName,
  companyName,
}: CallScriptProps) {
  const [notes, setNotes] = useState("");

  const hasContent = instructions || templateBody || templateInstructions;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
        <Phone className="h-4 w-4" />
        Colinha de ligacao
      </div>

      {hasContent ? (
        <div className="space-y-3">
          {instructions && (
            <div className="rounded-md border bg-muted/50 p-3">
              <p className="mb-1 text-xs font-medium uppercase text-muted-foreground">
                Instrucoes do passo
              </p>
              <p className="whitespace-pre-wrap text-sm">{instructions}</p>
            </div>
          )}

          {templateBody && (
            <div className="rounded-md border bg-blue-50/50 p-3 dark:bg-blue-950/20">
              <p className="mb-1 text-xs font-medium uppercase text-muted-foreground">
                Roteiro
              </p>
              <p className="whitespace-pre-wrap text-sm">{templateBody}</p>
            </div>
          )}

          {templateInstructions && (
            <div className="rounded-md border bg-amber-50/50 p-3 dark:bg-amber-950/20">
              <p className="mb-1 text-xs font-medium uppercase text-muted-foreground">
                Dicas e objecoes
              </p>
              <p className="whitespace-pre-wrap text-sm">{templateInstructions}</p>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-md border border-dashed bg-muted/30 p-4 text-center">
          <p className="text-sm text-muted-foreground">
            Nenhum roteiro configurado para este passo.
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Ligue para <span className="font-medium">{leadName}</span>
            {companyName ? ` da ${companyName}` : ""} e registre o resultado.
          </p>
        </div>
      )}

      <Separator />

      <div>
        <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Note className="h-3.5 w-3.5" />
          Anotacoes rapidas
        </div>
        <Textarea
          placeholder="Anote pontos importantes da ligacao..."
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          className="resize-none text-sm"
        />
      </div>
    </div>
  );
}
