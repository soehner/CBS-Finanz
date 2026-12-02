-- =====================================================================
-- Einmalige Daten-Reparatur: Fehlabgleich PDF ↔ PSD2 (Auszüge 43 + 44/2026)
-- Ausführen im Supabase SQL-Editor (Produktion). Läuft als eine Transaktion.
--
-- Was passiert ist (Bug in matching-engine.ts, inzwischen behoben):
--  A) PDF "Dr. Wolfgang Braun +12,00" (01.12., ohne IBAN) hat den bereits
--     bestätigten Kontoabschluss "-6,30" (30.11., Auszug 43) überschrieben.
--  B) PDF "ONE Business -1.498,19" (24.11.) hat den gerade angelegten
--     PDF-Eintrag "ONE Business -280,00" (Auszug 43) überschrieben.
--
-- Reparatur:
--  1. Kontoabschluss -6,30 neu anlegen (Auszug 43, bestätigt, beide Hashes).
--  2. Braun-Eintrag mit seiner PSD2-Buchung zusammenführen, PSD2-Dublette löschen.
--  3. ONE -280,00: PSD2-Eintrag (bisher "Vorschlag") mit den PDF-Daten
--     auffüllen und bestätigen.
--  4. ONE -1.498,19 mit seiner PSD2-Buchung zusammenführen, PSD2-Dublette löschen.
-- =====================================================================

BEGIN;

-- 1) Kontoabschluss 30.11.2026 wiederherstellen (Daten aus psd2_original_data
--    des überschriebenen Eintrags; Saldo aus Auszug 43 nachgerechnet:
--    9.534,75 - 6,30 = 9.528,45)
INSERT INTO transactions (
  statement_id, booking_date, value_date, description, counterpart,
  iban_gegenseite, amount, balance_after, quelle, status,
  matching_hash, matching_hash_psd2, psd2_abgerufen_am, psd2_original_data
)
SELECT
  'fc833959-0d01-48c4-b619-15d69adc053b',           -- Auszug 43/2026
  DATE '2026-11-30', DATE '2026-11-30',
  t.psd2_original_data->>'description',
  t.psd2_original_data->>'counterpart',
  NULL, -6.30, 9528.45, 'beide', 'bestaetigt',
  'a2f6e5cbcb1560b3b642098a8b4b87510bf4e2e3ef1b3e02df5a209ba630b925',  -- PDF-Hash
  'fd447c6ede8e4420c5e0aa535994a092c884a6b8e4bb17378f11026c3723729f',  -- PSD2-Hash
  t.psd2_abgerufen_am,
  t.psd2_original_data->'psd2_original_data'
FROM transactions t
WHERE t.id = '73a055f9-c639-4a46-af5f-54ad0ef71304'
  AND (t.psd2_original_data->>'amount')::numeric = -6.30;

-- 2) Braun +12,00 mit PSD2-Eintrag 25806c89 zusammenführen
UPDATE transactions b
SET status = 'bestaetigt',
    iban_gegenseite = p.iban_gegenseite,
    matching_hash_psd2 = p.matching_hash,
    psd2_abgerufen_am = p.psd2_abgerufen_am,
    psd2_original_data = p.psd2_original_data
FROM transactions p
WHERE b.id = '73a055f9-c639-4a46-af5f-54ad0ef71304'
  AND p.id = '25806c89-faab-4a32-93ab-859046b87f6d'
  AND b.amount = 12 AND p.amount = 12;

DELETE FROM transactions
WHERE id = '25806c89-faab-4a32-93ab-859046b87f6d' AND quelle = 'psd2';

-- 3) ONE Business -280,00: PSD2-Eintrag c0b84d95 mit den PDF-Daten aus
--    Auszug 43 auffüllen (Saldo: 11.312,94 - 280,00 = 11.032,94)
UPDATE transactions p
SET statement_id = 'fc833959-0d01-48c4-b619-15d69adc053b',
    description = o.psd2_original_data->>'description',
    counterpart = o.psd2_original_data->>'counterpart',
    balance_after = 11032.94,
    quelle = 'beide',
    status = 'bestaetigt',
    matching_hash_psd2 = p.matching_hash,
    matching_hash = 'c82d2921dda096144503cbed9b968db08b5990eb42a8e0e90e1a36673eb94ca7'  -- PDF-Hash
FROM transactions o
WHERE p.id = 'c0b84d95-5ff9-4514-a044-fe7dac6d3bf6'
  AND o.id = 'bbb965b2-02c2-4d52-99c0-801d388bfa81'
  AND p.amount = -280
  AND (o.psd2_original_data->>'amount')::numeric = -280;

-- 4) ONE Business -1.498,19 mit PSD2-Eintrag 315c1944 zusammenführen
UPDATE transactions b
SET status = 'bestaetigt',
    matching_hash_psd2 = p.matching_hash,
    psd2_abgerufen_am = p.psd2_abgerufen_am,
    psd2_original_data = p.psd2_original_data
FROM transactions p
WHERE b.id = 'bbb965b2-02c2-4d52-99c0-801d388bfa81'
  AND p.id = '315c1944-a2f7-4954-ad95-96e7c552a97e'
  AND b.amount = -1498.19 AND p.amount = -1498.19;

DELETE FROM transactions
WHERE id = '315c1944-a2f7-4954-ad95-96e7c552a97e' AND quelle = 'psd2';

-- Kontrolle: erwartet 5 Zeilen, alle 'beide' / 'bestaetigt'
SELECT booking_date, amount, balance_after, quelle, status, left(description, 50)
FROM transactions
WHERE booking_date BETWEEN '2026-11-24' AND '2026-12-01'
ORDER BY booking_date, balance_after DESC;

COMMIT;
