import type { SupabaseClient } from "@supabase/supabase-js"
import {
  berechneMatchingHash,
  euroZuCent,
  normalisiereVerwendungszweck,
} from "./matching-hash"

/**
 * PROJ-16: Zweistufige Matching-Engine zum Abgleich von PDF- und PSD2-Daten.
 *
 * Die Engine arbeitet gegen die Tabelle `transactions` (real existierend,
 * in der Feature-Spec als "bank_umsaetze" bezeichnet).
 *
 * Ablauf fuer einen PDF-Import-Eintrag:
 *   1. exakter Hash-Match → bestaetigt (quelle='beide')
 *   2. Fuzzy-Match gegen offene PSD2-Eintraege (Datum +/- 1 Tag, IBAN
 *      gleich sofern auf beiden Seiten vorhanden):
 *      - Betrag exakt gleich → vorschlag (bester Kandidat)
 *      - eindeutig derselbe Umsatz (IBAN, Datum, Zweck) mit anderem
 *        Betrag → konflikt
 *   3. Kein Match → neuer PDF-Eintrag
 *
 * Der Aufrufer entscheidet, ob er die Aktion direkt ausfuehrt (z.B. im
 * Import-Confirm-Endpoint) oder sie nur als Vorschlag an das UI meldet.
 */

export type AbgleichAktion =
  | "bestaetigt"
  | "vorschlag"
  | "konflikt"
  | "neu"

export interface AbgleichKandidat {
  id: string
  booking_date: string
  amount: number
  iban_gegenseite: string | null
  matching_hash: string | null
  status: string
  quelle: string
  nicht_matchen_mit: string[] | null
  description?: string | null
}

export interface AbgleichErgebnis {
  aktion: AbgleichAktion
  hash: string
  /** Gefundener existierender Eintrag (nur bei bestaetigt/vorschlag/konflikt). */
  kandidat?: AbgleichKandidat
  /** Bei Konflikt: Felder, die sich unterscheiden. */
  konflikt_felder?: string[]
}

export interface PdfEintrag {
  booking_date: string
  value_date: string
  description: string
  counterpart?: string | null
  amount: number
  balance_after: number
  iban_gegenseite?: string | null
}

/**
 * Fuehrt das Matching fuer einen einzelnen PDF-Eintrag durch.
 * Der Aufrufer muss den Supabase-Admin-Client bereitstellen (Service-Role),
 * damit RLS nicht im Weg steht.
 */
export async function pruefeAbgleich(
  client: SupabaseClient,
  pdf: PdfEintrag
): Promise<AbgleichErgebnis> {
  const hash = berechneMatchingHash({
    buchungsdatum: pdf.booking_date,
    betrag_cent: euroZuCent(pdf.amount),
    iban_gegenseite: pdf.iban_gegenseite ?? null,
    verwendungszweck: pdf.description,
  })

  // Nur noch offene PSD2-Eintraege sind Abgleich-Kandidaten. PDF-Eintraege
  // (auch die gerade im selben Import angelegten) und bereits zugeordnete
  // Eintraege (beide / vorschlag / konflikt) duerfen nie ueberschrieben
  // werden — sonst gehen echte Buchungen verloren.
  const spalten =
    "id, booking_date, amount, iban_gegenseite, matching_hash, status, quelle, nicht_matchen_mit, description"

  // 1) Exakter Hash-Match
  const { data: hashTreffer } = await client
    .from("transactions")
    .select(spalten)
    .eq("matching_hash", hash)
    .eq("quelle", "psd2")
    .eq("status", "nur_psd2")
    .limit(1)
    .maybeSingle()

  if (hashTreffer) {
    return {
      aktion: "bestaetigt",
      hash,
      kandidat: hashTreffer as AbgleichKandidat,
    }
  }

  // 2) Fuzzy-Match: Datum +/- 1 Tag
  const { data: fuzzyKandidaten } = await client
    .from("transactions")
    .select(spalten)
    .eq("quelle", "psd2")
    .eq("status", "nur_psd2")
    .gte("booking_date", tagDelta(pdf.booking_date, -1))
    .lte("booking_date", tagDelta(pdf.booking_date, 1))
    .order("booking_date", { ascending: true })
    .order("id", { ascending: true })
    .limit(50)

  const pdfCent = euroZuCent(pdf.amount)
  const pdfIban = normalisiereIban(pdf.iban_gegenseite)
  const pdfZweck = normalisiereVerwendungszweck(pdf.description)

  const kandidaten = ((fuzzyKandidaten ?? []) as AbgleichKandidat[])
    // Blockliste: Kandidaten, die der Kassenwart schon einmal explizit
    // getrennt hat, werden nicht mehr automatisch vorgeschlagen.
    .filter((k) => (k.nicht_matchen_mit ?? []).length === 0)
    // IBAN: Nur wenn BEIDE Seiten eine IBAN haben, muss sie uebereinstimmen.
    // Eine fehlende IBAN (KI-Parser hat sie nicht erkannt, Bankentgelte)
    // ist KEIN Merkmal fuer Gleichheit.
    .filter((k) => {
      const kIban = normalisiereIban(k.iban_gegenseite)
      return !pdfIban || !kIban || kIban === pdfIban
    })
    .map((k) => {
      const kIban = normalisiereIban(k.iban_gegenseite)
      const kZweck = normalisiereVerwendungszweck(k.description ?? "")
      return {
        k,
        betragGleich: euroZuCent(Number(k.amount)) === pdfCent,
        datumGleich: k.booking_date === pdf.booking_date,
        ibanGleich: !!pdfIban && kIban === pdfIban,
        zweckPasst:
          kZweck.length >= 4 &&
          (pdfZweck.includes(kZweck) || kZweck.includes(pdfZweck)),
      }
    })

  const punkte = (b: (typeof kandidaten)[number]) =>
    (b.zweckPasst ? 4 : 0) + (b.ibanGleich ? 2 : 0) + (b.datumGleich ? 1 : 0)

  // a) Betrag exakt gleich → bester Kandidat wird als Vorschlag gemeldet.
  //    Es wird immer ueber ALLE Kandidaten gesucht, nicht nur den ersten.
  const betragTreffer = kandidaten
    .filter((b) => b.betragGleich)
    .sort((a, b) => punkte(b) - punkte(a))
  if (betragTreffer.length > 0) {
    return { aktion: "vorschlag", hash, kandidat: betragTreffer[0].k }
  }

  // b) Konflikt nur, wenn es eindeutig derselbe Umsatz ist: gleiche
  //    (vorhandene) IBAN, gleiches Datum und passender Verwendungszweck —
  //    und es genau einen solchen Kandidaten gibt. Ein bloss abweichender
  //    Betrag bei gleichem Datum ist sonst einfach eine andere Buchung.
  const konfliktKandidaten = kandidaten.filter(
    (b) => b.ibanGleich && b.datumGleich && b.zweckPasst
  )
  if (konfliktKandidaten.length === 1) {
    return {
      aktion: "konflikt",
      hash,
      kandidat: konfliktKandidaten[0].k,
      konflikt_felder: ["amount"],
    }
  }

  return { aktion: "neu", hash }
}

function normalisiereIban(iban: string | null | undefined): string | null {
  const wert = (iban ?? "").toUpperCase().replace(/\s+/g, "")
  return wert.length > 0 ? wert : null
}

/**
 * Addiert Tage zu einem ISO-Datum (YYYY-MM-DD) und gibt das Ergebnis als
 * ISO-Datum zurueck. UTC-basiert, um Zeitzonen-Verschiebungen zu vermeiden.
 */
function tagDelta(iso: string, tage: number): string {
  const [y, m, d] = iso.split("-").map((x) => parseInt(x, 10))
  const datum = new Date(Date.UTC(y, m - 1, d))
  datum.setUTCDate(datum.getUTCDate() + tage)
  const yy = datum.getUTCFullYear().toString().padStart(4, "0")
  const mm = (datum.getUTCMonth() + 1).toString().padStart(2, "0")
  const dd = datum.getUTCDate().toString().padStart(2, "0")
  return `${yy}-${mm}-${dd}`
}
