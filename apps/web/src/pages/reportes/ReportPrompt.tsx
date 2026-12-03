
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
    "No encontré gráficas para eso. Cuéntame qué quieres ver y de cuándo, por ejemplo «cuántos tickets resolvimos este mes por prioridad».",
  off_topic:
    "Solo puedo ayudarte a armar reportes con los datos de Tekzaya. Prueba con algo como «cómo vamos este mes» o «quién resolvió más tickets».",
};

/** Lo último que se habló: lo que escribió la persona y lo que contestó la IA. */
type Exchange = { asked: string; answer: string; isWarning: boolean };

export function ReportPrompt({
  onDraft,
}: {
  onDraft: (draft: ReportDraft) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [exchange, setExchange] = useState<Exchange | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  const mutation = useMutation({
    mutationFn: draftReportWithAi,
    onSuccess: (result, asked) => {
      if (!result.draft) {
        const reason = result.reason ?? "not_understood";
        // Lo que no depende del modelo (sin IA, con prisa) se avisa; lo que contesta, se conversa.
        const isWarning = reason === "unavailable" || reason === "too_fast";
        setExchange({ asked, answer: result.message ?? MISS_MESSAGE[reason], isWarning });

        if (!isWarning) setPrompt("");

        return;
      }

      setExchange(null);
      onDraft(result.draft);
      setIsOpen(false);
      setPrompt("");
    },
    onError: (cause: Error, asked) =>
      setExchange({ asked, answer: cause.message || "No se pudo consultar a la IA", isWarning: true }),
  });

  const text = prompt.trim();
  const ready = text.length >= 2;

  const submit = () => {
    if (!ready || mutation.isPending) return;

    mutation.mutate(text);
  };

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
              ¡Hola! 👋 Cuéntame con tus palabras qué quieres ver y te armo
              el reporte con los datos de Tekzaya.
            </div>

            {exchange && (
              <div className="space-y-2" aria-live="polite">
                <p className="ml-8 rounded-xl bg-[var(--field-border)]/40 p-3 text-sm text-[var(--content-ink)]">
                  {exchange.asked}
                </p>
                <p
                  className={
                    exchange.isWarning
                      ? "mr-8 rounded-xl bg-amber/10 p-3 text-sm text-amber"
                      : "mr-8 rounded-xl bg-accent/10 p-3 text-sm text-[var(--content-ink)]"
                  }
                >
                  {exchange.answer}
                </p>
              </div>
            )}

            <form
              onSubmit={(event) => {
                event.preventDefault();
                submit();
              }}
            >
              <label
                htmlFor="report-prompt"
                className="mb-2 block text-xs font-semibold text-[var(--content-ink)]"
              >
                ¿Qué quieres ver?
              </label>

              <textarea
                id="report-prompt"
                value={prompt}
                maxLength={500}
                rows={3}
                onChange={(event) => setPrompt(event.target.value)}
                onKeyDown={(event) => {
                  // Enter envía, como en un chat; Mayús+Enter baja de línea.
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    submit();
                  }
                }}
                placeholder="Ej.: ¿cómo vamos este mes? o quién resolvió más en marzo"
                className="w-full resize-none rounded-xl border border-[var(--field-border)] bg-[var(--content-surface)] p-3 text-sm text-[var(--content-ink)] placeholder:text-[var(--content-ink-dim)] focus:border-accent focus:outline-none"
              />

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
