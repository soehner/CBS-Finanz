import { z } from "zod"
import type { KiProvider } from "@/lib/types"

export interface KiModelOption {
  id: string
  label: string
}

/**
 * Vorgeschlagene Modelle je Provider. Der erste Eintrag ist der Standard.
 * Wird ein Modell abgekündigt, kann der Administrator in den Einstellungen
 * eine eigene Modell-ID eintragen, ohne dass der Code angepasst werden muss.
 */
export const KI_MODELLE: Record<KiProvider, KiModelOption[]> = {
  anthropic: [
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (empfohlen)" },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5 (genauer, teurer)" },
    { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5 (schnell, günstig)" },
  ],
  openai: [
    { id: "gpt-4o", label: "GPT-4o (empfohlen)" },
    { id: "gpt-4o-mini", label: "GPT-4o mini (schnell, günstig)" },
    { id: "gpt-5", label: "GPT-5" },
    { id: "gpt-5-mini", label: "GPT-5 mini" },
  ],
}

export function getDefaultKiModel(provider: KiProvider): string {
  return KI_MODELLE[provider][0].id
}

/**
 * Liefert das gespeicherte Modell oder – falls keins hinterlegt ist –
 * den Standard des Providers.
 */
export function resolveKiModel(
  provider: KiProvider,
  storedModel: string | null | undefined
): string {
  return storedModel?.trim() || getDefaultKiModel(provider)
}

export const kiModelSchema = z
  .string()
  .trim()
  .min(1, "Bitte ein Modell auswählen oder eine Modell-ID eingeben.")
  .max(100, "Modell-ID ist zu lang.")
  .regex(
    /^[a-zA-Z0-9._:-]+$/,
    "Modell-ID darf nur Buchstaben, Ziffern sowie . _ : - enthalten."
  )
