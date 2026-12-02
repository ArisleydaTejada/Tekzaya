
import type { ReportDraft, ReportDraftMiss } from "@tekzaya/shared";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { draftReportWithAi } from "../../api/ai";
import { SparkleIcon } from "../../components/icons";

const MISS_MESSAGE: Record<ReportDraftMiss, string> = {
  unavailable:
    "La IA no respondió esta vez. Inténtalo de nuevo en un momento o arma el reporte con «Añadir gráfica».",
  too_fast:
    "Espera unos segundos antes de volver a pedirlo.",
  not_understood:
    "La IA no encontró gráficas para eso. Prueba a nombrar qué contar y de qué período, por ejemplo «tickets resueltos por prioridad este mes».",
};

export function ReportPrompt({
  onDraft,
}: {
  onDraft: (draft: ReportDraft) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  const mutation = useMutation({
    mutationFn: draftReportWithAi,
    onSuccess: (result) => {
      if (!result.draft) {
        setMessage(MISS_MESSAGE[result.reason ?? "not_understood"]);

        return;
      }

      setMessage(null);
      onDraft(result.draft);
      setIsOpen(false);
      setPrompt("");
    },
    onError: (cause: Error) =>
      setMessage(cause.message || "No se pudo consultar a la IA"),
  });

  const text = prompt.trim();
  const ready = text.length >= 8;

  return (
    <div className="no-print fixed bottom-5 right-5 z-[9999]">
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="flex items-center gap-2 rounded-full bg-accent px-5 py-3 text-sm font-semibold text-white shadow-lg transition-all hover:scale-105 hover:bg-accent-dim"
        >
          <SparkleIcon className="h-4 w-4" />
          Crear con IA
        </button>
      )}

      {isOpen && (
        <div className="w-[min(380px,calc(100vw-2.5rem))] overflow-hidden rounded-2xl border border-[var(--field-border)] bg-[var(--content-surface)] shadow-2xl">

          <div className="flex items-center justify-between bg-accent px-4 py-3 text-white">
            <div className="flex items-center gap-2">
              <SparkleIcon className="h-5 w-5" />
              <div>
                <p className="text-sm font-semibold">
                  Crear reporte con IA
                </p>
                <p className="text-xs opacity-80">
                  Describe lo que necesitas
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Minimizar chat"
              className="rounded-md px-2 py-1 text-lg hover:bg-white/20"
            >
              −
            </button>
          </div>

          <div className="space-y-3 p-4">
            <div className="rounded-xl bg-accent/10 p-3 text-sm text-[var(--content-ink)]">
              ¡Hola! 👋 Describe el reporte que necesitas y te ayudaré a
              construirlo utilizando los datos de Tekzaya.
            </div>

            <form
              onSubmit={(event) => {
                event.preventDefault();

                if (!ready || mutation.isPending) return;

                setMessage(null);
                mutation.mutate(text);
              }}
            >
              <label
                htmlFor="report-prompt"
                className="mb-2 block text-xs font-semibold text-[var(--content-ink)]"
              >
                ¿Qué reporte deseas crear?
              </label>

              <textarea
                id="report-prompt"
                value={prompt}
                maxLength={500}
                rows={3}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder="Ej.: tickets creados y resueltos durante marzo..."
                className="w-full resize-none rounded-xl border border-[var(--field-border)] bg-[var(--content-surface)] p-3 text-sm text-[var(--content-ink)] placeholder:text-[var(--content-ink-dim)] focus:border-accent focus:outline-none"
              />

              {message && (
                <p className="mt-2 text-xs text-amber" aria-live="polite">
                  {message}
                </p>
              )}

              <button
                type="submit"
                disabled={!ready || mutation.isPending}
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent-dim disabled:opacity-60"
              >
                <SparkleIcon
                  className={mutation.isPending ? "animate-pulse" : ""}
                />
                {mutation.isPending
                  ? "Armando el reporte..."
                  : "Generar reporte"}
              </button>
            </form>

            <p className="text-center text-xs text-[var(--content-ink-dim)]">
              Podrás revisar y modificar el reporte antes de guardarlo.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
